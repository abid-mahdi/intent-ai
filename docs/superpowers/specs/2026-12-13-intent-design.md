# Intent design (MVP)

Run `intent plan <folder>` to see what a build would do.

## Layout

```
intent.yaml                     intent, app, targets.swift {model, builds}
spec/{models,logic,state,screens}/Name.yaml
swift/                          generated Swift package
intent.lock                     fingerprints
```

## Spec rules

1. Unknown keys are errors.
2. `uses` points downwards only (models may use models). No cycles.
3. Types: String, Int, Decimal, Bool, Date, UUID, `List<T>`, `T?`, model names.
4. Cases are type-checked. Contradicting cases are errors.
5. Decimals keep their source text end to end.

## Who writes what

| Output | Written by |
|---|---|
| Package, models, error enums, tests | the tool |
| Logic, `<Name>State`, views | `claude -p` |

## Build

1. Validate, then compare fingerprints with `intent.lock`.
2. Refuse if generated files were edited, or a file intent did not create is in the way.
3. Per component, in dependency order: generate in a throwaway copy, keep only the requested file, `swift test`.
4. Retry up to 3 times. The test count must equal the case count.
5. Write to the project only after everything passes.

The model gets Read, Write and Edit only, with user settings, CLAUDE.md, hooks and MCP off.

## Regeneration

A component is regenerated when it is new, its spec changes, a dependency's interface changes, or with `--force <id>`. Changing `model` alone does not regenerate.

## Deferred

1. Scala and other targets
2. OpenAPI linking between apps
3. Screenshot approval
4. Random-input testing of rules, and required boundary cases
5. UI tests for state and screens (compile-checked only today)

## Limits

- Tests run generated code unsandboxed.
- The model sees the cases, so it could special-case them. The prompt forbids it; nothing enforces it.
- Views are compiled for macOS by `swift test`, not for iOS.
- `swift/Package.swift` is generated, so you cannot add dependencies to it yet.
