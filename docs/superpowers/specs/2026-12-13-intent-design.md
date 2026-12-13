# Intent design (MVP)

## Spec

`intent.yaml` plus `spec/{models,logic,state,screens}/Name.yaml`.

1. Unknown keys are errors.
2. `uses` points downwards (models may use models), with no cycles.
3. Types: String, Int, Decimal, Bool, Date, UUID, `List<T>`, `T?`, models.
4. Cases are type-checked and must not contradict.
5. Decimals keep their source text end to end.

## Build

1. The tool writes the package, models, error enums and tests.
2. It refuses if generated files were edited or unknown files are in the way.
3. `claude -p` writes logic, view models and views in a throwaway copy (Read, Write, Edit only; user settings off). Only the requested file is kept.
4. `swift test`, up to 3 attempts. The xunit report must show every listed case passing.
5. The project is written only after everything passes.

A component is regenerated when it is new, its spec changes, or a dependency's interface changes.

## Limits

- Deferred: Scala, OpenAPI, screenshot approval, random-input and UI tests.
- The model sees the cases; only the prompt stops it special-casing them.
- Views compile for macOS in `swift test`, not iOS.
- `Package.swift` is generated, so no third-party dependencies yet.
- Generated code runs inside the test process, so deliberately hostile code could forge that report.
