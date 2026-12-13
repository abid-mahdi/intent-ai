# Intent

**Write the spec. Get tested Swift.** You edit specs; the code is generated, committed and locked.

```yaml
- { name: rounds half up, in: [10.05, 50], out: 5.03 }   # in spec/logic/Pricing.yaml
```
becomes a Swift test with no AI, and Claude writes code until it passes:
```swift
let actual: Decimal = try Pricing.applyDiscount(total: dec("10.05"), percent: 50)
let expected: Decimal = dec("5.03")
#expect(actual == expected)
```

A stopped build resumes where it left off. A `service` spec (storage, camera, network) becomes a Swift protocol that your app implements and view models receive.

## Quick start
Needs Node 22+, Swift 6 and a signed-in [Claude Code](https://claude.com/claude-code).

1. `git clone https://github.com/abid-mahdi/intent-ai && cd intent-ai && npm install && npm run build`
2. Edit a rule in `examples/pricing/spec/logic/Pricing.yaml`
3. `node dist/src/cli.js build examples/pricing`

## Built on the shoulders of
- [PDD](https://github.com/promptdriven/pdd): prompts as source, content hashes to pick rebuilds
- [CodeSpeak](https://codespeak.dev) and [Codeplain](https://github.com/Codeplain-ai/codeplain): generated code must pass tests and is never hand-edited
- [Spec Kit](https://github.com/github/spec-kit) and [OpenSpec](https://github.com/Fission-AI/OpenSpec): specs and concrete scenarios beside the code
- [ponytail](https://github.com/DietrichGebert/ponytail) and [i-have-adhd](https://github.com/ayghri/i-have-adhd): least code, action-first output

## Honest state
MVP, Swift only. Logic is tested; view models and views are compile-checked. No license yet.
Tests only prove listed cases, and only git review catches code and lock edited together.
