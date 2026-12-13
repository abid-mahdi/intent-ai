# Intent

TypeScript CLI that compiles YAML specs into tested Swift. Design: `docs/superpowers/specs/`.

- Test: `npm test` (Node 22). Confirm a nonzero test count.
- Real build (uses Claude): `node dist/src/cli.js build examples/pricing`
- Least code that works. Output: action first, numbered, max 5 items.
- Keep: validation, save-nothing-on-failure, hand-edit protection. Public repo: nothing personal.
- `examples/pricing/swift` and `intent.lock` are generated. Never edit them.
