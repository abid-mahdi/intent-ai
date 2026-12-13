import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import type { ModelSpec } from "./spec.js";

/** Numbers keep their source text so Decimals never pass through binary floating point. */
export class Num {
    constructor(readonly raw: string) {}
    toJSON(): { num: string } {
        return { num: this.raw };
    }
}

export function parseYaml(text: string): unknown {
    const document = parseDocument(text, { uniqueKeys: true });
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem) throw new Error(problem.message);
    return convert(document.contents);
}

function convert(node: unknown): unknown {
    if (node === null) return null;
    if (isMap(node)) {
        return Object.fromEntries(
            node.items.map((pair) => {
                if (!isScalar(pair.key)) throw new Error("map keys must be plain text");
                return [String(pair.key.value), convert(pair.value)];
            }),
        );
    }
    if (isSeq(node)) return node.items.map(convert);
    if (isScalar(node)) {
        if (typeof node.value === "number" || typeof node.value === "bigint") {
            return new Num(node.source ?? String(node.value));
        }
        return node.value;
    }
    throw new Error("YAML aliases and custom tags are not supported");
}

export const primitives = ["String", "Int", "Decimal", "Bool", "Date", "UUID"] as const;
export type Primitive = (typeof primitives)[number];

export type Type =
    | { kind: "primitive"; name: Primitive }
    | { kind: "model"; name: string }
    | { kind: "list"; element: Type }
    | { kind: "optional"; wrapped: Type };

export function parseType(source: string): Type {
    const text = source.trim();
    if (text.endsWith("?")) {
        const wrapped = parseType(text.slice(0, -1));
        if (wrapped.kind === "optional") throw new Error(`double optional in type "${source}"`);
        return { kind: "optional", wrapped };
    }
    const list = /^List<(.+)>$/.exec(text);
    if (list?.[1]) return { kind: "list", element: parseType(list[1]) };
    if ((primitives as readonly string[]).includes(text)) return { kind: "primitive", name: text as Primitive };
    if (/^[A-Z][A-Za-z0-9]*$/.test(text)) return { kind: "model", name: text };
    throw new Error(`unknown type "${source}"`);
}

export function referencedModels(type: Type): string[] {
    switch (type.kind) {
        case "primitive":
            return [];
        case "model":
            return [type.name];
        case "list":
            return referencedModels(type.element);
        case "optional":
            return referencedModels(type.wrapped);
    }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;

/** Returns why a case value does not fit its declared type, or undefined when it does. */
export function validateValue(value: unknown, type: Type, models: Map<string, ModelSpec>): string | undefined {
    switch (type.kind) {
        case "optional":
            return value === null ? undefined : validateValue(value, type.wrapped, models);
        case "list": {
            if (!Array.isArray(value)) return "expected a list";
            return value.map((item) => validateValue(item, type.element, models)).find((problem) => problem !== undefined);
        }
        case "model":
            return validateModel(value, type.name, models);
        case "primitive":
            switch (type.name) {
                case "String":
                    return typeof value === "string" ? undefined : "expected text (quote it)";
                case "Bool":
                    return typeof value === "boolean" ? undefined : "expected true or false";
                case "Int":
                    return value instanceof Num && /^-?\d+$/.test(value.raw) ? undefined : "expected a whole number";
                case "Decimal":
                    return value instanceof Num && /^-?\d+(\.\d+)?$/.test(value.raw) ? undefined : "expected a plain decimal number";
                case "UUID":
                    return typeof value === "string" && uuid.test(value) ? undefined : "expected a UUID";
                case "Date":
                    return typeof value === "string" && timestamp.test(value) ? undefined : "expected a time like 2026-01-31T09:00:00Z";
            }
    }
}

function validateModel(value: unknown, name: string, models: Map<string, ModelSpec>): string | undefined {
    const model = models.get(name);
    if (!model) return `there is no model called ${name}`;
    if (model.values) {
        return typeof value === "string" && model.values.includes(value) ? undefined : `expected one of ${model.values.join(", ")}`;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value) || value instanceof Num) return `expected a ${name}`;
    const record = value as Record<string, unknown>;
    const fields = model.fields ?? {};
    const unknown = Object.keys(record).find((key) => !(key in fields));
    if (unknown) return `${name} has no field "${unknown}"`;
    for (const [field, source] of Object.entries(fields)) {
        const type = parseType(source);
        if (!(field in record)) {
            if (type.kind === "optional") continue;
            return `${name} is missing "${field}"`;
        }
        const problem = validateValue(record[field], type, models);
        if (problem) return `${field}: ${problem}`;
    }
    return undefined;
}
