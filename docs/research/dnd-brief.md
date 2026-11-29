# Mechanic brief — D&D genre: real 5e rules + MMO-dungeon conventions, in first-person 3D

> Abstract description for an ORIGINAL implementation. No copied code, assets, names, levels or art.

## Why not World of Warcraft
Requested target was WoW. Not analyzed: Blizzard's EULA prohibits reverse engineering, the client
is protected by anti-cheat, and it is not available on this machine — REA's DISCLAIMER and the
`rea-game-research` skill both exclude it. We also don't recreate specific games. Instead:
genre conventions that are public knowledge, a legally analyzable open-source MMO, and the
official open D&D rules.

## Source 1 — D&D 5e System Reference Document 5.1 (rules)
- Licence: SRD 5.1 by Wizards of the Coast LLC, **CC-BY-4.0** (attribution in README/ARCHITECTURE).
- Monster stat blocks fetched from the open5e API (`document__slug = wotc-srd`), 2026-11-25.

| Rule | Value used |
|---|---|
| Ability modifier | ⌊(score − 10) / 2⌋ |
| Proficiency bonus | +2 (lv 1–4), +3 (lv 5) |
| Attack | d20 + mod + prof ≥ AC hits; natural 20 = crit (damage dice doubled), natural 1 = miss |
| Advantage / disadvantage | roll 2d20, keep higher / lower |
| Saving throw DC (spells) | 8 + prof + casting mod |
| Initiative | d20 + DEX mod |
| Death saves | at 0 HP: d20 ≥ 10 success; 3 successes stabilise, 3 failures die; nat 1 = 2 failures, nat 20 = regain 1 HP |
| Surprise | stealth (DEX check) vs each monster's passive Perception (10 + WIS mod) → surprised monsters lose their first turn |
| Healing potion | 2d4 + 2 |
| Spell slots (full caster) | L1: 2 · L2: 3 · L3: 4/2 · L4: 4/3 · L5: 4/3/2 |

| SRD monster (template) | CR | AC | HP | Attack |
|---|---|---|---|---|
| Goblin | 1/4 | 15 | 7 (2d6) | +4, 1d6+2 |
| Skeleton (undead) | 1/4 | 13 | 13 (2d8+4) | +4, 1d6+2 |
| Zombie (undead) | 1/4 | 8 | 22 (3d8+9) | +3, 1d6+1 |
| Orc | 1/2 | 13 | 15 (2d8+6) | +5, 1d12+3 |
| Gnoll | 1/2 | 15 | 22 (5d8) | +4, 1d6+2 |
| Bugbear | 1 | 16 | 27 (5d8+5) | +4, 2d8+2 |
| Ogre | 2 | 11 | 59 (7d10+21) | +6, 2d8+4 |
| Owlbear | 3 | 13 | 59 (7d10+21) | +7, 1d10+5 & 2d8+5 |
| Minotaur | 3 | 14 | 76 (9d10+27) | +6, 2d12+4 |
| Wight (undead) | 3 | 14 | 45 (6d8+18) | +4, 1d6+2 (×2) |

Our topic foes are re-skinned onto these numeric templates (e.g. "Alley Cat" plays as a goblin).

## Source 2 — BrowserQuest (Mozilla, code MPL-2.0, content CC-BY-SA 3.0)
REA: `analyze_javascript_application` on `client/js` → Evidence `ev_c1a40f4c…` (49 files, 86,584
AST nodes, 0 parse failures, one WebSocket request, 40 timer relations); `trace_application_feature`
"aggro" → 26 semantic matches (`ev_21d83631…`). Open source, so exact values were then read from the
source (REA's own guidance for complete source trees).

| Observation | Value |
|---|---|
| Aggro check | aggressive mob engages when the player is within `aggroRange` tiles (default 1, some 3) and the mob is idle |
| Threat | each mob keeps a hate list; damage adds hate; target = most hated; on target death switch to the next |
| Leash | empty hate list → mob returns to its spawn position |
| Attack cadence | 800 ms per swing (client) |
| Drops | per-mob weighted % table (e.g. flask 40 %) |
| Damage | weaponLvl·rand(5..10) − armorLvl·rand(1..3), floor rand(0..3) |

## Our design (Multiverse Feed)
- Genre runtime: `src/genres/dnd.ts` — first-person **raycast 3D** grid dungeon (textured walls,
  depth fog, billboard monsters, head-bob), explore ↔ turn-based combat.
- Rules: `src/genres/dnd5e.ts` (pure, tested); dungeon: `src/genres/dungeon.ts` (seeded, connected).
- X→Y "D&D matrix": the kernel projects our 9 stats into the 6 **ability scores** + level +
  potions + inspiration (`DND_PARAMS`); everything else derives from SRD formulas.
- Class = the hero's best ability: STR Fighter · DEX Rogue · INT Wizard · WIS Cleric.
- From Source 2: aggro radius (monsters wake inside their range unless you passed stealth), leash
  (unengaged monsters return), weighted loot drops, nameplates + floating combat text.
- Z: room flavour text from `cast.rooms` (LLM-writable), monsters/loot named by topics.

## Verification
- `tests/dnd5e.test.ts`: modifiers, proficiency, dice, crit doubling, advantage odds, death saves,
  SRD template values, slot table, AC per class, dungeon connectivity and safe start.
- Phone playtest notes (user): …
