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
const stubResult = z.strictObject({ out: z.unknown().optional(), error: typeName.optional() });
const stubShape = "expected { out }, { error } or a list of two or more";
const stub = z.union([stubResult, z.array(stubResult).min(2, stubShape)], { error: stubShape });
const step = z.union(
    [
        z.strictObject({ action: name, in: z.array(z.unknown()).optional() }),
        z.strictObject({ given: z.record(name, z.unknown()).refine((fields) => Object.keys(fields).length > 0, "sets no field") }),
    ],
    { error: "expected { action, in } or { given }" },
);
const stateCase = z
    .strictObject({
        name: text,
        given: z.record(name, z.unknown()).optional(),
        in: z.array(z.unknown()).optional(),
        before: z.array(step).min(1).optional(),
        stubs: z.record(z.string(), stub).optional(),
        expect: z.record(name, z.unknown()).optional(),
        calls: z
            .array(z.record(z.string(), z.array(z.unknown())).refine((call) => Object.keys(call).length === 1, "must name one operation"))
            .optional(),
    })
    .refine((c) => c.calls !== undefined || Object.keys(c.expect ?? {}).length > 0, "needs expect or calls");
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
        actions: z.record(name, z.strictObject({ input, rules: strings, cases: z.array(stateCase).min(1).optional() })).default({}),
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

export function canonical(_: string, value: unknown): unknown {
    if (value instanceof Num) return { num: value.raw };
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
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

export const servicesUsed = (component: Component): string[] => [
    ...new Set(component.uses.filter((id) => id.startsWith("services.")).map((id) => id.slice("services.".length))),
];

/** The operations a view model can call, keyed the way its cases name them. */
export function operationsUsed(component: Component, components: Component[]) {
    return new Map(
        servicesUsed(component).flatMap((service) => {
            const found = components.find((c) => c.id === `services.${service}`);
            if (found?.layer !== "services") return [];
            return Object.entries(found.spec.operations).map(([op, o]) => [[service, op].join("."), { ...o, service, op }] as const);
        }),
    );
}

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

function checkStateCases(
    component: Component & { layer: "state" },
    operations: ReturnType<typeof operationsUsed>,
    models: Map<string, ModelSpec>,
    problems: string[],
): void {
    const { fields, actions } = component.spec;
    const same = (value: unknown): string => JSON.stringify(value, canonical);
    for (const [actionName, { input, cases = [] }] of Object.entries(actions)) {
        cases.forEach((each, index) => {
            const report = (message: string) => problems.push(`${component.id}: ${actionName} case ${index + 1}: ${message}`);
            const verify = (what: string, type: string, value: unknown): void => {
                const checked = valueSchema(parseType(type), models).safeParse(value);
                if (!checked.success) report(`${what}: ${describe(checked.error)}`);
            };
            const verifyAll = (types: Record<string, string>, values: unknown[], prefix: string, miscounted: string): void => {
                const entries = Object.entries(types);
                if (values.length !== entries.length) report(`${miscounted}, got ${values.length}`);
                else entries.forEach(([field, type], position) => verify(`${prefix}${field}`, type, values[position]));
            };

            const verifyFields = (section: string, values: Record<string, unknown> = {}): void => {
                for (const [field, value] of Object.entries(values)) {
                    if (Object.hasOwn(fields, field)) verify(`${section}.${field}`, fields[field]!, value);
                    else report(`${section}.${field} is not a field`);
                }
            };

            verifyAll(input, each.in ?? [], "", `expected ${Object.keys(input).length} input(s)`);
            verifyFields("given", each.given);
            verifyFields("expect", each.expect);
            // A step such as a load would overwrite fields set before it.
            if (each.before && each.given) report("put given in before, after the step it follows");
            (each.before ?? []).forEach((earlier, position) => {
                const label = `before step ${position + 1}: `;
                if ("given" in earlier) return verifyFields(`${label}given`, earlier.given);
                if (!Object.hasOwn(actions, earlier.action)) return report(`${label}${earlier.action} is not an action`);
                const types = actions[earlier.action]!.input;
                const miscounted = `${label}${earlier.action} takes ${Object.keys(types).length} input(s)`;
                verifyAll(types, earlier.in ?? [], label, miscounted);
            });
            for (const [key, results] of Object.entries(each.stubs ?? {})) {
                const operation = operations.get(key);
                if (!operation) {
                    report(`${key} is not an operation of a used service`);
                    continue;
                }
                const listed = Array.isArray(results);
                [results].flat().forEach(({ out, error }, position) => {
                    const label = `stub ${key}${listed ? ` result ${position + 1}` : ""}`;
                    if (operation.output === undefined) {
                        // In a list, {} is the successful call between failures.
                        if (out !== undefined || (!error && !listed)) report(`${label} returns nothing, so give it only an error`);
                    } else if ((out === undefined) === (error === undefined)) report(`${label} needs exactly one of out or error`);
                    else if (out !== undefined) verify(label, operation.output, out);
                    if (error && !operation.errors.includes(error)) report(`${error} is not listed in errors of ${key}`);
                });
                const count = (each.calls ?? []).filter((call) => Object.hasOwn(call, key)).length;
                if (listed && count !== results.length) report(`stub ${key} lists ${results.length} results, but calls names it ${count} time(s)`);
                if (listed && new Set(results.map(same)).size === 1) {
                    report(`stub ${key} lists identical results, so give one result, or none if the calls only succeed`);
                }
            }
            for (const [key, args] of (each.calls ?? []).flatMap((call) => Object.entries(call))) {
                const operation = operations.get(key);
                if (!operation) {
                    report(`${key} is not an operation of a used service`);
                    continue;
                }
                const count = Object.keys(operation.input).length;
                verifyAll(operation.input, args, `${key} `, `${key} takes ${count} argument(s)`);
                if (operation.output !== undefined && !each.stubs?.[key]) report(`${key} returns a value, so add a stub for it`);
            }

            const called = new Set((each.calls ?? []).flatMap(Object.keys));
            for (const key of Object.keys(each.stubs ?? {})) {
                if (operations.has(key) && !called.has(key)) report(`stub ${key} is never called; add it to calls or remove the stub`);
            }
            if (!operations.size && !Object.keys(each.expect ?? {}).length) report("checks nothing, so expect a field");

            const earlier = cases.slice(0, index);
            if (each.name !== undefined && earlier.some((e) => e.name === each.name)) report(`another case is already named "${each.name}"`);
            const setup = (c: typeof each) => same([c.given ?? {}, c.before ?? [], c.in ?? [], c.stubs ?? {}]);
            const contradicts = (e: typeof each) =>
                setup(e) === setup(each) &&
                (same(e.calls ?? []) !== same(each.calls ?? []) ||
                    Object.entries(each.expect ?? {}).some(([f, v]) => Object.hasOwn(e.expect ?? {}, f) && same(e.expect![f]) !== same(v)));
            if (earlier.some(contradicts)) report("contradicts an earlier case");
        });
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
    for (const c of components) if (c.layer === "state") checkStateCases(c, operationsUsed(c, components), models, problems);
    fail(problems);
    return { root, config: config.data, components, models };
}
