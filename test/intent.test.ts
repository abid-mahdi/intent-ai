import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { build, check, judgeTestRun, makePlan, specHash, type Generate, type Test } from "../src/build.js";
import { loadProject } from "../src/spec.js";
import { scaffold, tests as testFiles } from "../src/swift.js";

process.env.INTENT_CACHE = mkdtempSync(join(tmpdir(), "intent-cache-"));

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
        "intent.yaml": "intent: 0.1\napp: Demo\ntargets:\n  swift: { model: m }\n",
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
        return (error as Error).message;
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
        makePlan(loadProject(root)).steps.filter((s) => s.reason).map((s) => s.component.id);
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

test("trusts only a complete test report with the expected count", () => {
    const report = (tests: number, failures = 0) =>
        `<testsuites>\n<testsuite name="TestResults" errors="0" tests="${tests}" failures="${failures}" skipped="0" time="1">\n</testsuite>\n</testsuites>`;
    const passed = { ok: true, output: "Test run with 2 tests passed" };
    assert.equal(judgeTestRun(passed, undefined, 2).ok, false);
    assert.equal(judgeTestRun(passed, "<testsuites>\n", 2).ok, false);
    assert.equal(judgeTestRun(passed, report(0), 2).ok, false);
    assert.equal(judgeTestRun(passed, report(2, 1), 2).ok, false);
    assert.equal(judgeTestRun(passed, report(2), 2).ok, true);
});

test("rejects YAML aliases", () => {
    assert.match(problems({ "spec/logic/Pricing.yaml": pricing.replace("[10.10]", "&loop [*loop]") }), /aliases are not allowed/);
});

test("rejects lock paths outside the generated folders", async () => {
    const root = fixture();
    await build(loadProject(root), { generate: generator(), test: passing });
    const victim = `${root}-victim`;
    writeFileSync(victim, "keep");
    const original = readFileSync(join(root, "intent.lock"), "utf8");
    for (const key of [`../${basename(victim)}`, victim, `swift/Sources/Demo/../../../../${basename(victim)}`]) {
        const hash = createHash("sha256").update("keep").digest("hex").slice(0, 16);
        const entry = `  logic.Gone:\n    spec: a\n    interface: a\n    deps: {}\n    files:\n      "${key}": ${hash}\n`;
        writeFileSync(join(root, "intent.lock"), original.replace("components:\n", `components:\n${entry}`));
        await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /outside the generated folders/);
        assert.equal(readFileSync(victim, "utf8"), "keep");
    }
});

test("regenerates a component whose code is not recorded", async () => {
    const root = fixture();
    await build(loadProject(root), { generate: generator(), test: passing });
    const lock = readFileSync(join(root, "intent.lock"), "utf8");
    writeFileSync(join(root, "intent.lock"), lock.replace(/files:\n +swift\/Sources\/Demo\/State\/CartState\.swift:.*\n/, "files: {}\n"));
    rmSync(join(root, "swift/Sources/Demo/State/CartState.swift"));
    assert.deepEqual(makePlan(loadProject(root)).steps.map((s) => s.reason), [undefined, "no code recorded"]);
});

test("a failed write removes nothing and keeps the old lock", async () => {
    const root = fixture({ "spec/models/Old.yaml": "model: Old\nfields: { a: Int }\n" });
    await build(loadProject(root), { generate: generator(), test: passing });
    const lock = readFileSync(join(root, "intent.lock"), "utf8");
    rmSync(join(root, "spec/models/Old.yaml"));
    write(root, "spec/models/New.yaml", "model: New\nfields: { a: Int }\n");
    mkdirSync(join(root, "swift/Sources/Demo/Models/New.swift"));
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /EISDIR/);
    assert.equal(existsSync(join(root, "swift/Sources/Demo/Models/Old.swift")), true);
    assert.equal(readFileSync(join(root, "intent.lock"), "utf8"), lock);
});

test("refuses to write or delete through a symlink", async () => {
    const root = fixture();
    const outside = mkdtempSync(join(tmpdir(), "intent-outside-"));
    mkdirSync(join(root, "swift/Sources"), { recursive: true });
    symlinkSync(outside, join(root, "swift/Sources/Demo"));
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /symlink/);
    assert.deepEqual(readdirSync(outside), []);

    rmSync(join(root, "swift/Sources/Demo"));
    mkdirSync(join(root, "swift/Sources/Demo"));
    symlinkSync(outside, join(root, "swift/Sources/Demo/Logic"));
    await assert.rejects(build(loadProject(root), { generate: generator(), test: passing }), /symlink/);
    assert.deepEqual(readdirSync(outside), []);
});

test("key order alone is not a spec change, but parameter order is", async () => {
    const [logic] = loadProject(fixture()).components;
    const reordered = { ...logic!, spec: Object.fromEntries(Object.entries(logic!.spec).reverse()) } as typeof logic;
    assert.equal(specHash(reordered!), specHash(logic!));

    const screen = (states: string) => `view: CartView\nstates:\n${states}`;
    const [empty, full] = ["  empty: { shows: [note] }\n", "  full: { shows: [list] }\n"];
    const root = fixture({ "spec/screens/CartView.yaml": screen(empty + full) });
    await build(loadProject(root), { generate: generator(), test: passing });
    write(root, "spec/screens/CartView.yaml", screen(full + empty));
    assert.equal(makePlan(loadProject(root)).upToDate, true);

    const two = (inputs: string) => `logic: Sum\noperations:\n  add:\n    input: ${inputs}\n    output: Int\n    cases: [{ in: [1, 1], out: 2 }]\n`;
    write(root, "spec/logic/Sum.yaml", two("{ a: Int, b: Int }"));
    await build(loadProject(root), { generate: generator(), test: passing });
    write(root, "spec/logic/Sum.yaml", two("{ b: Int, a: Int }"));
    assert.deepEqual(makePlan(loadProject(root)).steps.filter((s) => s.reason).map((s) => s.component.id), ["logic.Sum"]);
});

test("rejects reserved words and clashing Swift names with clear errors", () => {
    assert.match(problems({ "spec/state/Cart.yaml": state.replace("total: Decimal", "class: Int") }), /fields\.class: is a reserved word/);
    assert.match(problems({ "spec/models/CartState.yaml": "model: CartState\nfields: { a: Int }\n" }), /CartState is already taken by models\.CartState/);
});

test("names the input or output that a case gets wrong", () => {
    const logic = (from: string, to: string) => problems({ "spec/logic/Pricing.yaml": pricing.replace(from, to) });
    assert.match(logic("[10.10]", '["ten"]'), /case 1: total: expected a plain decimal number/);
    assert.match(logic("[10.10]", "[]"), /case 1: expected 1 input\(s\), got 0/);
    assert.match(logic("out: 5.05", "out: abc"), /case 1: out: expected a plain decimal number/);
});

test("gives the model the existing code when it regenerates", async () => {
    const root = fixture();
    await build(loadProject(root), { generate: generator(), test: passing });
    const prompts: string[] = [];
    const generate: Generate = async (request) => {
        prompts.push(request.prompt);
        await generator()(request);
    };
    write(root, "spec/logic/Pricing.yaml", pricing.replace("halve it", "halve the total"));
    await build(loadProject(root), { generate, test: passing });
    assert.ok(prompts[0]?.includes(`The current code:\n// ${logicFile}\n`));
});

test("test helpers in generated code never force unwrap", () => {
    const support = scaffold(loadProject(fixture())).get("swift/Tests/DemoTests/Support.swift")!;
    assert.doesNotMatch(support, /try!|\)!/);
});

const greeter = `service: Greeter
operations:
  greet:
    input: { name: String }
    output: String
    errors: [Offline]
  forget: {}
`;
const withService = {
    "spec/services/Greeter.yaml": greeter,
    "spec/state/Cart.yaml": state.replace("[logic.Pricing]", "[logic.Pricing, services.Greeter]"),
};

test("writes a service protocol and error type without a model", async () => {
    const root = fixture(withService);
    const calls: string[] = [];
    await build(loadProject(root), { generate: generator(calls), test: passing });
    assert.equal(calls.length, 2);
    const protocol = readFileSync(join(root, "swift/Sources/Demo/Services/Greeter.swift"), "utf8");
    assert.match(protocol, /public protocol Greeter: Sendable \{/);
    assert.match(protocol, /func greet\(name: String\) async throws -> String\n {4}func forget\(\) async throws\n/);
    assert.match(readFileSync(join(root, "swift/Sources/Demo/Services/GreeterError.swift"), "utf8"), /public enum GreeterError: Error, Equatable, Sendable/);
});

test("view models receive services through init, and a changed service rebuilds them", async () => {
    const root = fixture(withService);
    const prompts: string[] = [];
    const generate: Generate = async (request) => {
        prompts.push(request.prompt);
        await generator()(request);
    };
    await build(loadProject(root), { generate, test: passing });
    assert.match(prompts.at(-1)!, /public init takes `greeter: any Greeter`/);
    write(root, "spec/services/Greeter.yaml", greeter.replace("output: String", "output: Int"));
    assert.deepEqual(makePlan(loadProject(root)).steps.filter((s) => s.reason).map((s) => s.component.id), ["state.Cart"]);
});

test("keeps services between models and view models", () => {
    const uses = (file: string, content: string) => problems({ ...withService, [file]: content });
    assert.match(uses("spec/logic/Pricing.yaml", `${pricing}uses: [services.Greeter]\n`), /cannot use services\.Greeter/);
    assert.match(uses("spec/services/Greeter.yaml", `${greeter}uses: [logic.Pricing]\n`), /cannot use logic\.Pricing/);
    assert.match(uses("spec/screens/CartView.yaml", "view: CartView\nuses: [services.Greeter]\nstates: {}\n"), /cannot use services\.Greeter/);
});

test("carries Data, Date and UUID from cases into tests", () => {
    const stamp = `logic: Stamp
operations:
  later:
    input: { id: UUID, at: Date, blob: Data }
    output: Date
    cases:
      - { in: [6F9619FF-8B86-D011-B42D-00C04FC964FF, "2026-01-31T23:30:00-05:00", aGk=], out: 2026-02-01T04:30:00Z }
`;
    const project = loadProject(fixture({ "spec/logic/Stamp.yaml": stamp }));
    const source = [...testFiles(project, project.components.find((c) => c.name === "Stamp")!).values()][0]!;
    assert.match(source, /uuid\("6F9619FF[^"]*"\), at: date\("2026-01-31T23:30:00-05:00"\), blob: data\("aGk="\)/);
    assert.match(source, /date\("2026-02-01T04:30:00Z"\)/);
    assert.match(problems({ "spec/logic/Stamp.yaml": stamp.replace("aGk=", '"not base64!"') }), /blob/);
});

const failsWith = (file: string, text = ""): Test => async (directory) => {
    const bad = existsSync(join(directory, file)) && readFileSync(join(directory, file), "utf8").includes(text);
    return { ok: !bad, output: "error: nope" };
};
const view = { "spec/screens/CartView.yaml": "view: CartView\nuses: [state.Cart]\nstates: {}\n" };
const viewFile = "swift/Sources/Demo/Screens/CartView.swift";
const stateFile = "swift/Sources/Demo/State/CartState.swift";

test("a failed build keeps passed components for the next run", async () => {
    const root = fixture(view);
    await assert.rejects(build(loadProject(root), { generate: generator(), test: failsWith(viewFile) }), /Nothing was saved/);
    assert.equal(existsSync(join(root, "swift")), false);
    const calls: string[] = [];
    await build(loadProject(root), { generate: generator(calls), test: passing });
    assert.deepEqual(calls, [viewFile]);
    assert.equal(readFileSync(join(root, logicFile), "utf8"), `// ${logicFile}\n`);
});

test("a kept component that no longer passes is generated again", async () => {
    const root = fixture(view);
    await assert.rejects(build(loadProject(root), { generate: generator(), test: failsWith(viewFile) }));
    const cache = process.env.INTENT_CACHE!;
    for (const file of readdirSync(cache, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".swift"))) {
        writeFileSync(join(cache, file), "tampered");
    }
    const calls: string[] = [];
    await build(loadProject(root), { generate: generator(calls), test: async (directory) => {
        const results = await Promise.all([logicFile, stateFile].map((f) => failsWith(f, "tampered")(directory, 0)));
        return results.find((r) => !r.ok) ?? { ok: true, output: "" };
    } });
    assert.deepEqual(calls, [logicFile, stateFile, viewFile]);
    assert.doesNotMatch(readFileSync(join(root, stateFile), "utf8"), /tampered/);
});

test("kept view models are not reused once a dependency's spec changes", async () => {
    const root = fixture(view);
    await assert.rejects(build(loadProject(root), { generate: generator(), test: failsWith(viewFile) }));
    write(root, "spec/logic/Pricing.yaml", pricing.replace("halve it", "halve the total"));
    const calls: string[] = [];
    await build(loadProject(root), { generate: generator(calls), test: passing });
    assert.deepEqual(calls, [logicFile, stateFile, viewFile]);
});

test("a failed claude call reports its reason, not the command", async () => {
    const bin = mkdtempSync(join(tmpdir(), "intent-bin-"));
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho \"You've hit your limit\"\nexit 1\n", { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
        await assert.rejects(build(loadProject(fixture()), { test: passing }), (error: Error) => {
            assert.match(error.message, /You've hit your limit/);
            assert.doesNotMatch(error.message, /--safe-mode/);
            return true;
        });
    } finally {
        process.env.PATH = path;
    }
});

test("fixes the labels of a view's init, so regeneration cannot rename them", async () => {
    const prompts: string[] = [];
    const generate: Generate = async (request) => {
        prompts.push(request.prompt);
        await generator()(request);
    };
    await build(loadProject(fixture(view)), { generate, test: passing });
    assert.match(prompts.at(-1)!, /public init\(cart: CartState\)/);
});
