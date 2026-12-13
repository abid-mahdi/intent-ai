# Intent design (MVP)

## Spec

`intent.yaml` (app, model) and `spec/{models,logic,state,screens}/Name.yaml`.

1. No unknown keys or YAML aliases.
2. `uses` points downwards (models may use models), without cycles.
3. Types: String, Int, Decimal, Bool, Date, UUID, `List<T>`, `T?`, models.
4. Cases are type-checked and must not contradict. Decimals stay exact.

## Build

1. The tool writes the package, models, error enums and tests.
2. It refuses hand edits, unknown files, symlinks and lock paths outside generated folders.
3. `claude -p` writes the rest in a throwaway copy (Read, Write, Edit; user settings off). One file is kept per call.
4. `swift test`, up to 3 attempts. The xunit report must show every case passing.
5. Save only if all pass: new files, then deletions, then the lock.

Regenerate when a component is new, its spec or a dependency's interface changes, or its code is unrecorded.

## Limits

- Not built: Scala, OpenAPI, screenshot approval, random-input and UI tests.
- Generated code runs unsandboxed in the tests, and hostile code could forge the report.
- Only the prompt stops the model special-casing cases it can see.
- Views compile for macOS, not iOS. No third-party dependencies.
