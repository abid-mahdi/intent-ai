#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { build, check } from "./build.js";
import { numbered } from "./output.js";
import { isUpToDate, makePlan, readLock } from "./plan.js";
import { loadProject, SpecError } from "./spec.js";

async function main(): Promise<number> {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { force: { type: "string", multiple: true } } });
    const [command, folder = "."] = positionals;
    if (command !== "plan" && command !== "build" && command !== "check") {
        console.error("Run: intent <plan|build|check> [folder] [--force <component>]");
        return 2;
    }
    const project = loadProject(resolve(folder));
    const force = values.force ?? [];

    if (command === "plan") {
        const plan = makePlan(project, readLock(project.root), force);
        const items = [
            ...plan.handEdited.map((edit) => `restore ${edit.file} (hand-edited or missing)`),
            ...plan.unmanaged.map((file) => `move ${file} (not created by intent)`),
            ...plan.steps.filter((step) => step.reason).map((step) => `generate ${step.component.id} (${step.reason})`),
            ...plan.removed.map((id) => `remove ${id}`),
            ...plan.stale.map((file) => `write ${file} (no AI)`),
        ];
        if (isUpToDate(plan) && items.length === 0) console.log("Up to date. Nothing to do.");
        else console.log(`Next: intent build ${folder}\n${numbered(items)}`);
    } else if (command === "build") {
        const changed = await build(project, { force, log: (line) => console.log(line) });
        console.log(changed ? "Built and tested. Next: commit spec/, swift/ and intent.lock" : "Up to date. Nothing generated.");
    } else {
        const result = await check(project);
        if (result.problems.length) {
            console.error(`Check failed:\n${numbered(result.problems)}\nNext: intent plan ${folder}`);
            return 1;
        }
        console.log(`Check passed: code matches the specs, ${result.tests} tests ran.`);
    }
    return 0;
}

main().then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
        if (error instanceof SpecError) {
            console.error(`Fix ${error.problems.length} spec error(s):\n${numbered(error.problems)}`);
        } else {
            console.error(error instanceof Error ? error.message : String(error));
        }
        process.exitCode = 1;
    },
);
