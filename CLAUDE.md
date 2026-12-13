# Intent

TypeScript CLI that compiles YAML specs into tested Swift. Design: `docs/superpowers/specs/`.

- Test: `npm test` (Node 22). Confirm a nonzero test count.
- Real build (uses Claude): `node dist/src/cli.js build examples/pricing`
- Style: least code that works; output is action first, numbered, max 5 items.
- Keep: validation, the save-nothing-on-failure rule, hand-edit protection.
- `examples/pricing/swift` and `intent.lock` are generated. Never edit them.
- Commits: conventional. This repo is public: nothing personal.
