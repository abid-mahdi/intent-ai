import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument, visit } from "yaml";
import { z } from "zod";

const layers = ["models", "logic", "services", "state", "screens"] as const;
type Layer = (typeof layers)[number];
const prefixes = { models: "model", logic: "logic", services: "service", state: "state", screens: "view" } as const;
const mayUse: Record<Layer, Layer[]> = {
    models: ["models"],
    logic: ["models"],
    services: ["models"],
    state: ["models", "logic", "services"],
    screens: ["models", "logic", "state"],
};

/** Numbers keep their source text so Decimals never pass through binary floating point. */
export class Num {
    constructor(readonly raw: string) {}
}

function parseYaml(text: string): unknown {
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
const strings = z.array(z.string()).default([]);
const names = z.array(name).default([]);
const parameters = z.record(name, z.string());
const input = parameters.default({});
const common = { uses: strings, notes: text };
const testCase = z
    .strictObject({ name: text, in: z.array(z.unknown()), out: z.unknown().optional(), error: typeName.optional() })
    .refine((c) => (c.out === undefined) !== (c.error === undefined), "needs exactly one of out or error");
const operation = z.strictObject({
    input,
    output: z.string(),
    errors: z.array(typeName).default([]),
    rules: strings,
    cases: z.array(testCase).min(1),
});
const serviceOperation = z.strictObject({ input, output: z.string().optional(), errors: z.array(typeName).default([]) });
const schemas = {
    models: z
        .strictObject({ ...common, model: typeName, fields: parameters.optional(), values: z.array(name).min(1).optional() })
        .refine((spec) => !spec.fields !== !spec.values, "needs exactly one of fields or values"),
    logic: z.strictObject({ ...common, logic: typeName, operations: z.record(name, operation) }),
    services: z.strictObject({ ...common, service: typeName, operations: z.record(name, serviceOperation) }),
    state: z.strictObject({
        ...common,
        state: typeName,
        fields: parameters,
        actions: z.record(name, z.strictObject({ input, rules: strings })).default({}),
    }),
    screens: z.strictObject({
        ...common,
        view: typeName,
        states: z.record(name, z.strictObject({ shows: names, hides: names, disabled: names })),
        actions: z.array(z.strictObject({ tap: name, from: name, to: name })).default([]),
        layout: text,
        style: text,
    }),
};
const projectSchema = z.strictObject({
    intent: z.literal("0.1"),
    app: typeName,
    targets: z.strictObject({ swift: z.strictObject({ model: z.string().min(1) }) }),
});

export type ModelSpec = z.infer<typeof schemas.models>;
export type Component = { id: string; name: string; uses: string[]; text: string } & {
    [L in keyof typeof schemas]: { layer: L; spec: z.infer<(typeof schemas)[L]> };
}[keyof typeof schemas];
export type Project = { root: string; config: z.infer<typeof projectSchema>; components: Component[]; models: Map<string, ModelSpec> };

export type Type = { kind: "primitive" | "model"; name: string } | { kind: "list"; of: Type } | { kind: "optional"; of: Type };

const scalars: Record<string, z.ZodType> = {
    String: z.string(),
    Bool: z.boolean(),
    Int: numberLike(/^-?\d+$/, "expected a whole number"),
    Decimal: numberLike(/^-?\d+(\.\d+)?$/, "expected a plain decimal number"),
    Data: z.base64(),
    UUID: z.guid(),
    Date: z.iso.datetime({ offset: true, precision: 0 }),
};

function numberLike(pattern: RegExp, message: string) {
    return z.custom<Num>((value) => value instanceof Num && pattern.test(value.raw), message);
}

export function parseType(source: string): Type {
    if (source.endsWith("?") && !source.endsWith("??")) return { kind: "optional", of: parseType(source.slice(0, -1)) };
    const element = /^List<(.+)>$/.exec(source)?.[1];
    if (element) return { kind: "list", of: parseType(element) };
    if (source in scalars) return { kind: "primitive", name: source };
    if (/^[A-Z][A-Za-z0-9]*$/.test(source)) return { kind: "model", name: source };
    throw new Error(`unknown type "${source}"`);
}

function valueSchema(type: Type, models: Map<string, ModelSpec>): z.ZodType {
    if (type.kind === "optional") return valueSchema(type.of, models).nullable();
    if (type.kind === "list") return z.array(valueSchema(type.of, models));
    if (type.kind === "primitive") return scalars[type.name]!;
    const model = models.get(type.name)!;
    if (model.values) return z.enum(model.values);
    const fields = Object.entries(model.fields ?? {}).map(([field, source]) => {
        const schema = valueSchema(parseType(source), models);
        return [field, source.endsWith("?") ? schema.optional() : schema];
    });
    return z.strictObject(Object.fromEntries(fields));
}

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

function readComponents(root: string, problems: string[]): Component[] {
    const specRoot = join(root, "spec");
    if (!existsSync(specRoot)) throw new Error(`Add a spec folder to ${root}`);
    for (const entry of readdirSync(specRoot)) {
        if (!entry.startsWith(".") && !(layers as readonly string[]).includes(entry)) problems.push(`spec/${entry}: not a layer`);
    }
    return layers.flatMap((layer) => {
        const folder = join(specRoot, layer);
        const files = existsSync(folder) ? readdirSync(folder).filter((file) => !file.startsWith(".")) : [];
        return files.sort().flatMap((file): Component[] => {
            try {
                const source = readFileSync(join(folder, file), "utf8");
                const parsed = schemas[layer].safeParse(parseYaml(source));
                if (!parsed.success) throw new Error(describe(parsed.error));
                const declared = (parsed.data as Record<string, unknown>)[prefixes[layer]] as string;
                if (`${declared}.yaml` !== file) throw new Error(`file name must be ${declared}.yaml`);
                const id = `${layer === "screens" ? "view" : layer}.${declared}`;
                return [{ id, name: declared, layer, spec: parsed.data, uses: parsed.data.uses, text: source } as Component];
            } catch (error) {
                problems.push(`spec/${layer}/${file}: ${(error as Error).message}`);
                return [];
            }
        });
    });
}

export const errorNames = (component: Component): string[] =>
    component.layer === "logic" || component.layer === "services"
        ? [...new Set(Object.values(component.spec.operations).flatMap((o) => o.errors))]
        : [];
export const declaredName = (c: Component): string => (c.layer === "state" ? `${c.name}State` : c.name);

function checkNames(components: Component[], problems: string[]): void {
    const owners = new Map<string, string>();
    for (const component of components) {
        const declared = [declaredName(component)];
        if (errorNames(component).length) declared.push(`${component.name}Error`);
        for (const each of declared) {
            const owner = owners.get(each);
            if (owner) problems.push(`${component.id}: the name ${each} is already taken by ${owner}`);
            owners.set(each, component.id);
        }
    }
}

function link(components: Component[], problems: string[]): Component[] {
    const byId = new Map(components.map((c) => [c.id, c]));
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
            if (!target) {
                problems.push(`${component.id}: uses "${id}", which does not exist`);
                continue;
            }
            if (!mayUse[component.layer].includes(target.layer)) {
                problems.push(`${component.id}: cannot use ${id}; links only point downwards`);
            }
            add(target);
        }
        ordered.add(component);
    };
    components.forEach(add);
    return [...ordered];
}

function typesUsed(component: Component): string[] {
    if (component.layer === "models") return Object.values(component.spec.fields ?? {});
    if (component.layer === "logic") return Object.values(component.spec.operations).flatMap((o) => [...Object.values(o.input), o.output]);
    if (component.layer === "screens") return [];
    if (component.layer === "services") {
        return Object.values(component.spec.operations).flatMap((o) => [...Object.values(o.input), ...(o.output ? [o.output] : [])]);
    }
    const { fields, actions } = component.spec;
    return [fields, ...Object.values(actions).map((a) => a.input)].flatMap((p) => Object.values(p));
}

/** Rebuilds follow `uses`, so every model a component names must be reachable through it. */
function checkTypes(component: Component, models: Map<string, ModelSpec>, problems: string[]): void {
    const visible = new Set(component.uses);
    for (const id of visible) models.get(id.replace("models.", ""))?.uses.forEach((each) => visible.add(each));
    for (const source of typesUsed(component)) {
        try {
            let type = parseType(source);
            while ("of" in type) type = type.of;
            if (type.kind === "model" && !(models.has(type.name) && visible.has(`models.${type.name}`))) {
                problems.push(`${component.id}: add models.${type.name} to uses, and check it exists`);
            }
        } catch (error) {
            problems.push(`${component.id}: ${(error as Error).message}`);
        }
    }
}

function checkBehaviour(component: Component, models: Map<string, ModelSpec>, problems: string[]): void {
    if (component.layer === "logic") {
        for (const [operationName, { input, output, errors, cases }] of Object.entries(component.spec.operations)) {
            const inputs = Object.entries(input).map(([key, type]) => [key, valueSchema(parseType(type), models)] as const);
            const result = valueSchema(parseType(output), models);
            const expectations = new Map<string, string>();
            cases.forEach((each, index) => {
                const label = `${component.id}: ${operationName} case ${index + 1}`;
                const verify = (field: string, schema: z.ZodType, value: unknown): void => {
                    const checked = schema.safeParse(value);
                    if (!checked.success) problems.push(`${label}: ${field}: ${describe(checked.error)}`);
                };
                if (each.in.length !== inputs.length) problems.push(`${label}: expected ${inputs.length} input(s), got ${each.in.length}`);
                else inputs.forEach(([field, schema], position) => verify(field, schema, each.in[position]));
                if (!each.error) verify("out", result, each.out);
                if (each.error && !errors.includes(each.error)) problems.push(`${label}: ${each.error} is not listed in errors`);
                const key = JSON.stringify(each.in);
                const expected = JSON.stringify([each.out, each.error]);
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
    checkNames(components, problems);
    components.forEach((c) => checkTypes(c, models, problems));
    fail(problems);
    components.forEach((c) => checkBehaviour(c, models, problems));
    fail(problems);
    return { root, config: config.data, components, models };
}
