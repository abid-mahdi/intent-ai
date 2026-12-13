# Intent

**Write the spec. Get tested Swift.** Specs are the source you edit; code is generated, committed and locked.

![status: MVP](https://img.shields.io/badge/status-MVP-orange) ![node 22+](https://img.shields.io/badge/node-22%2B-339933) ![Swift 6](https://img.shields.io/badge/output-Swift%206-F05138) ![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178C6)

## Spec in, test out

```yaml
# spec/logic/Pricing.yaml (excerpt)
cases:
  - { name: rounds half up, in: [10.05, 50], out: 5.03 }
```

becomes, with no AI involved:

```swift
@Test("applyDiscount: rounds half up")
func applyDiscount4() throws {
    let actual: Decimal = try Pricing.applyDiscount(total: dec("10.05"), percent: 50)
    let expected: Decimal = dec("5.03")
    #expect(actual == expected)
}
```

The model writes only the implementation. It never gets to write what "correct" means.

```mermaid
flowchart LR
    S[spec/*.yaml] --> V[validate] --> T[tests + types<br/>no AI] --> G[claude writes code] --> C{swift test}
    C -- fail, up to 3x --> G
    C -- pass --> L[swift/ + intent.lock]
```

## Quick start

Needs Node 22+, Swift 6 and a signed-in [Claude Code](https://claude.com/claude-code).

1. `git clone https://github.com/abid-mahdi/intent-ai && cd intent-ai`
2. `npm install && npm run build`
3. `node dist/src/cli.js check examples/pricing` (no AI)
4. Change a rule or case in `examples/pricing/spec/logic/Pricing.yaml`
5. `node dist/src/cli.js build examples/pricing`

## Built on the shoulders of

| Project | What we borrowed | What Intent does differently |
|---|---|---|
| [PDD](https://github.com/promptdriven/pdd) | Prompts are source; per-unit content hashes decide what to rebuild | Typed YAML; dependents rebuild only when an interface changes |
| [CodeSpeak](https://codespeak.dev) | Specs compile to code that must pass tests | Test cases are data, turned into tests without a model |
| [Codeplain](https://github.com/Codeplain-ai/codeplain) | Never hand-edit generated code | A lockfile detects edits |
| [Spec Kit](https://github.com/github/spec-kit) | Specs live in the repo beside the code | Intent owns the generated files |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | Concrete scenarios next to requirements | Scenarios are executable |
| [ponytail](https://github.com/DietrichGebert/ponytail) | Write the least code that works | Applied to the tool and its generator prompt |
| [i-have-adhd](https://github.com/ayghri/i-have-adhd) | Action first, short numbered output | Applied to CLI messages |

Ideas only: no code was copied.

## Honest state

- **Works:** `plan`, `build`, `check`; models and logic with tests; view models and SwiftUI views (compile-checked only).
- **Not built:** other languages, OpenAPI linking, screenshot approval, random-input rule tests.
- **Know this:** generated code runs unsandboxed on your machine during tests. Passing tests only proves the listed cases.
- **License:** none chosen yet.

[Design](docs/superpowers/specs/2026-12-13-intent-design.md)
