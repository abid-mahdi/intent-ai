# Intent

![Status: MVP](https://img.shields.io/badge/status-MVP-orange) ![Node 22+](https://img.shields.io/badge/node-22%2B-339933) ![Output: Swift 6](https://img.shields.io/badge/output-Swift%206-F05138) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Write the spec. Get tested code.** Intent is a compiler from structured YAML specs to application code. The spec format is meant to be language-neutral; only Swift output works today.

## The problem
When AI writes code from a chat, what you asked for stays in the chat. The repository holds only the result, so nobody can tell which behaviour was intended, and the next prompt can change things you did not ask to change.

## What you get
- **The spec is the source.** You edit and review short YAML; the code is generated and committed beside it, because regenerating can give different code.
- **Your examples are the tests.** Each case becomes a test with no AI involved, and nothing is written to the project until every test passes.
- **Small rebuilds.** A rule change regenerates one component; a signature change also regenerates its users.
- **No silent drift.** `intent.lock` records every generated file, so hand edits and stale code are caught.
- **Checks without AI.** `intent plan` and `intent check` never call a model.

## How it works
```mermaid
flowchart LR
    S[YAML specs] --> T["Without AI: models, service protocols, errors, tests"]
    S --> C["Claude: logic, view models, views"]
    T --> R{swift test}
    C --> R
    R -->|all pass| O["swift/ and intent.lock"]
    R -->|"fail, up to 3 attempts"| C
```
A component that fails 3 times stops the build and nothing is written to the project. Code that already passed is reused on the next run. A `service` spec (storage, camera, network) becomes a protocol that your app implements and view models receive.

## Spec to test
A case in [`TodoList.yaml`](examples/todo/spec/state/TodoList.yaml):
```yaml
- name: reports a full store
  in: [Eggs]
  stubs: { TodoStore.save: { error: Full } }
  expect: { todos: [], message: List is full }
  calls: [{ TodoStore.save: [{ title: Eggs, done: false }] }]
```
becomes a Swift Testing test with a recording fake (excerpt):
```swift
todoStore_fake.stub_save = .failure(TodoStoreError.full)
let model_ = TodoListState(todoStore: todoStore_fake)
await model_.add(text: "Eggs")
let todos_expected: [Todo] = []
#expect(model_.todos == todos_expected)
```

## Quick start
Needs macOS 14+, Node 22+ and Swift 6. Building also needs a recent, signed-in [Claude Code](https://claude.com/claude-code): `build` calls Claude and uses your quota. There is no global install, so `intent` on this page means `node dist/src/cli.js`.

```sh
git clone https://github.com/abid-mahdi/intent-ai
cd intent-ai
npm install && npm run build
node dist/src/cli.js check examples/todo   # runs the example's 6 tests, no AI
```
Then change behaviour. In [`Title.yaml`](examples/todo/spec/logic/Title.yaml), add `turn repeated spaces inside into one` to `operations.clean.rules` and `{ name: squeezes spaces, in: ["Oat   milk"], out: Oat milk }` to `operations.clean.cases`, then:
```sh
node dist/src/cli.js plan examples/todo    # shows what will be regenerated
node dist/src/cli.js build examples/todo   # regenerates it and runs all the tests
```

## What works
- Models, service protocols, error enums and tests, written without AI
- Logic, tested by its cases
- View models, tested by their state cases when given
- Incremental rebuilds, resuming a stopped build, and hand-edit detection

## What does not
- Any output other than Swift
- Views are only compile-checked (for macOS, not iOS), and so are view models without cases
- A state case cannot chain actions, give one operation two different results, or observe a field mid-action
- Tests prove only the listed cases, and only the prompt stops the model special-casing them
- Generated code runs unsandboxed in the tests, and hostile code could forge the report
- Only git review catches code and `intent.lock` edited together
- No third-party dependencies, UI tests or random-input tests

This is an MVP, released under the [MIT license](LICENSE). Details are in the [design notes](docs/superpowers/specs/2026-12-13-intent-design.md).

## Built on the shoulders of
- [PDD](https://github.com/promptdriven/pdd): prompts as source, content hashes to pick rebuilds
- [CodeSpeak](https://codespeak.dev) and [Codeplain](https://github.com/Codeplain-ai/codeplain): generated code must pass tests and is never hand-edited
- [Spec Kit](https://github.com/github/spec-kit) and [OpenSpec](https://github.com/Fission-AI/OpenSpec): specs and concrete scenarios beside the code
- [ponytail](https://github.com/DietrichGebert/ponytail): least code
- [i-have-adhd](https://github.com/ayghri/i-have-adhd): action-first output
