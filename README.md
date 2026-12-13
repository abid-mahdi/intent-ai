# Intent

**Write the spec. Get tested Swift.** You edit specs; code is generated, committed and locked.

![status: MVP](https://img.shields.io/badge/status-MVP-orange) ![node 22+](https://img.shields.io/badge/node-22%2B-339933) ![Swift 6](https://img.shields.io/badge/output-Swift%206-F05138) ![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178C6)

## Spec in, test out
```yaml
- { name: rounds half up, in: [10.05, 50], out: 5.03 }
```

becomes, with no AI:
```swift
@Test("applyDiscount: rounds half up")   // inside PricingTests
func applyDiscount4() throws {
    let actual: Decimal = try Pricing.applyDiscount(total: dec("10.05"), percent: 50)
    let expected: Decimal = dec("5.03")
    #expect(actual == expected)
}
```

```mermaid
flowchart LR
    S[spec/*.yaml] --> T[validate<br/>tests + types] --> G[claude writes code] --> C{swift test}
    C -- fail, up to 3x --> G
    C -- pass --> L[swift/ + intent.lock]
```

## Quick start

Needs Node 22+, Swift 6 and a signed-in [Claude Code](https://claude.com/claude-code).

1. `git clone https://github.com/abid-mahdi/intent-ai && cd intent-ai`
2. `npm install && npm run build`
3. `node dist/src/cli.js check examples/pricing` (no AI)
4. Edit a rule in `examples/pricing/spec/logic/Pricing.yaml`
5. `node dist/src/cli.js build examples/pricing`

## Built on the shoulders of

| Project | Borrowed | Intent differs |
|---|---|---|
| [PDD](https://github.com/promptdriven/pdd) | Prompts are source; content hashes pick what to rebuild | Typed YAML; dependents rebuild only on interface changes |
| [CodeSpeak](https://codespeak.dev) | Generated code must pass tests | Cases are data, compiled to tests without a model |
| [Codeplain](https://github.com/Codeplain-ai/codeplain) | Never hand-edit generated code | A lockfile detects edits |
| [Spec Kit](https://github.com/github/spec-kit) | Specs live beside the code | Intent owns the generated files |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | Concrete scenarios | Scenarios are executable |
| [ponytail](https://github.com/DietrichGebert/ponytail), [i-have-adhd](https://github.com/ayghri/i-have-adhd) | Least code; action-first short lists | Applied to the generator prompt and CLI |

## Honest state

- **Works:** `plan`, `build`, `check`. View models and views are compile-checked only.
- **Not built:** other languages, OpenAPI linking, screenshot approval, random-input rule tests.
- **Beware:** generated code runs unsandboxed during tests, tests only prove listed cases, and only git review catches code and lock edited together. No license yet.
