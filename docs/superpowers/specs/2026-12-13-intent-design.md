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
2. `stubs` gives each service operation a result: `out`, or a listed `error`. An operation that returns nothing succeeds unless given an error, and one that returns a value needs a stub if it is called.
3. `expect` checks only the fields it names. `calls` is every service call in order, so leaving it out means none.
4. Without a model, the tool writes a recording fake per used service and one Swift Testing test per case.
5. Unknown names, wrong types, repeated case names, contradicting cases, stubs that are never called and cases that check nothing are spec errors.

Cases are part of the spec's fingerprint. A spec without them keeps the fingerprint it had before.

## Re-read, partial save and refresh

Another device may change a record after a view model has loaded it, so a case must be able to load, let the user edit, then save or refresh:

```yaml
refresh:
  cases:
    - name: keeps unsaved edits
      before: [{ action: load }, { given: { title: Mine } }]
      stubs:
        NoteStore.load: [{ out: { title: Old, body: Old } }, { out: { title: Theirs, body: Theirs } }]
      expect: { title: Mine, body: Theirs }
      calls: [{ NoteStore.load: [] }, { NoteStore.load: [] }]
```

1. `before` lists earlier steps on the same view model, in order: run an action (`action`, `in`) or set fields as the user would (`given`). `expect` is checked after the case's own action; `calls` covers every step. A case with `before` takes no `given` of its own, which a load would overwrite: put it in `before`, after the step it follows.
2. A list of results answers successive calls. It has at least two, not all the same, one for each time `calls` names the operation. In a list, `{}` is success for an operation that returns nothing.

Options weighed, smallest first:

1. Nothing new: `given` can stand in for a load only if the loaded copy is a public field, and never proves that loading and saving agree.
2. Result lists alone: only reach an action that loads twice itself.
3. `before` alone: every load returns the same record, so nothing can change elsewhere.
4. Both (chosen): covers all three, checked by ordinary tests.
5. Policy keywords such as `merge:`, or prompt wording: a second language to learn, or nothing that enforces it.

## Hand-written views

A screen spec is optional. For a screen that needs the app's design tokens or custom components, leave the spec out and write the view by hand.

1. Put the view in the app, or any target that imports the generated library. `swift/Sources/<app>` and `swift/Tests/<app>Tests` accept no other files.
2. The app's compiler ties it to the view model: a wrong property or method name, or a wrong type, fails the app build. `intent build` and `intent check` never see the view.
3. To replace a generated view, copy it out first, remove the copy's "Generated" header and add the app's module import if it needs one. `git restore` the original if it was edited, then delete its screen spec and run `intent build`. The build removes the generated file without calling a model (tests still run), and other components keep their fingerprints.
4. Leaving the spec out drops its state and tap checks, the rule that screens use only state, logic and models, and the instructions to the model about the view's `init` and accessibility identifiers.

Options weighed, against what already works (leaving the spec out):

1. Already works: no view is generated, and a hand-written view in the app is compile-checked against the real view model, tokens and components.
2. Specs name components and tokens with signatures: the generated package cannot import the app, so it needs stubs that drift from the real ones, or a separate design system package and third-party dependencies.
3. A generated view would still be checked only by compiling, so look and layout would still be fixed by hand.
4. A "hand-written" mark: it would repeat what leaving the spec out does, and the app build already is the compile check.
5. Chosen: document 1. No new feature.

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
- View models are tested only by their cases. Steps run one after another: a case cannot change a field or a result while an action is suspended, or observe one then.
- Generated code runs unsandboxed in the tests, and hostile code could forge the report.
- Only the prompt stops the model special-casing cases it can see.
- A logic rule change that breaks a view model case is reported against the logic component.
- Views compile for macOS, not iOS. No third-party dependencies.
