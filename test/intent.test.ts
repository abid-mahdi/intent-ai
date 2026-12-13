import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { build, check, type Generate, type Test } from "../src/build.js";
import { makePlan, readLock } from "../src/plan.js";
import { loadProject, SpecError } from "../src/spec.js";
import { judgeTestRun, tests as testFiles } from "../src/swift.js";

const pricing = `logic: Pricing
operations:
  half:
    input: { total: Decimal }
    output: Decimal
    errors: [Negative]
    rules: [halve it]
    cases:
      - { in: [10.10], out: 5.05 }
      - { in: [-1], error: Negative }
`;
const state = `state: Cart
uses: [logic.Pricing]
fields: { total: Decimal }
`;

function write(root: string, file: string, content: string): void {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
}

function fixture(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "intent-test-"));
    const all = {
        "intent.yaml": "intent: 0.1\napp: Demo\ntargets:\n  swift: { model: m, builds: [models, logic, state, screens] }\n",
        "spec/logic/Pricing.yaml": pricing,
        "spec/state/Cart.yaml": state,
        ...files,
    };
    for (const [file, content] of Object.entries(all)) write(root, file, content);
    return root;
}

const logicFile = "swift/Sources/Demo/Logic/Pricing.swift";
const generator = (calls: string[] = []): Generate => async ({ directory, prompt }) => {
    const file = /Write one Swift file: (\S+)/.exec(prompt)?.[1] as string;
    calls.push(file);
    write(directory, file, `// ${file}\n`);
    write(directory, "swift/Tests/DemoTests/PricingTests.swift", "tampered");
};
const passing: Test = async () => ({ ok: true, output: "" });
const failing: Test = async () => ({ ok: false, output: "error: nope" });

const problems = (files: Record<string, string>): string => {
    try {
        loadProject(fixture(files));
    } catch (error) {
        assert.ok(error instanceof SpecError);
        return error.message;
    }
    return "";
};

test("loads a valid project in dependency order", () => {
    assert.deepEqual(loadProject(fixture()).components.map((c) => c.id), ["logic.Pricing", "state.Cart"]);
});

test("rejects unknown keys, upward links and bad case values", () => {
    assert.match(problems({ "spec/logic/Pricing.yaml": `${pricing}colour: red\n` }), /colour/);
    assert.match(problems({ "spec/logic/Pricing.yaml": `${pricing}uses: [state.Cart]\n` }), /only point downwards/);
    assert.match(problems({ "spec/logic/Pricing.yaml": pricing.replace("[10.10]", '["ten"]') }), /plain decimal/);
    assert.match(problems({ "spec/logic/Pricing.yaml": pricing.replace("[-1], error: Negative", "[10.10], out: 1") }), /contradicts/);
});

test("writes decimals into tests exactly as the spec has them", () => {
    const project = loadProject(fixture({ "spec/logic/Pricing.yaml": pricing.replace("5.05", "0.1000000000000000000001") }));
    const source = [...testFiles(project, project.components[0]!).values()][0]!;
    assert.match(source, /dec\("0\.1000000000000000000001"\)/);
    assert.match(source, /dec\("10\.10"\)/);
    assert.match(source, /#expect\(throws: PricingError\.negative\)/);
});

test("builds once, keeps only the requested file, then does nothing", async () => {
    const root = fixture();
    const calls: string[] = [];
    assert.equal(await build(loadProject(root), { generate: generator(calls), test: passing }), true);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(readFileSync(join(root, "swift/Tests/DemoTests/PricingTests.swift"), "utf8"), /tampered/);
    assert.equal(await build(loadProject(root), { generate: generator(calls), test: passing }), false);
    assert.equal(calls.length, 2);
    assert.deepEqual((await check(loadProject(root), passing)).problems, []);
});

test("saves nothing when a component keeps failing", async () => {
    const root = fixture();
    const calls: string[] = [];
    await assert.rejects(build(loadProject(root), { generate: generator(calls), test: failing }), /Nothing was saved/);
    assert.equal(calls.length, 3);
    assert.equal(existsSync(join(root, "swift")), false);
    assert.equal(existsSync(join(root, "intent.lock")), false);
});

test("a rule change rebuilds one component, a signature change rebuilds its users", async () => {
    const root = fixture();
    await build(loadProject(root), { generate: generator(), test: passing });
    const reasons = () =>
        makePlan(loadProject(root), readLock(root)).steps.filter((s) => s.reason).map((s) => s.component.id);
    write(root, "spec/logic/Pricing.yaml", pricing.replace("halve it", "halve the total"));
    assert.deepEqual(reasons(), ["logic.Pricing"]);
    write(root, "spec/logic/Pricing.yaml", pricing.replace("errors: [Negative]", "errors: [Negative, TooBig]"));
    assert.deepEqual(reasons(), ["logic.Pricing", "state.Cart"]);
});

test("catches hand edits and refuses to overwrite them", async () => {
    const root = fixture();
    await build(loadProject(root), { generate: generator(), test: passing });
    write(root, logicFile, "mine");
    assert.match((await check(loadProject(root), passing)).problems.join(), /changed by hand/);
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /hand-edited/);
    rmSync(join(root, "spec/state/Cart.yaml"));
    rmSync(join(root, "spec/logic/Pricing.yaml"));
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /hand-edited/);
    assert.equal(readFileSync(join(root, logicFile), "utf8"), "mine");
});

test("refuses to overwrite files it did not create", async () => {
    const root = fixture({ "swift/Package.swift": "// mine\n" });
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /did not create/);
    assert.equal(readFileSync(join(root, "swift/Package.swift"), "utf8"), "// mine\n");
});

test("a run with the wrong number of tests is a failure", () => {
    assert.equal(judgeTestRun({ ok: true, output: "Test run with 0 tests passed" }, 2).ok, false);
    assert.equal(judgeTestRun({ ok: true, output: "no tests" }, 2).ok, false);
    assert.equal(judgeTestRun({ ok: true, output: "Test run with 2 tests in 1 suite passed" }, 2).ok, true);
});
