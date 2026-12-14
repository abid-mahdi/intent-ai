# Intent design (MVP)

## Spec

`intent.yaml` (app, model) and `spec/{models,logic,services,state,screens}/Name.yaml`.

1. No unknown keys or YAML aliases.
2. `uses` points downwards, without cycles: screens → state → logic or services → models. Screens may also use logic. Models may use models.
3. Types: String, Int, Decimal, Bool, Date, UUID, Data, `List<T>`, `T?`, models. In cases, Data is base64 and Date is like `2026-01-31T09:00:00Z`.
4. Cases are type-checked and must not contradict. Decimals stay exact.

## Services and hand-written code

A service is what the app must do itself: storage, camera, network. The tool writes a `Sendable` protocol with `async throws` methods and an error enum; no model is involved. An operation without `output` returns nothing.

View models take each service they use in `init`, so the app passes in its own implementation.

Models are `Codable`, `Hashable`, `Sendable` structs with public inits. SwiftData classes belong to the app and need different names, such as `ItemRecord`, with mapping in the service.

Dates are instants. Generated logic is told to use a UTC Gregorian calendar, so pass local calendar days in as inputs.

## View model cases

An action may list `cases`:

```yaml
add:
  input: { title: String }
  cases:
    - name: reports a full store
      given: { message: "" }
      in: [Milk]
      stubs: { TodoStore.save: { error: Full } }
      expect: { message: List is full }
      calls: [{ TodoStore.save: [Milk] }]
```

1. `given` sets fields after `init`; the rest keep their defaults. `in` lists the inputs in order.
2. `stubs` gives each service operation one result per case: `out`, or a listed `error`. An operation that returns nothing succeeds unless given an error, and one that returns a value needs a stub if it is called.
3. `expect` checks only the fields it names. `calls` is every service call in order, so leaving it out means none.
4. Without a model, the tool writes a recording fake per used service and one Swift Testing test per case.
5. Unknown names, wrong types, repeated case names, contradicting cases, stubs that are never called and cases that check nothing are spec errors.

Cases are part of the spec's fingerprint. A spec without them keeps the fingerprint it had before.

## Build

1. The tool writes the package, models, error enums and tests.
2. It refuses hand edits, unknown files, symlinks and lock paths outside generated folders.
3. `claude -p` writes the rest in a throwaway copy (Read, Write, Edit; user settings off). One file is kept per call.
4. `swift test`, up to 3 attempts. The xunit report must show every case passing.
5. Save only if all pass: new files, then deletions, then the lock.

Code that passed is kept in `~/.cache/intent` until a build succeeds, so a stopped build resumes. It is compiled and tested again before use. View models and views are reused only while everything below them is unchanged.

Regenerate when a component is new, its spec or a dependency's interface changes, or its code is unrecorded.

## Limits

- Not built: Scala, OpenAPI, screenshot approval, random-input and UI tests.
- View models are tested only by their cases. A case cannot give two calls of one operation different results, run actions in sequence, or observe a field while an action is suspended.
- Generated code runs unsandboxed in the tests, and hostile code could forge the report.
- Only the prompt stops the model special-casing cases it can see.
- A logic rule change that breaks a view model case is reported against the logic component.
- Views compile for macOS, not iOS. No third-party dependencies.
