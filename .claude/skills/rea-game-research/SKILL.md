---
name: rea-game-research
description: >
  Uses REA (reverse-engineer-anything) as a game-production tool in the Multiverse Feed project:
  audit the shipped Rust/WASM kernel and web bundle (`npm run rea:audit`), detect ABI or bundle
  drift between builds, and research how a game MECHANIC works in a game the user is authorized
  to examine, then turn it into an original implementation via the gamedev skills. Use when the
  user asks to verify what the build really ships, compare builds, or "understand how game X
  does Y" for our feed. Not for copying games, assets or code, cheats, or DRM/anti-cheat bypass.
---

# REA for game production (Multiverse Feed)

REA answers "what does the shipped artifact actually contain/do?" with evidence. In this project
that serves three jobs. Pair it with the gamedev skills (router → `game-feel`, genre skills…)
which own "how should we build it well?".

## Boundaries (non-negotiable)

- Analyze only: our own artifacts; games/assets the user owns or created; open-source builds whose
  license allows it; or targets the user states they are authorized to examine. If authorization
  is unclear, ask before analyzing.
- Never: circumvent DRM, license checks or anti-cheat; build cheats or tamper with online
  services; extract and reuse another game's code, assets, names, characters, levels or look.
  (REA's own DISCLAIMER forbids these too.)
- Research output is an abstract **mechanic brief** (numbers, rules, timings, feel), never copied
  code or content. The implementation is written fresh in our ECS/genre runtimes, themed by our
  Z axis (our topics, our glyphs) — the result must be an original game, not a recreation.

## Setup (already done on this machine)

| Piece | Location |
|---|---|
| REA 6.10.1 CLI + MCP server | `~/.local/share/rea-node/node-v22.23.5-linux-x64/bin/rea` (own Node 22.23.5; the system Node used by `pi` is untouched) |
| MCP registration | `~/.claude.json` → `mcpServers.rea` (with `REA_WABT_BIN_DIRECTORY`) |
| WABT 1.0.42 (required by `inspect_wasm_artifact`) | `~/.local/share/wabt/wabt-1.0.42/bin` |
| REA's own skill | `~/.claude/skills/reverse-engineer-anything` |

MCP tools appear after Claude Code restarts. Until then (or in scripts) use the CLI; run it from a
directory **outside** the analyzed target, with absolute paths.

## Job A — audit what we ship (every release)

```bash
npm run rea:audit        # builds, then REA-inspects kernel (shared+local) + dist; exit 1 on a failed gate
```

Gates and their meaning are in `scripts/rea-audit.mjs`; the report lands in
`reports/rea/latest.md`. Current baseline (2026-11-25): both kernel variants valid, single import
`env.memory` 10/10 pages (shared only in the shared build), exports
`compute_d/kernel_version/prepare_x/project`, **233 v128 instructions**, bundle 0 parse failures,
0 integrity contradictions, no credential markers.

When a gate fails: read the evidence record named in the report before changing code; a SIMD
count drop means the kernel or build flags changed (check `kernel/.cargo/config.toml`,
`scripts/build-wasm.mjs`); an import/export change is an ABI break with `src/bus/kernel.ts`.

## Job B — detect drift between builds

- Kernel ABI: inspect both builds with `inspect-wasm-artifact`, then
  `rea compare-wasm-interfaces` on the two evidence records.
- Web bundle: `rea analyze-javascript-application` on each `dist/`, then
  `rea compare-application-versions`.
Report observations vs inferences; a static graph does not prove runtime behaviour.

## Job C — mechanic research → original feature

1. **Confirm authorization and the question.** One mechanic per brief ("how does the dash feel
   so responsive?", "how is loot rarity weighted?"). Name the target file and why we may analyze it.
2. **Route the target** with the reverse-engineer-anything skill (it lists the right tool):
   web/HTML5 game → `analyze-web-bundle` / `analyze-javascript-application`; `.wasm` →
   `inspect-wasm-artifact`; Godot `.pck` / UnityFS bundle / iNES → `inspect-artifact`;
   Unity `global-metadata.dat` → `inspect-il2cpp-metadata` (names/types only);
   native → `open_binary` (needs Ghidra/IDA). Prefer runtime observation only when static
   evidence cannot answer, and only on targets the user runs.
3. **Write the brief** with `mechanic-brief.md` (this folder): observed values with Evidence IDs,
   inferences, unknowns. No code excerpts, no asset paths to reuse.
4. **Design it ours**: load the matching gamedev skills (router picks; usually `game-feel`,
   `input-systems` and the genre skill) and map the brief onto:
   - X→Y: new/changed `LocalParamDef` in `src/genres/params.ts` (bounded `[lo, hi]`, calibrated
     `start`, `gain`) so player stats drive it without breaking balance;
   - Z: deterministic numbers in `tuning` (`src/z/generator.ts`), names/glyphs from our topics;
   - runtime: systems in `src/genres/<genre>.ts`, feedback via `ctx.fx.feedback(tier, …)`.
5. **Prove it**: add tests (the gamedev skills list the checks — e.g. fire rate at 30/60/144
   FPS, buffer windows), run `npm test`, `npm run rea:audit`, then ask the user to play it on
   the phone (`npm run mobile`) and report how it feels.

## Gotchas

- REA evidence can be huge (the bundle's semantic graph is ~56 MB). Use summaries /
  `inspect-analysis-view`; `rea:audit` keeps only compact evidence in the repo.
- CLI output is JSON lines: progress records first, the evidence record last.
- `rea doctor` reports `environment_healthy: false` because no native engine (Ghidra/IDA/Kuna)
  is configured — expected; only native-binary jobs need one. Ask before installing Ghidra.
- WAT from REA is a decoded view, not source; byte identity is the SHA-256 in the record.
