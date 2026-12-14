# Intent

YAML specs to tested Swift. Design: `docs/superpowers/specs/`. Public repo: nothing personal.

- Test: `npm test` (Node 22); the count must be nonzero.
- Real build: `node dist/src/cli.js build examples/todo`
- Least code that works. Output: action first, at most 5 items.
- Keep validation, save-nothing-on-failure and hand-edit protection.
- Never edit `examples/todo/swift` or `intent.lock`.
