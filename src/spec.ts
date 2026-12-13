import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument, visit } from "yaml";
import { z } from "zod";

export const layers = ["models", "logic", "state", "screens"] as const;
const primitives = ["String", "Int", "Decimal", "Bool", "Date", "UUID"];

/** Numbers keep their source text so Decimals never pass through binary floating point. */
export class Num {
    constructor(readonly raw: string) {}
}

export function parseYaml(text: string): unknown {
    const document = parseDocument(text);
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem) throw new Error(problem.message);
    visit(document, {
        Alias() {
            throw new Error("YAML aliases are not allowed");
        },
        Scalar(_, node) {
            if (typeof node.value === "number") node.value = new Num(node.source ?? String(node.value));
        },
    });
    return document.toJS();
}

const reserved = new Set(
    ("Any Array Bool Character Codable Data Date Decimal Dictionary Double Element Equatable Error Float Hashable Int " +
        "Never Observable Optional Result Self Sendable Set String Task Type UUID View Void as associatedtype await break " +
        "case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard " +
        "if import in init inout internal is let nil operator precedencegroup private protocol public repeat rethrows " +
        "return self static struct subscript super switch throw throws true try typealias var where while").split(" "),
);
const name = z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]*$/, "must be letters and digits")
    .refine((value) => !reserved.has(value), "is a reserved word");
const typeName = name.regex(/^[A-Z]/, "must start with a capital");
const text = z.string().optional();
const list = z.array(z.string()).default([]);
const names = z.array(name).default([]);
const parameters = z.record(name, z.string());

const operationSchema = z.strictObject({
    input: parameters.default({}),
    output: z.string(),
    errors: z.array(typeName).default([]),
    rules: list,
    cases: z
        .array(z.strictObject({ name: text, in: z.array(z.unknown()), out: z.unknown().optional(), error: typeName.optional() }))
        .min(1),
});
const schemas = {
    models: z
        .strictObject({ model: typeName, uses: list, fields: parameters.optional(), values: z.array(name).min(1).optional(), notes: text })
        .refine((spec) => !spec.fields !== !spec.values, "needs exactly one of fields or values"),
    logic: z.strictObject({ logic: typeName, uses: list, operations: z.record(name, operationSchema), notes: text }),
    state: z.strictObject({
        state: typeName,
        uses: list,
        fields: parameters,
        actions: z.record(name, z.strictObject({ input: parameters.default({}), rules: list })).default({}),
        notes: text,
    }),
    screens: z.strictObject({
        view: typeName,
        uses: list,
        states: z.record(name, z.strictObject({ shows: names, hides: names, disabled: names })),
        actions: z.array(z.strictObject({ tap: name, from: name, to: name })).default([]),
        layout: text,
        style: text,
        notes: text,
    }),
};
const projectSchema = z.strictObject({
    intent: z.literal("0.1"),
    app: typeName,
    targets: z.strictObject({ swift: z.strictObject({ model: z.string().min(1), builds: z.array(z.enum(layers)).min(1) }) }),
});

export type ModelSpec = z.infer<typeof schemas.models>;
export type LogicSpec = z.infer<typeof schemas.logic>;
export type Component = { id: string; name: string; uses: string[]; text: string } & {
    [L in keyof typeof schemas]: { layer: L; spec: z.infer<(typeof schemas)[L]> };
}[keyof typeof schemas];
export type Project = { root: string; config: z.infer<typeof projectSchema>; components: Component[]; models: Map<string, ModelSpec> };

export type Type = { kind: "primitive" | "model"; name: string } | { kind: "list"; of: Type } | { kind: "optional"; of: Type };

export function parseType(source: string): Type {
    if (source.endsWith("?") && !source.endsWith("??")) return { kind: "optional", of: parseType(source.slice(0, -1)) };
    const element = /^List<(.+)>$/.exec(source)?.[1];
    if (element) return { kind: "list", of: parseType(element) };
    if (primitives.includes(source)) return { kind: "primitive", name: source };
    if (/^[A-Z][A-Za-z0-9]*$/.test(source)) return { kind: "model", name: source };
    throw new Error(`unknown type "${source}"`);
}

const numberLike = (pattern: RegExp, message: string) =>
    z.custom<Num>((value) => value instanceof Num && pattern.test(value.raw), message);

/** The zod schema a case value of this type must satisfy. */
function valueSchema(type: Type, models: Map<string, ModelSpec>): z.ZodType {
    if (type.kind === "optional") return valueSchema(type.of, models).nullable();
    if (type.kind === "list") return z.array(valueSchema(type.of, models));
    if (type.kind === "model") {
        const model = models.get(type.name)!;
        if (model.values) return z.enum(model.values);
        const fields = Object.entries(model.fields ?? {}).map(([field, source]) => {
            const schema = valueSchema(parseType(source), models);
            return [field, source.endsWith("?") ? schema.optional() : schema];
        });
        return z.strictObject(Object.fromEntries(fields));
    }
    const scalar: Record<string, z.ZodType> = {
        String: z.string(),
        Bool: z.boolean(),
        Int: numberLike(/^-?\d+$/, "expected a whole number"),
        Decimal: numberLike(/^-?\d+(\.\d+)?$/, "expected a plain decimal number"),
        UUID: z.guid(),
        Date: z.iso.datetime({ offset: true, precision: 0 }),
    };
    return scalar[type.name]!;
}

/** A numbered list of at most five lines, with the rest counted. */
export function numbered(items: string[]): string {
    const shown = items.slice(0, 5).map((item, index) => `${index + 1}. ${item}`);
    if (items.length > 5) shown.push(`   +${items.length - 5} more`);
    return shown.join("\n");
}

const describe = (error: z.ZodError): string =>
    error.issues
        .map((i) => [i.path.join("."), i.code === "invalid_key" ? i.issues[0]?.message : i.message].filter(Boolean).join(": "))
        .join("; ");

function fail(problems: string[]): void {
    if (problems.length) throw new Error(`Fix ${problems.length} spec error(s):\n${numbered([...new Set(problems)])}`);
}

export const declaredName = (component: Component): string =>
    component.layer === "state" ? `${component.name}State` : component.name;

export const errorNames = (spec: LogicSpec): string[] => [...new Set(Object.values(spec.operations).flatMap((o) => o.errors))];

function typesUsed(component: Component): string[] {
    switch (component.layer) {
        case "models":
            return Object.values(component.spec.fields ?? {});
        case "logic":
            return Object.values(component.spec.operations).flatMap((o) => [...Object.values(o.input), o.output]);
        case "state":
            return [component.spec.fields, ...Object.values(component.spec.actions).map((a) => a.input)].flatMap((p) => Object.values(p));
        case "screens":
            return [];
    }
}

function readComponents(root: string, problems: string[]): Component[] {
    const specRoot = join(root, "spec");
    if (!existsSync(specRoot)) throw new Error(`Add a spec folder to ${root}`);
    for (const entry of readdirSync(specRoot)) {
        if (!entry.startsWith(".") && !(layers as readonly string[]).includes(entry)) problems.push(`spec/${entry}: not a layer`);
    }
    return layers.flatMap((layer) => {
        const folder = join(specRoot, layer);
        if (!existsSync(folder)) return [];
        return readdirSync(folder)
            .filter((file) => !file.startsWith("."))
            .sort()
            .flatMap((file): Component[] => {
                const path = `spec/${layer}/${file}`;
                try {
                    const source = readFileSync(join(folder, file), "utf8");
                    const parsed = schemas[layer].safeParse(parseYaml(source));
                    if (!parsed.success) throw new Error(describe(parsed.error));
                    const spec = parsed.data as Record<string, unknown>;
                    const key = layer === "screens" ? "view" : layer === "models" ? "model" : layer;
                    const declared = spec[key] as string;
                    if (`${declared}.yaml` !== file) throw new Error(`file name must be ${declared}.yaml`);
                    const id = `${layer === "screens" ? "view" : layer}.${declared}`;
                    return [{ id, name: declared, layer, spec: parsed.data, uses: parsed.data.uses, text: source } as Component];
                } catch (error) {
                    problems.push(`${path}: ${(error as Error).message}`);
                    return [];
                }
            });
    });
}

/** Checks links and returns the components ordered so each comes after the ones it uses. */
function link(components: Component[], problems: string[]): Component[] {
    const byId = new Map(components.map((c) => [c.id, c]));
    const taken = new Set<string>();
    for (const component of components) {
        const declared = [declaredName(component)];
        if (component.layer === "logic" && errorNames(component.spec).length) declared.push(`${component.name}Error`);
        for (const each of declared) {
            if (taken.has(each)) problems.push(`${component.id}: the name ${each} is already taken`);
            taken.add(each);
        }
        for (const id of component.uses) {
            const target = byId.get(id);
            if (!target) problems.push(`${component.id}: uses "${id}", which does not exist`);
            else if (layers.indexOf(target.layer) >= layers.indexOf(component.layer) && !(component.layer === "models" && target.layer === "models"))
                problems.push(`${component.id}: cannot use ${id}; links only point downwards`);
        }
    }
    const ordered = new Set<Component>();
    const visiting = new Set<Component>();
    const add = (component: Component): void => {
        if (ordered.has(component)) return;
        if (visiting.has(component)) {
            problems.push(`${component.id}: circular "uses" chain`);
            return;
        }
        visiting.add(component);
        for (const id of component.uses) {
            const target = byId.get(id);
            if (target) add(target);
        }
        ordered.add(component);
    };
    components.forEach(add);
    return [...ordered];
}

/** Every type a component names must be listed in uses, directly or through another model. */
function checkTypes(component: Component, models: Map<string, ModelSpec>, problems: string[]): void {
    const visible = new Set<string>();
    const see = (id: string): void => {
        const model = id.replace(/^models\./, "");
        if (model === id || visible.has(model)) return;
        visible.add(model);
        models.get(model)?.uses.forEach(see);
    };
    component.uses.forEach(see);
    for (const source of typesUsed(component)) {
        try {
            let type = parseType(source);
            while ("of" in type) type = type.of;
            if (type.kind === "model" && !(models.has(type.name) && visible.has(type.name)))
                problems.push(`${component.id}: add models.${type.name} to uses, and check it exists`);
        } catch (error) {
            problems.push(`${component.id}: ${(error as Error).message}`);
        }
    }
}

function checkBehaviour(component: Component, models: Map<string, ModelSpec>, problems: string[]): void {
    if (component.layer === "logic") {
        for (const [operationName, operation] of Object.entries(component.spec.operations)) {
            const inputs = z.tuple(Object.values(operation.input).map((s) => valueSchema(parseType(s), models)) as [z.ZodType]);
            const output = valueSchema(parseType(operation.output), models);
            const expectations = new Map<string, string>();
            operation.cases.forEach((testCase, index) => {
                const label = `${component.id}: ${operationName} case ${index + 1}`;
                const given = inputs.safeParse(testCase.in);
                if (!given.success) problems.push(`${label}: ${describe(given.error)}`);
                if ((testCase.out === undefined) === (testCase.error === undefined)) {
                    problems.push(`${label}: needs exactly one of out or error`);
                } else if (testCase.error !== undefined) {
                    if (!operation.errors.includes(testCase.error)) problems.push(`${label}: ${testCase.error} is not listed in errors`);
                } else {
                    const result = output.safeParse(testCase.out);
                    if (!result.success) problems.push(`${label}: out: ${describe(result.error)}`);
                }
                const key = JSON.stringify(testCase.in);
                const expected = JSON.stringify([testCase.out, testCase.error]);
                if ((expectations.get(key) ?? expected) !== expected) problems.push(`${label}: contradicts an earlier case`);
                expectations.set(key, expected);
            });
        }
    }
    if (component.layer === "screens") {
        const { states, actions } = component.spec;
        const elements = new Set(Object.values(states).flatMap((s) => [...s.shows, ...s.disabled]));
        for (const { tap, from, to } of actions) {
            if (!states[from] || !states[to]) problems.push(`${component.id}: action goes from or to an unknown state`);
            if (!elements.has(tap)) problems.push(`${component.id}: action taps "${tap}", which no state shows`);
        }
    }
}

export function loadProject(root: string): Project {
    const configPath = join(root, "intent.yaml");
    if (!existsSync(configPath)) throw new Error(`Add intent.yaml to ${root}`);
    const raw = parseYaml(readFileSync(configPath, "utf8")) as { intent?: unknown } | null;
    if (raw?.intent instanceof Num) raw.intent = raw.intent.raw;
    const config = projectSchema.safeParse(raw);
    if (!config.success) throw new Error(`Fix intent.yaml: ${describe(config.error)}`);

    const problems: string[] = [];
    const components = link(readComponents(root, problems), problems);
    const models = new Map(components.flatMap((c) => (c.layer === "models" ? [[c.name, c.spec] as const] : [])));
    components.forEach((c) => checkTypes(c, models, problems));
    const built = new Set<string>(config.data.targets.swift.builds);
    for (const component of components.filter((c) => built.has(c.layer))) {
        for (const id of component.uses) {
            const layer = components.find((c) => c.id === id)?.layer;
            if (layer && !built.has(layer)) problems.push(`intent.yaml: add ${layer} to builds, ${component.id} uses it`);
        }
    }
    fail(problems);
    components.forEach((c) => checkBehaviour(c, models, problems));
    fail(problems);
    return { root, config: config.data, components, models };
}
