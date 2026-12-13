import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import type { Component, Project } from "./spec.js";
import { managedDirs, mechanical, scaffold, sourcePath, tests, type Files } from "./swift.js";

// Per-component content fingerprints, as PDD does. Dependencies are fingerprinted by interface only,
// so changing a rule rebuilds one component rather than everything that uses it.
const hashes = z.record(z.string(), z.string());
const entrySchema = z.strictObject({
    spec: z.string(),
    interface: z.string(),
    deps: hashes,
    model: z.string().optional(),
    files: hashes,
});
const lockSchema = z.strictObject({ version: z.literal(1), scaffold: hashes, components: z.record(z.string(), entrySchema) });

export type LockEntry = z.infer<typeof entrySchema>;
export type Lock = z.infer<typeof lockSchema>;

export const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** What other components compile against. Rules, cases and notes are left out. */
function surface(component: Component): unknown {
    switch (component.layer) {
        case "models":
            return [component.spec.fields, component.spec.values];
        case "logic":
            return Object.entries(component.spec.operations).map(([name, o]) => [name, o.input, o.output, o.errors]);
        case "state":
            return [component.spec.fields, Object.entries(component.spec.actions).map(([name, a]) => [name, a.input])];
        case "screens":
            return [component.name];
    }
}

function interfaceHashes(components: Component[]): Map<string, string> {
    const result = new Map<string, string>();
    for (const component of components) {
        result.set(component.id, hash(JSON.stringify([surface(component), component.uses.map((id) => result.get(id))])));
    }
    return result;
}

export function readLock(root: string): Lock {
    const path = join(root, "intent.lock");
    if (!existsSync(path)) return { version: 1, scaffold: {}, components: {} };
    const parsed = lockSchema.safeParse(parse(readFileSync(path, "utf8")));
    if (!parsed.success) throw new Error("intent.lock is damaged. Run: git restore intent.lock");
    return parsed.data;
}

export const writeLock = (root: string, lock: Lock): void =>
    writeFileSync(join(root, "intent.lock"), `# Written by intent. Do not edit.\n${stringify(lock)}`);

export type Step = {
    component: Component;
    /** Why a model has to write this component again, or undefined to keep its code. */
    reason: string | undefined;
    interfaceChanged: boolean;
    spec: string;
    interfaceHash: string;
    deps: Record<string, string>;
    mechanical: Files;
    tests: Files;
    testCount: number;
    source: string | undefined;
    previous: LockEntry | undefined;
};

export type Plan = {
    scaffold: Files;
    steps: Step[];
    removed: string[];
    /** Files that would be written without a model. */
    stale: string[];
    handEdited: { file: string; component: string | undefined }[];
    unmanaged: string[];
};

export const readIfPresent = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

function listFiles(root: string, directory: string): string[] {
    if (!existsSync(join(root, directory))) return [];
    return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
        const path = `${directory}/${entry.name}`;
        if (entry.name === ".DS_Store") return [];
        return entry.isDirectory() ? listFiles(root, path) : [path];
    });
}

const caseCount = (component: Component): number =>
    component.layer === "logic"
        ? Object.values(component.spec.operations).reduce((total, operation) => total + operation.cases.length, 0)
        : 0;

export function makePlan(project: Project, lock: Lock, force: string[] = []): Plan {
    const components = project.components.filter((c) => project.config.targets.swift.builds.includes(c.layer));
    const unknown = force.filter((id) => !components.some((c) => c.id === id));
    if (unknown.length) throw new Error(`No component called ${unknown.join(", ")}. Check the --force value.`);

    const interfaces = interfaceHashes(project.components);
    const base = scaffold(project);
    const stale = [...base].filter(([file, content]) => lock.scaffold[file] !== hash(content)).map(([file]) => file);
    const handEdited: Plan["handEdited"] = [];
    const inspect = (file: string, recorded: string, component: string | undefined, removed = false): void => {
        const content = readIfPresent(join(project.root, file));
        if (content === undefined ? !removed : hash(content) !== recorded) handEdited.push({ file, component });
    };
    for (const [file, recorded] of Object.entries(lock.scaffold)) inspect(file, recorded, undefined);
    const removed = Object.keys(lock.components).filter((id) => !components.some((c) => c.id === id));
    for (const [id, entry] of Object.entries(lock.components)) {
        for (const [file, recorded] of Object.entries(entry.files)) inspect(file, recorded, id, removed.includes(id));
    }

    const steps = components.map((component): Step => {
        const previous = lock.components[component.id];
        const spec = hash(JSON.stringify(component.spec));
        const interfaceHash = interfaces.get(component.id) ?? "";
        const deps = Object.fromEntries(component.uses.map((id) => [id, interfaces.get(id) ?? ""]));
        const written = mechanical(project, component);
        const testFiles = tests(project, component);
        const source = sourcePath(project, component);
        for (const [file, content] of [...written, ...testFiles]) if (previous?.files[file] !== hash(content)) stale.push(file);

        let reason: string | undefined;
        if (source !== undefined) {
            const changed = Object.keys(deps).filter((id) => previous?.deps[id] !== deps[id]);
            if (!previous) reason = "new";
            else if (previous.spec !== spec) reason = "spec changed";
            else if (changed.length) reason = `interface of ${changed.join(", ")} changed`;
            else if (force.includes(component.id)) reason = "forced";
            else if (!previous.files[source]) reason = "no code recorded";
        }
        return {
            component, reason, spec, interfaceHash, deps, source, previous,
            interfaceChanged: previous?.interface !== interfaceHash,
            mechanical: written,
            tests: testFiles,
            testCount: caseCount(component),
        };
    });

    const known = new Set([...Object.keys(lock.scaffold), ...Object.values(lock.components).flatMap((e) => Object.keys(e.files))]);
    // Anything already on disk where a build would write, or inside a generated folder, that intent did not create.
    const outputs = [...base, ...steps.flatMap((step) => [...step.mechanical, ...step.tests])];
    const collisions = outputs
        .filter(([file]) => !known.has(file) && readIfPresent(join(project.root, file)) !== undefined)
        .filter(([file, content]) => readIfPresent(join(project.root, file)) !== content)
        .map(([file]) => file);
    const strays = managedDirs(project)
        .flatMap((directory) => listFiles(project.root, directory))
        .filter((file) => !known.has(file));
    return { scaffold: base, steps, removed, stale, handEdited, unmanaged: [...new Set([...collisions, ...strays])] };
}

export const isUpToDate = (plan: Plan): boolean =>
    plan.stale.length === 0 && plan.removed.length === 0 && plan.steps.every((step) => step.reason === undefined);
