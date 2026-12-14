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

const tasks = `service: TaskStore
operations:
  save:
    input: { title: String }
    output: UUID
    errors: [Full]
  clear: {}
`;
const todo = `state: Todo
uses: [services.TaskStore]
fields: { titles: "List<String>", lastId: UUID?, failed: Bool }
actions:
  add:
    input: { title: String }
    rules: [save the title]
    cases:
      - name: keeps the id
        given: { failed: true }
        in: [Milk]
        stubs: { TaskStore.save: { out: 00000000-0000-0000-0000-000000000001 } }
        expect: { lastId: 00000000-0000-0000-0000-000000000001, titles: [Milk] }
        calls: [{ TaskStore.save: [Milk] }]
      - name: reports a full store
        in: [Eggs]
        stubs: { TaskStore.save: { error: Full } }
        expect: { failed: true }
        calls: [{ TaskStore.save: [Eggs] }]
  reset:
    rules: [clear the store]
    cases:
      - calls: [{ TaskStore.clear: [] }]
`;
const todoFiles = (content = todo) => ({ "spec/services/TaskStore.yaml": tasks, "spec/state/Todo.yaml": content });
const todoTests = "swift/Tests/DemoTests/TodoStateTests.swift";

test("emits fake services and tests from state cases, without a model", async () => {
    const root = fixture(todoFiles());
    const calls: string[] = [];
    let expected = 0;
    await build(loadProject(root), {
        generate: generator(calls),
        test: async (_, count) => ((expected = count), { ok: true, output: "" }),
    });
    assert.equal(expected, 5);
    assert.equal(calls.length, 3);
    const source = readFileSync(join(root, todoTests), "utf8");
    assert.match(source, /struct TaskStore_Fake: TaskStore \{/);
    assert.match(source, /func save\(title: String\) async throws -> UUID \{/);
    assert.match(source, /taskStore_fake\.stub_save = \.failure\(TaskStoreError\.full\)/);
    assert.match(source, /let model_ = TodoState\(taskStore: taskStore_fake\)\n {8}model_\.failed = true\n {8}await model_\.add\(title: "Milk"\)/);
    assert.match(source, /let titles_expected: \[String\] = \["Milk"\]\n {8}#expect\(model_\.titles == titles_expected\)/);
    assert.match(source, /== \[\.taskStore_save\(title: "Eggs"\)\]/);
    assert.match(source, /== \[\.taskStore_clear\]/);
    assert.equal((await check(loadProject(root), async (_, count) => ({ ok: count === 5, output: "" }))).tests, 5);
});

test("rejects bad or clashing state cases with clear errors", () => {
    const bad = (from: string, to: string) => problems(todoFiles(todo.replace(from, to)));
    assert.equal(bad("", ""), "");
    assert.match(bad("given: { failed: true }", "given: { fail: true }"), /add case 1: given\.fail is not a field/);
    assert.match(bad("expect: { failed: true }", "expect: { failed: yes please }"), /add case 2: expect\.failed: /);
    assert.match(bad("in: [Milk]", "in: []"), /add case 1: expected 1 input\(s\), got 0/);
    assert.match(bad("TaskStore.save: { error: Full }", "TaskStore.load: { error: Full }"), /add case 2: TaskStore\.load is not an operation of a used service/);
    assert.match(bad("error: Full }", "error: Offline }"), /add case 2: Offline is not listed in errors of TaskStore\.save/);
    assert.match(bad("{ error: Full }", "{}"), /add case 2: stub TaskStore\.save needs exactly one of out or error/);
    assert.match(bad("out: 00000000-0000-0000-0000-000000000001 }", "out: nope }"), /add case 1: stub TaskStore\.save: /);
    assert.match(bad("    cases:\n      - calls", "    cases:\n      - stubs: { TaskStore.clear: { out: 1 } }\n        calls"), /stub TaskStore\.clear returns nothing, so give it only an error/);
    assert.match(bad("TaskStore.save: [Eggs]", "TaskStore.save: []"), /add case 2: TaskStore\.save takes 1 argument\(s\), got 0/);
    assert.match(bad("TaskStore.save: [Eggs]", "TaskStore.save: [[1]]"), /add case 2: TaskStore\.save title: /);
    assert.match(bad("        stubs: { TaskStore.save: { error: Full } }\n", ""), /add case 2: TaskStore\.save returns a value, so add a stub for it/);
    assert.match(bad("reports a full store", "keeps the id"), /add case 2: another case is already named "keeps the id"/);
    assert.match(
        bad("  reset:", "      - { in: [Eggs], stubs: { TaskStore.save: { error: Full } }, expect: { failed: false }, calls: [{ TaskStore.save: [Eggs] }] }\n  reset:"),
        /add case 3: contradicts an earlier case/,
    );
    assert.match(bad("      - calls: [{ TaskStore.clear: [] }]", "      - name: nothing"), /needs expect or calls/);
});

test("adding cases regenerates only that view model", async () => {
    const without = todo.replace(/ {4}cases:\n(?: {6}.*\n| {8}.*\n)+/g, "");
    const root = fixture(todoFiles(without));
    await build(loadProject(root), { generate: generator(), test: passing });
    assert.equal(existsSync(join(root, todoTests)), false);
    write(root, "spec/state/Todo.yaml", todo);
    assert.deepEqual(makePlan(loadProject(root)).steps.filter((s) => s.reason).map((s) => s.component.id), ["state.Todo"]);
});

// Written by the release before state cases. It must never change, or upgrading regenerates code.
const oldLock = `version: 1
scaffold:
  swift/Package.swift: 6aa087c87134327b
  swift/Sources/Demo/Module.swift: 8ad9e534f78816a5
  swift/Tests/DemoTests/Support.swift: 47b663b03dd24276
components:
  services.Greeter:
    spec: dae3993e4f4bc2fa
    interface: 6a0bf42f6e51c2b7
    deps: {}
    files:
      swift/Sources/Demo/Services/Greeter.swift: 506cf05c92aab5bd
      swift/Sources/Demo/Services/GreeterError.swift: 1aa9adbeb092a0d2
  state.Cart:
    spec: 747d717542838338
    interface: 6f24a8cf77ea9d6b
    deps:
      services.Greeter: 6a0bf42f6e51c2b7
    model: m
    files:
      swift/Sources/Demo/State/CartState.swift: 52fae4b29782076b
`;

test("an existing project without state cases keeps its fingerprints", async () => {
    const root = fixture({
        "spec/services/Greeter.yaml": "service: Greeter\noperations:\n  greet:\n    input: { name: String }\n    output: String\n    errors: [Offline]\n",
        "spec/state/Cart.yaml": "state: Cart\nuses: [services.Greeter]\nfields: { note: String }\nactions:\n  hello:\n    input: { name: String }\n    rules: [greet the name]\n",
    });
    rmSync(join(root, "spec/logic/Pricing.yaml"));
    await build(loadProject(root), { generate: generator(), test: passing });
    assert.equal(readFileSync(join(root, "intent.lock"), "utf8"), `# Written by intent. Do not edit.\n${oldLock}`);
});

test("fields and services named like test locals do not clash with them", async () => {
    const root = fixture({
        "spec/services/Model.yaml": "service: Model\noperations:\n  ping: {}\n",
        "spec/state/Todo.yaml": `state: Todo
uses: [services.Model]
fields: { log: Int, model: Int, calls: Int }
actions:
  go:
    cases:
      - expect: { log: 1, model: 2, calls: 3 }
        calls: [{ Model.ping: [] }]
`,
    });
    await build(loadProject(root), { generate: generator(), test: passing });
    const body = readFileSync(join(root, todoTests), "utf8").split("func go_1")[1]!;
    const locals = [...body.matchAll(/^ {8}(?:let|var) (\w+)/gm)].map((m) => m[1]);
    assert.equal(locals.length, 7);
    assert.equal(new Set(locals).size, locals.length, locals.join());
});

test("rejects cases that check nothing and stubs that are never called", () => {
    const counter = (body: string) => problems({ "spec/state/Cart.yaml": `state: Cart\nfields: { count: Int }\nactions:\n  go:\n    cases:\n      - ${body}\n` });
    assert.equal(counter("{ expect: { count: 0 } }"), "");
    assert.match(counter("{ calls: [] }"), /go case 1: checks nothing, so expect a field/);
    assert.match(problems(todoFiles(todo.replace("calls: [{ TaskStore.save: [Eggs] }]", "calls: []"))), /add case 2: stub TaskStore\.save is never called/);
});

test("a field named like an object method is not a contradiction", () => {
    const cart = `state: Cart
fields: { count: Int, constructor: Int }
actions:
  go:
    cases:
      - expect: { count: 1 }
      - expect: { constructor: 1 }
`;
    assert.equal(problems({ "spec/state/Cart.yaml": cart }), "");
});

test("asks for service calls in rule order, only when there are cases", async () => {
    const prompts: string[] = [];
    const generate: Generate = async (request) => {
        prompts.push(request.prompt);
        await generator()(request);
    };
    await build(loadProject(fixture(todoFiles())), { generate, test: passing });
    assert.match(prompts.at(-1)!, /Call services one at a time, in the order the rules give/);
    await build(loadProject(fixture()), { generate, test: passing });
    assert.doesNotMatch(prompts.at(-1)!, /one at a time/);
});

const swiftState = (name: string, services: [string, string][], fields: [string, string, string][], methods: string): string => {
    const injected = services.map(([label, type]) => `${label}: any ${type}`);
    const stored = fields.map(([field, type, value]) => `${field}: ${type} = ${value}`);
    return `import Foundation
import Observation

@MainActor @Observable public final class ${name} {
${fields.map(([field, type]) => `    public var ${field}: ${type}`).join("\n")}
${services.map(([label, type]) => `    private let ${label}: any ${type}`).join("\n")}
    public init(${[...injected, ...stored].join(", ")}) {
${[...services, ...fields].map(([field]) => `        self.${field} = ${field}`).join("\n")}
    }
${methods}
}
`;
};

test("the emitted fakes and tests compile and run with real Swift", { timeout: 15 * 60_000 }, async () => {
    const root = fixture({
        "spec/models/Todo.yaml": "model: Todo\nfields: { title: String }\n",
        "spec/services/TodoStore.yaml": `service: TodoStore
uses: [models.Todo]
operations:
  save:
    input: { todo: Todo }
    output: UUID
    errors: [Full]
  clear:
    errors: [Locked]
`,
        "spec/services/Haptics.yaml": "service: Haptics\noperations: {}\n",
        "spec/state/TodoList.yaml": `state: TodoList
uses: [models.Todo, services.TodoStore, services.Haptics]
fields: { todos: "List<Todo>", lastId: UUID?, message: String }
actions:
  add:
    input: { title: String }
    cases:
      - in: [Milk]
        stubs: { TodoStore.save: { out: 00000000-0000-0000-0000-000000000001 } }
        expect: { todos: [{ title: Milk }], lastId: 00000000-0000-0000-0000-000000000001 }
        calls: [{ TodoStore.save: [{ title: Milk }] }]
      - in: [Eggs]
        stubs: { TodoStore.save: { error: Full } }
        expect: { todos: [], lastId: null, message: Full }
        calls: [{ TodoStore.save: [{ title: Eggs }] }]
  clear:
    cases:
      - given: { todos: [{ title: Milk }] }
        stubs: { TodoStore.clear: { error: Locked } }
        expect: { todos: [{ title: Milk }] }
        calls: [{ TodoStore.clear: [] }]
`,
        "spec/state/Buzzer.yaml": "state: Buzzer\nuses: [services.Haptics]\nfields: { count: Int }\nactions:\n  buzz:\n    cases:\n      - expect: { count: 1 }\n",
        "spec/state/Counter.yaml": "state: Counter\nfields: { count: Int }\nactions:\n  increment:\n    cases:\n      - expect: { count: 1 }\n",
    });
    rmSync(join(root, "spec/logic/Pricing.yaml"));
    rmSync(join(root, "spec/state/Cart.yaml"));
    const count: [string, string, string][] = [["count", "Int", "0"]];
    const code: Record<string, string> = {
        TodoListState: swiftState(
            "TodoListState",
            [["todoStore", "TodoStore"], ["haptics", "Haptics"]],
            [["todos", "[Todo]", "[]"], ["lastId", "UUID?", "nil"], ["message", "String", '""']],
            `    public func add(title: String) async {
        let todo = Todo(title: title)
        do {
            lastId = try await todoStore.save(todo: todo)
            todos.append(todo)
        } catch {
            message = "Full"
        }
    }
    public func clear() async {
        do {
            try await todoStore.clear()
            todos = []
        } catch {}
    }`,
        ),
        BuzzerState: swiftState("BuzzerState", [["haptics", "Haptics"]], count, "    public func buzz() { count += 1 }"),
        CounterState: swiftState("CounterState", [], count, "    public func increment() { count += 1 }"),
    };
    const generate: Generate = async ({ directory, prompt }) => {
        const file = /Write one Swift file: (\S+)/.exec(prompt)![1]!;
        write(directory, file, code[basename(file, ".swift")]!);
    };
    assert.equal(await build(loadProject(root), { generate }), true);
});

// Written by the release before sequences. It must never change, or upgrading rewrites tests.
const caseLock = `version: 1
scaffold:
  swift/Package.swift: 6aa087c87134327b
  swift/Sources/Demo/Module.swift: 8ad9e534f78816a5
  swift/Tests/DemoTests/Support.swift: 47b663b03dd24276
components:
  services.TaskStore:
    spec: 7944ec237cd3a50d
    interface: 8e5b852fcdbcce48
    deps: {}
    files:
      swift/Sources/Demo/Services/TaskStore.swift: 6fad4f31c175efe3
      swift/Sources/Demo/Services/TaskStoreError.swift: dfe172d0bb08ed14
  state.Todo:
    spec: cd54140422dd2a57
    interface: 4bf5cf05da290c49
    deps:
      services.TaskStore: 8e5b852fcdbcce48
    model: m
    files:
      swift/Tests/DemoTests/TodoStateTests.swift: 5606da60ed768d1f
      swift/Sources/Demo/State/TodoState.swift: bad8d5a6b2b79241
`;

test("state cases without sequences keep their fingerprints and generated tests", async () => {
    const root = fixture(todoFiles());
    rmSync(join(root, "spec/logic/Pricing.yaml"));
    rmSync(join(root, "spec/state/Cart.yaml"));
    await build(loadProject(root), { generate: generator(), test: passing });
    assert.equal(readFileSync(join(root, "intent.lock"), "utf8"), `# Written by intent. Do not edit.\n${caseLock}`);
});

const editor = `state: Editor
uses: [models.Note, services.NoteStore]
fields: { title: String, body: String }
actions:
  load:
    cases:
      - stubs: { NoteStore.load: { out: { title: Old, body: Old } } }
        expect: { title: Old, body: Old }
        calls: [{ NoteStore.load: [] }]
  save:
    cases:
      - name: keeps what another device changed
        before: [{ action: load }, { given: { title: Mine } }]
        stubs:
          NoteStore.load: [{ out: { title: Old, body: Old } }, { out: { title: Old, body: Theirs } }]
        calls: [{ NoteStore.load: [] }, { NoteStore.load: [] }, { NoteStore.save: [{ title: Mine, body: Theirs }] }]
      - name: keeps the edit for a retry after a failed save
        before: [{ action: load }, { given: { title: Mine } }, { action: save }]
        stubs:
          NoteStore.load: { out: { title: Old, body: Old } }
          NoteStore.save: [{ error: Offline }, {}]
        calls:
          - { NoteStore.load: [] }
          - { NoteStore.load: [] }
          - { NoteStore.save: [{ title: Mine, body: Old }] }
          - { NoteStore.load: [] }
          - { NoteStore.save: [{ title: Mine, body: Old }] }
      - name: keeps a body edit
        before: [{ action: load }, { given: { body: Mine } }]
        stubs:
          NoteStore.load: [{ out: { title: Old, body: Old } }, { out: { title: Theirs, body: Old } }]
        calls: [{ NoteStore.load: [] }, { NoteStore.load: [] }, { NoteStore.save: [{ title: Theirs, body: Mine }] }]
  refresh:
    cases:
      - name: keeps unsaved edits
        before: [{ action: load }, { given: { title: Mine } }]
        stubs:
          NoteStore.load: [{ out: { title: Old, body: Old } }, { out: { title: Theirs, body: Theirs } }]
        expect: { title: Mine, body: Theirs }
        calls: [{ NoteStore.load: [] }, { NoteStore.load: [] }]
      - name: takes a remote title change
        before: [{ action: load }, { given: { body: Mine } }]
        stubs:
          NoteStore.load: [{ out: { title: Old, body: Old } }, { out: { title: Theirs, body: Old } }]
        expect: { title: Theirs, body: Mine }
        calls: [{ NoteStore.load: [] }, { NoteStore.load: [] }]
`;
const editorFiles = (content = editor) => ({
    "spec/models/Note.yaml": "model: Note\nfields: { title: String, body: String }\n",
    "spec/services/NoteStore.yaml":
        "service: NoteStore\nuses: [models.Note]\noperations:\n  load: { output: Note, errors: [Offline] }\n  save: { input: { note: Note }, errors: [Offline] }\n",
    "spec/state/Editor.yaml": content,
});

test("emits earlier steps and successive stub results", () => {
    const project = loadProject(fixture(editorFiles()));
    const source = [...testFiles(project, project.components.find((c) => c.name === "Editor")!).values()][0]!;
    const save = source.split("func save_1")[1]!.split("@Test")[0]!;
    assert.match(save, /noteStore_fake\.stub_load = Queue_\(\[\.success\(Note\(title: "Old", body: "Old"\)\), \.success\(Note\(title: "Old", body: "Theirs"\)\)\]\)/);
    assert.match(save, /await model_\.load\(\)\n {8}model_\.title = "Mine"\n {8}await model_\.save\(\)\n/);
    assert.match(source.split("func load_1")[1]!.split("@Test")[0]!, /stub_load = Queue_\(\[\.success\(/);
    assert.match(source, /stub_save = Queue_\(\[\.failure\(NoteStoreError\.offline\), \.success\(\(\)\)\]\)/);
});

test("rejects bad sequences and result lists with clear errors", () => {
    const bad = (from: string, to: string) => problems(editorFiles(editor.replace(from, to)));
    const before = "before: [{ action: load }, { given: { title: Mine } }]";
    assert.equal(bad("", ""), "");
    assert.match(bad(before, "before: [{ action: reload }]"), /save case 1: before step 1: reload is not an action/);
    assert.match(bad(before, "before: [{ action: load, in: [1] }]"), /save case 1: before step 1: load takes 0 input\(s\), got 1/);
    assert.match(bad(before, "before: [{ given: { titel: Mine } }]"), /save case 1: before step 1: given\.titel is not a field/);
    assert.match(bad(before, "before: [{ given: { title: [1] } }]"), /save case 1: before step 1: given\.title: /);
    assert.match(bad(before, "before: [{ given: {} }]"), /before\.0\.given: sets no field/);
    assert.match(bad(before, "before: [{ wait: 1 }]"), /before\.0: expected \{ action, in \} or \{ given \}/);
    assert.match(bad(before, "before: []"), /before: /);
    assert.match(bad(", { NoteStore.load: [] }, { NoteStore.save", ", { NoteStore.save"), /save case 1: stub NoteStore\.load lists 2 results, but calls names it 1 time\(s\)/);
    assert.match(bad(", { out: { title: Old, body: Theirs } }]", "]"), /expected \{ out \}, \{ error \} or a list of two or more/);
    assert.match(bad("{ out: { title: Old, body: Theirs } }", "{ out: { title: Old } }"), /save case 1: stub NoteStore\.load result 2: body/);
    assert.match(bad("{ out: { title: Old, body: Theirs } }", "{}"), /save case 1: stub NoteStore\.load result 2 needs exactly one of out or error/);
    assert.match(bad("{ out: { title: Old, body: Theirs } }", "{ error: Full }"), /Full is not listed in errors of NoteStore\.load/);
});

test("rejects given beside before, and result lists that never change", () => {
    const bad = (from: string, to: string) => problems(editorFiles(editor.replace(from, to)));
    assert.match(
        bad("      - name: keeps what another device changed\n", "      - name: keeps what another device changed\n        given: { title: Mine }\n"),
        /save case 1: put given in before, after the step it follows/,
    );
    assert.match(
        bad("{ out: { title: Old, body: Theirs } }]", "{ out: { body: Old, title: Old } }]"),
        /save case 1: stub NoteStore\.load lists identical results, so give one/,
    );
    assert.match(bad("[{ error: Offline }, {}]", "[{}, {}]"), /stub NoteStore\.save lists identical results/);
});

test("explains sequences to the model only when a view model has them", async () => {
    const prompts: string[] = [];
    const generate: Generate = async (request) => {
        prompts.push(request.prompt);
        await generator()(request);
    };
    const sentence = /`before` steps run first on the same view model/;
    await build(loadProject(fixture(editorFiles())), { generate, test: passing });
    assert.match(prompts.at(-1)!, sentence);
    await build(loadProject(fixture(todoFiles())), { generate, test: passing });
    assert.doesNotMatch(prompts.at(-1)!, sentence);
});

test("an earlier step tells two otherwise equal cases apart", () => {
    const cart = (second: string) => `state: Cart
fields: { count: Int }
actions:
  add:
    cases:
      - { before: [{ given: { count: 1 } }], expect: { count: 2 } }
      - { before: [{ given: { count: ${second} } }], expect: { count: 3 } }
`;
    assert.equal(problems({ "spec/state/Cart.yaml": cart("2") }), "");
    assert.match(problems({ "spec/state/Cart.yaml": cart("1") }), /contradicts an earlier case/);
});

test("real Swift fails view models that skip the re-read, overwrite it or drop edits", { timeout: 15 * 60_000 }, async () => {
    const root = fixture(editorFiles());
    rmSync(join(root, "spec/logic/Pricing.yaml"));
    rmSync(join(root, "spec/state/Cart.yaml"));
    const take = "title = note.title; body = note.body";
    const merge = `Note(title: title == base.title ? latest.title : title, body: body == base.body ? latest.body : body)`;
    const reread = "guard let latest = try? await noteStore.load() else { return }";
    const keep = `if title == base.title { title = latest.title }
        if body == base.body { body = latest.body }
        base = latest`;
    const editorState = (save: string, refresh = `${reread}\n        ${keep}`) =>
        swiftState(
            "EditorState",
            [["noteStore", "NoteStore"]],
            [["title", "String", '""'], ["body", "String", '""']],
            `    private var base = Note(title: "", body: "")
    public func load() async {
        guard let note = try? await noteStore.load() else { return }
        base = note; ${take}
    }
    public func save() async {
        ${save}
    }
    public func refresh() async {
        ${refresh}
    }`,
        );
    const save = `${reread}\n        try? await noteStore.save(note: ${merge})`;
    const run = (versions: string[], prompts: string[] = []) =>
        build(loadProject(root), {
            generate: async ({ directory, prompt }) => {
                prompts.push(prompt);
                write(directory, "swift/Sources/Demo/State/EditorState.swift", versions[prompts.length - 1]!);
            },
        });

    const wrong = [
        editorState("try? await noteStore.save(note: Note(title: title, body: body))"),
        editorState(`${reread}\n        _ = latest\n        try? await noteStore.save(note: Note(title: title, body: body))`),
        editorState(save, `${reread}\n        let note = latest\n        base = note; ${take}`),
    ];
    const prompts: string[] = [];
    await assert.rejects(run(wrong, prompts), /Nothing was saved[\s\S]*refresh: keeps unsaved edits/);
    assert.match(prompts[1]!, /save: keeps what another device changed/);
    assert.match(prompts[2]!, /save: keeps what another device changed/);
    const dropsBody = editorState(`${reread}\n        try? await noteStore.save(note: ${merge.replace(/body: body ==.*\)$/, "body: latest.body)")})`);
    const ignoresTitle = editorState(save, `${reread}\n        ${keep.replace("if title == base.title { title = latest.title }\n        ", "")}`);
    assert.notEqual(dropsBody, editorState(save));
    assert.notEqual(ignoresTitle, editorState(save));
    const later: string[] = [];
    await assert.rejects(run([dropsBody, ignoresTitle, ignoresTitle], later), /Nothing was saved[\s\S]*refresh: takes a remote title change/);
    assert.match(later[1]!, /save: keeps a body edit/);
    assert.equal(existsSync(join(root, "swift")), false);
    assert.equal(await run([editorState(save)]), true);
});
