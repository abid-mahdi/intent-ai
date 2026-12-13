import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Num, parseType, parseYaml, referencedModels, validateValue, type Type } from "./values.js";

export const layers = ["models", "logic", "state", "screens"] as const;
export type Layer = (typeof layers)[number];

const reserved = new Set(
    ("Any Array Bool Character Codable Data Date Decimal Dictionary Double Element Equatable Error Float Hashable " +
        "Int Never Observable Optional Result Self Sendable Set String Task Type UUID View Void " +
        "as associatedtype await break case catch class continue default defer deinit do else enum extension fallthrough " +
        "false fileprivate for func guard if import in init inout internal is let nil operator precedencegroup private " +
        "protocol public repeat rethrows return self static struct subscript super switch throw throws true try " +
        "typealias var where while").split(" "),
);

const identifier = z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]*$/, "must be letters and digits, starting with a letter")
    .refine((name) => !reserved.has(name), "is a reserved word");
const typeName = identifier.regex(/^[A-Z]/, "must start with a capital letter");
const typeSource = z.string();
const lines = z.array(z.string()).default([]);
const uses = z.array(z.string()).default([]);
const parameters = z.record(identifier, typeSource);

const caseSchema = z.strictObject({
    name: z.string().optional(),
    in: z.array(z.unknown()),
    out: z.unknown().optional(),
    error: typeName.optional(),
});

const modelSchema = z
    .strictObject({
        model: typeName,
        uses,
        fields: parameters.optional(),
        values: z.array(identifier).min(1).optional(),
        notes: z.string().optional(),
    })
    .refine((spec) => (spec.fields === undefined) !== (spec.values === undefined), "needs exactly one of fields or values");

const logicSchema = z.strictObject({
    logic: typeName,
    uses,
    operations: z.record(
        identifier,
        z.strictObject({
            input: parameters.default({}),
            output: typeSource,
            errors: z.array(typeName).default([]),
            rules: lines,
            cases: z.array(caseSchema).min(1, "needs at least one case"),
        }),
    ),
    notes: z.string().optional(),
});

const stateSchema = z.strictObject({
    state: typeName,
    uses,
    fields: parameters,
    actions: z.record(identifier, z.strictObject({ input: parameters.default({}), rules: lines })).default({}),
    notes: z.string().optional(),
});

const screenSchema = z.strictObject({
    view: typeName,
    uses,
    states: z.record(
        identifier,
        z.strictObject({ shows: z.array(identifier).default([]), hides: z.array(identifier).default([]), disabled: z.array(identifier).default([]) }),
    ),
    actions: z.array(z.strictObject({ tap: identifier, from: identifier, to: identifier })).default([]),
    layout: z.string().optional(),
    style: z.string().optional(),
    notes: z.string().optional(),
});

const schemas = { models: modelSchema, logic: logicSchema, state: stateSchema, screens: screenSchema };

const projectSchema = z.strictObject({
    intent: z.literal("0.1"),
    app: typeName,
    targets: z.strictObject({ swift: z.strictObject({ model: z.string().min(1), builds: z.array(z.enum(layers)).min(1) }) }),
});

export type ModelSpec = z.infer<typeof modelSchema>;
export type LogicSpec = z.infer<typeof logicSchema>;
export type StateSpec = z.infer<typeof stateSchema>;
export type ScreenSpec = z.infer<typeof screenSchema>;
export type Operation = LogicSpec["operations"][string];
export type ProjectConfig = z.infer<typeof projectSchema>;

export type Component = { id: string; name: string; uses: string[]; text: string } & (
    | { layer: "models"; spec: ModelSpec }
    | { layer: "logic"; spec: LogicSpec }
    | { layer: "state"; spec: StateSpec }
    | { layer: "screens"; spec: ScreenSpec }
);

export type Project = {
    root: string;
    config: ProjectConfig;
    /** Ordered so that every component comes after the ones it uses. */
    components: Component[];
    models: Map<string, ModelSpec>;
};

export class SpecError extends Error {
    constructor(readonly problems: string[]) {
        super(problems.join("\n"));
        this.name = "SpecError";
    }
}

const nameKey = { models: "model", logic: "logic", state: "state", screens: "view" } as const;

function describe(error: z.ZodError): string {
    return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
}

function readComponents(root: string, problems: string[]): Component[] {
    const specRoot = join(root, "spec");
    if (!existsSync(specRoot)) throw new SpecError([`no spec folder in ${root}`]);
    for (const entry of readdirSync(specRoot)) {
        if (!entry.startsWith(".") && !(layers as readonly string[]).includes(entry)) {
            problems.push(`spec/${entry}: only ${layers.join(", ")} are allowed`);
        }
    }
    const components: Component[] = [];
    for (const layer of layers) {
        const folder = join(specRoot, layer);
        if (!existsSync(folder)) continue;
        for (const file of readdirSync(folder).sort()) {
            if (file.startsWith(".")) continue;
            const path = `spec/${layer}/${file}`;
            if (!file.endsWith(".yaml") || !statSync(join(folder, file)).isFile()) {
                problems.push(`${path}: spec files must be .yaml files`);
                continue;
            }
            const text = readFileSync(join(folder, file), "utf8");
            let raw: unknown;
            try {
                raw = parseYaml(text);
            } catch (error) {
                problems.push(`${path}: ${(error as Error).message}`);
                continue;
            }
            const parsed = schemas[layer].safeParse(raw);
            if (!parsed.success) {
                problems.push(`${path}: ${describe(parsed.error)}`);
                continue;
            }
            const spec = parsed.data as Record<string, unknown>;
            const name = spec[nameKey[layer]] as string;
            if (`${name}.yaml` !== file) problems.push(`${path}: file name must match "${nameKey[layer]}: ${name}"`);
            components.push({ id: `${layer === "screens" ? "view" : layer}.${name}`, name, layer, spec: parsed.data, uses: parsed.data.uses, text } as Component);
        }
    }
    return components;
}

/** The Swift-facing type name, used to reject collisions between layers. */
export function declaredName(component: Component): string {
    return component.layer === "state" ? `${component.name}State` : component.name;
}

function checkLinks(components: Component[], problems: string[]): void {
    const byId = new Map(components.map((component) => [component.id, component]));
    const names = new Map<string, string>();
    for (const component of components) {
        const declared = [declaredName(component)];
        if (component.layer === "logic" && errorNames(component.spec).length > 0) declared.push(`${component.name}Error`);
        for (const name of declared) {
            const other = names.get(name);
            if (other) problems.push(`${component.id}: the name ${name} is already taken by ${other}`);
            names.set(name, component.id);
        }
        for (const link of component.uses) {
            const target = byId.get(link);
            if (!target) {
                problems.push(`${component.id}: uses "${link}", which does not exist`);
                continue;
            }
            const downward = layers.indexOf(target.layer) < layers.indexOf(component.layer);
            const modelToModel = component.layer === "models" && target.layer === "models";
            if (!downward && !modelToModel) problems.push(`${component.id}: cannot use ${link}; links only point downwards`);
        }
    }
}

function orderComponents(components: Component[], problems: string[]): Component[] {
    const byId = new Map(components.map((component) => [component.id, component]));
    const done = new Set<string>();
    const visiting = new Set<string>();
    const ordered: Component[] = [];
    const visit = (component: Component): void => {
        if (done.has(component.id)) return;
        if (visiting.has(component.id)) {
            problems.push(`${component.id}: is part of a circular "uses" chain`);
            return;
        }
        visiting.add(component.id);
        for (const link of component.uses) {
            const target = byId.get(link);
            if (target) visit(target);
        }
        visiting.delete(component.id);
        done.add(component.id);
        ordered.push(component);
    };
    for (const layer of layers) components.filter((component) => component.layer === layer).forEach(visit);
    return ordered;
}

export function errorNames(spec: LogicSpec): string[] {
    return [...new Set(Object.values(spec.operations).flatMap((operation) => operation.errors))];
}

function typeSources(component: Component): [string, string][] {
    switch (component.layer) {
        case "models":
            return Object.entries(component.spec.fields ?? {});
        case "logic":
            return Object.entries(component.spec.operations).flatMap(([name, operation]) => [
                ...Object.entries(operation.input).map(([key, type]): [string, string] => [`${name}.${key}`, type]),
                [`${name}.output`, operation.output] as [string, string],
            ]);
        case "state":
            return [
                ...Object.entries(component.spec.fields),
                ...Object.entries(component.spec.actions).flatMap(([name, action]) =>
                    Object.entries(action.input).map(([key, type]): [string, string] => [`${name}.${key}`, type]),
                ),
            ];
        case "screens":
            return [];
    }
}

/** A component must list every model it names, including ones reached through another model. */
function visibleModels(component: Component, models: Map<string, ModelSpec>): Set<string> {
    const seen = new Set<string>();
    const visit = (link: string): void => {
        const name = link.startsWith("models.") ? link.slice("models.".length) : undefined;
        if (!name || seen.has(name)) return;
        seen.add(name);
        models.get(name)?.uses.forEach(visit);
    };
    component.uses.forEach(visit);
    return seen;
}

function checkTypes(component: Component, models: Map<string, ModelSpec>, problems: string[]): void {
    const visible = visibleModels(component, models);
    for (const [where, source] of typeSources(component)) {
        let type: Type;
        try {
            type = parseType(source);
        } catch (error) {
            problems.push(`${component.id}: ${where}: ${(error as Error).message}`);
            continue;
        }
        for (const model of referencedModels(type)) {
            if (!models.has(model)) problems.push(`${component.id}: ${where}: there is no model called ${model}`);
            else if (!visible.has(model)) problems.push(`${component.id}: ${where}: add models.${model} to uses`);
        }
    }
}

function checkCases(component: Component & { layer: "logic" }, models: Map<string, ModelSpec>, problems: string[]): void {
    for (const [name, operation] of Object.entries(component.spec.operations)) {
        const inputs = Object.entries(operation.input);
        const expectations = new Map<string, string>();
        operation.cases.forEach((testCase, index) => {
            const label = `${component.id}: ${name} case ${index + 1}`;
            if (testCase.in.length !== inputs.length) {
                problems.push(`${label}: expected ${inputs.length} inputs, got ${testCase.in.length}`);
                return;
            }
            inputs.forEach(([key, type], position) => {
                const problem = validateValue(testCase.in[position], parseType(type), models);
                if (problem) problems.push(`${label}: ${key}: ${problem}`);
            });
            const hasOutput = testCase.out !== undefined;
            if (hasOutput === (testCase.error !== undefined)) {
                problems.push(`${label}: needs exactly one of out or error`);
            } else if (testCase.error !== undefined) {
                if (!operation.errors.includes(testCase.error)) problems.push(`${label}: ${testCase.error} is not listed in errors`);
            } else {
                const problem = validateValue(testCase.out, parseType(operation.output), models);
                if (problem) problems.push(`${label}: out: ${problem}`);
            }
            const key = JSON.stringify(testCase.in);
            const expected = JSON.stringify([testCase.out, testCase.error]);
            const earlier = expectations.get(key);
            if (earlier !== undefined && earlier !== expected) problems.push(`${label}: contradicts an earlier case with the same inputs`);
            expectations.set(key, expected);
        });
    }
}

function checkScreen(component: Component & { layer: "screens" }, problems: string[]): void {
    const { states, actions } = component.spec;
    const elements = new Set(Object.values(states).flatMap((state) => [...state.shows, ...state.disabled]));
    for (const action of actions) {
        for (const state of [action.from, action.to]) {
            if (!states[state]) problems.push(`${component.id}: action refers to unknown state "${state}"`);
        }
        if (!elements.has(action.tap)) problems.push(`${component.id}: action taps "${action.tap}", which no state shows`);
    }
}

export function loadProject(root: string): Project {
    const configPath = join(root, "intent.yaml");
    if (!existsSync(configPath)) throw new SpecError([`no intent.yaml in ${root}`]);
    let raw: unknown;
    try {
        raw = parseYaml(readFileSync(configPath, "utf8"));
    } catch (error) {
        throw new SpecError([`intent.yaml: ${(error as Error).message}`]);
    }
    if (raw !== null && typeof raw === "object" && "intent" in raw && raw.intent instanceof Num) raw.intent = raw.intent.raw;
    const config = projectSchema.safeParse(raw);
    if (!config.success) throw new SpecError([`intent.yaml: ${describe(config.error)}`]);

    const problems: string[] = [];
    const found = readComponents(root, problems);
    checkLinks(found, problems);
    const components = orderComponents(found, problems);
    const models = new Map(found.flatMap((c) => (c.layer === "models" ? [[c.name, c.spec] as const] : [])));
    components.forEach((component) => checkTypes(component, models, problems));
    const built = new Set<Layer>(config.data.targets.swift.builds);
    for (const component of components.filter((c) => built.has(c.layer))) {
        for (const link of component.uses) {
            const dependency = components.find((c) => c.id === link);
            if (dependency && !built.has(dependency.layer)) {
                problems.push(`intent.yaml: swift builds ${component.id} but not the ${dependency.layer} layer it uses`);
            }
        }
    }
    if (problems.length > 0) throw new SpecError([...new Set(problems)]);

    for (const component of components) {
        if (component.layer === "logic") checkCases(component, models, problems);
        if (component.layer === "screens") checkScreen(component, problems);
    }
    if (problems.length > 0) throw new SpecError(problems);
    return { root, config: config.data, components, models };
}
