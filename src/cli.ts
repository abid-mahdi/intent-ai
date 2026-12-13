#!/usr/bin/env node
import { resolve } from "node:path";
import { build, changes, check, makePlan } from "./build.js";
import { loadProject, numbered } from "./spec.js";

async function main(): Promise<void> {
    const [command, folder = "."] = process.argv.slice(2);
    if (command !== "plan" && command !== "build" && command !== "check") {
        throw new Error("Run: intent <plan|build|check> [folder]");
    }
    const project = loadProject(resolve(folder));

    if (command === "plan") {
        const items = changes(makePlan(project));
        console.log(items.length ? `Next: intent build ${folder}\n${numbered(items)}` : "Up to date. Nothing to do.");
    } else if (command === "build") {
        const changed = await build(project, { log: console.log });
        console.log(changed ? "Built and tested. Next: commit spec/, swift/ and intent.lock" : "Up to date. Nothing generated.");
    } else {
        const result = await check(project);
        if (result.problems.length) throw new Error(`Check failed:\n${numbered(result.problems)}\nNext: intent plan ${folder}`);
        console.log(`Check passed: code matches the specs, ${result.tests} tests ran.`);
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
