# Mechanic brief — <one mechanic, e.g. "dash responsiveness">

> Abstract description for an ORIGINAL implementation. No copied code, assets, names, levels or art.

## Source and authorization
- Target: <file / build, SHA-256 from REA>
- Why we may analyze it: <own project | open-source licence X | user-authorized>
- Question: <single yes/no or "what value/rule">

## Observations (with REA Evidence IDs)
| Fact | Value | Evidence ID | Static / runtime |
|---|---|---|---|
| e.g. buffer window for the dash press | 0.12 s | ev_… | static |

## Inferences (state the reasoning)
- …

## Unknowns / not covered
- …

## Our design (Multiverse Feed)
- Genre runtime: `src/genres/<genre>.ts`
- X→Y parameter(s): key, `[lo, hi]`, `start`, `gain`, base stats, diff terms
- Z tuning: numbers in `tuning`, theming from our topics
- Feedback tier(s): small / medium / large, sound kind
- Gamedev skills used: <router picks, e.g. game-feel, input-systems, roguelike>

## Verification
- Tests added: …
- `npm test` / `npm run rea:audit`: …
- Phone playtest notes (user): …
