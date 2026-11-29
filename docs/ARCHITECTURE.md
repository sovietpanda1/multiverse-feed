# Multiverse Feed — ארכיטקטורה

פיד גלילה אנכי של מיקרו-משחקים **לטלפון**. וקטור סטאטס אחד של השחקן (X) עובר בין **13 ז'אנרים** שונים לגמרי (Y). את המשחקים עצמם מייצר מנוע קומבינטורי של נושאים וזמן (Z). הקרנל כתוב ב-**Rust** ומקומפל ל-WASM SIMD.

> כל מספר במסמך הזה נמדד על הקוד שבריפו (Firefox במסך טלפון 390×844, `npm run dev`), אלא אם כתוב אחרת.

---

## 1. ארכיטקטורה ברמה גבוהה

```
┌──────────────────────────── Browser (cross-origin isolated) ─────────────────────────────┐
│                                                                                           │
│  MAIN THREAD                                         Z-WORKER (Web Worker)                │
│  ┌───────────────┐   swipe    ┌──────────────┐       ┌──────────────────────────────┐     │
│  │ Feed          │──────────▶│ bus.swap()   │       │ generator.ts (deterministic) │     │
│  │ (gestures,    │           │ CAS READY→   │       │  candidates × synergy → spec │     │
│  │  game loop)   │           │ ACTIVE       │       │ compiler.ts                  │     │
│  └──────┬────────┘           └──────┬───────┘       │  spec → B^(Y) blocks + JSON  │     │
│         │ project()                 │               │  → memcpy into ring slot     │     │
│  ┌──────▼────────┐                  │               └──────────┬───────────────────┘     │
│  │ Rust→WASM SIMD│                  │                          │ async, off hot path     │
│  │ kernel (2 KB) │                  │               ┌──────────▼───────────────────┐     │
│  └──────┬────────┘                  │               │ llm.ts → Gemma 4 E4B (local) │     │
│         │                           │               │ constrained JSON → upgrade   │     │
│  ┌──────▼─────────┐ ┌────────────┐  │               │ READY slot in place          │     │
│  │ ECS (SoA)      │ │ Renderer   │  │               └──────────────────────────────┘     │
│  │ 13 genre runtimes│ │ Canvas2D │  │                                                    │
│  └──────┬─────────┘ └─────┬──────┘  │                                                    │
│         ▼                 ▼         ▼                          ▼                         │
│  ════════════════ ONE WebAssembly.Memory (SharedArrayBuffer, 640 KiB, fixed) ═══════════  │
│   Rust stack │ X_RAW │ X_HAT │ CTRL(atomics) │ D(x) │ Y_OUT │ RING[4 × 64 KiB] │ ECS       │
└───────────────────────────────────────────────────────────────────────────────────────────┘
          │ ledger.commit() (async)                                ▲ Ollama / llama.cpp
          ▼                                                        │ (localhost, proxied)
   ┌───────────────────────────────┐
   │ Ledger server (Node)          │  append-only, SHA-256 hash chain,
   │ server/ledger-server.mjs      │  re-validates every event with shared/ledger-rules.mjs
   └───────────────────────────────┘
```

### מחזור החיים של גלילה אחת

| שלב | איפה | עלות |
|---|---|---|
| 1. `bus.swapToNext()` — CAS על מצב הסלוט + עדכון מצביע `ACTIVE` | main | אטומיקס בלבד, 0 הקצאות |
| 2. `kernel.project(slot)` — `B^(Y) ⊙ D(x)` לכל K פרמטרים | Rust → WASM SIMD | **0.5–1.5 µs** ל-5–10 בלוקים |
| 3. `world.reset()` + `runtime.enter()` | main | איפוס masks ו-free-list, ללא הקצאה |
| 4. `postMessage('swapped')` → ה-worker ממלא את הסלוט שהתפנה | worker | ~2 ms, מחוץ ל-hot path |
| **סה"כ hot swap** | | **0.06–1.1 ms** בכל 13 הז'אנרים (היעד היה < 200 ms) |

בסוף משחק: `ledger.commit()` רץ אסינכרונית. אחריו `bus.writeX()` מחשב מחדש את x̂ ואת D(x), והשחקן המעודכן נשלח ל-worker כדי שישפיע על ההתאמה לשחקן במשחקים הבאים.

---

## 2. שכבת התרגום X → Y (נרמול Block-Matrix)

### 2.1 Soft-cap לוגריתמי (ציר X)
```
x̂_i = ln(1 + s_i / 10)          s=10 → 0.69   s=100 → 2.40   s=1000 → 4.62   s=10⁴ → 6.91
```

### 2.2 המטריצה הפנימית — הפרשים בתוך השחקן
```
D_ij(x) = sgn(x̂_i − x̂_j) · ln(1 + |x̂_i − x̂_j|)          D ∈ ℝ^{12×12}  (9 סטאטס + 3 lanes ריפוד)
```
D אנטי-סימטרית (`D_ji = −D_ij`), והאלכסון שלה אפס. היא מקודדת את **צורת** הבילד ("glass cannon" לעומת "טנק") בנפרד מה**גודל** שלו.

### 2.3 המטריצה החיצונית — בלוק לכל פרמטר מקומי
לכל ז'אנר Y ולכל פרמטר מקומי k (Recoil, Crit, Production_Rate וכו') יש בלוק `W^(Y,k) ∈ ℝ^{12×12}`. בנוסף יש וקטור בסיס `w_base`, הטיה `b` וטווח `[lo, hi]`:
```
z_k = w_base^(Y,k) · x̂  +  Σ_ij W_ij^(Y,k) · D_ij  +  b^(Y,k)          (Hadamard + reduction)
y_k = lo_k + (hi_k − lo_k) · σ(z_k)
```
כשרוצים פרמטר שבו "פחות זה טוב יותר" (למשל cooldown), פשוט מגדירים `lo > hi`.

**טריק האנטי-סימטריה:** כש-`D_ab` מקבל משקל v, הקומפיילר כותב `W_ab = +v/2` ו-`W_ba = −v/2`. כך `Σ W⊙D = v·D_ab` בדיוק, ואין ספירה כפולה.

### 2.4 ערבויות האיזון (נבדקות בטסטים)
| ערבות | מנגנון | טסט |
|---|---|---|
| חסימה: אף סטאט לא שובר ז'אנר | `y_k ∈ [lo, hi]` תמיד (סיגמואיד) | וקטורים עד 10⁷ |
| שחקן חדש מקבל אותה חוויה בכל נושא | `b = logit(start) − w_base·x̂₀` (D=0 בבסיס) | `start` ±0.1% |
| נושא משנה את *הצורה*, לא את *העוצמה* | אחרי mods: `Σ|w_base| ← gain` | gain נשמר |
| צורת הבילד מוגבלת | `Σ|diff| ≤ DIFF_BUDGET = 1.0` | ✔ |
| תשואה פוחתת | log soft-cap + סיגמואיד | 100→1000 נותן פחות מ-10→100 |
| בילד ≠ סכום | Glass cannon מקבל יותר Crit, טנק מקבל יותר DR | ✔ |
| מיפוי חוצה-ז'אנרים | Armor/HP → Storage ב-Tycoon, Damage → Click power | ✔ |

### 2.5 מיפוי מלא ל-MVP
המיפוי של כל 13 הז'אנרים (82 פרמטרים מקומיים) מוגדר ב-[src/genres/params.ts](../src/genres/params.ts). דוגמאות לאותו וקטור X שמתורגם אחרת בכל ז'אנר:

| סטאט X | FPS | RTS | Puzzle | Sport | D&D |
|---|---|---|---|---|---|
| Agility | Recoil ↓, Reload ↓ | Unit speed | Combo bonus | Accuracy | Sneak +d20 |
| Luck | Headshot | Start resources | Bomb-tile chance | Perfect shot | Rerolls, crit range |
| Armor | Damage reduction | Base HP | — | (diff vs stamina) | Damage reduction |
| Stamina | Recoil, Magazine | Unit cap | Extra time | Extra shots | — |
| Crafting | Magazine, Reload | Unit cost ↓ | Score × | Curve | Persuade |

---

## 3. WASM Bus — מפת זיכרון ופרוטוקול

### 3.1 הקרנל ב-Rust ([kernel/src/lib.rs](../kernel/src/lib.rs))
- `#![no_std]`, בלי הקצאות ובלי libm. `ln` ו-`exp` ממומשים כפולינומים ב-`core::arch::wasm32` (‏`f32x4_*`, `v128_bitselect`, `u32x4_shr`).
- נבנה עם `+simd128` ו-`--import-memory`: הקרנל **לא מחזיק** זיכרון משלו אלא עובד ישר על ה-bus. ה-stack שלו (32 KiB, `--stack-first`) יושב בדף 0.
- **shared ו-local:** Rust יציב לא יכול לקשר `--shared-memory` בלי לבנות את `core` מחדש עם `+atomics` (דורש nightly ו-build-std). הקרנל לא משתמש בפקודות atomic, ולכן [scripts/build-wasm.mjs](../scripts/build-wasm.mjs) מנתח את ה-binary ומדליק בית אחד: דגל ה-`shared` של ה-memory import. הוא גם מוודא שה-statics של Rust לא חורגים מדף 0. אחר כך V8 מאמת את שתי הגרסאות.
- הטסטים משווים את הקרנל ל-reference ב-JS בכל 13 הז'אנרים (520 וקטורים אקראיים, סטייה מותרת עד ‎2·10⁻⁴‎ מהטווח).

### 3.2 מפת זיכרון (10 דפים = 640 KiB, קבוע)
```
0x00000  Rust     shadow stack (32 KiB) + statics — שייך לקרנל
0x10000  X_RAW   f32[12]     raw stats (מה-Ledger)
0x10040  X_HAT   f32[12]     ln(1+s/10)
0x10080  CTRL    i32[32]     MAGIC HEAD TAIL ACTIVE X_VERSION SWAPS · SLOT_STATE[4] · SLOT_SEQ[4]   (Atomics)
0x10100  D       f32[144]    D(x)
0x10400  Y_OUT   f32[16]     y_k של המשחק הפעיל
0x11000  RING    4 × 64 KiB  slot = [hdr 64B | K×640B blocks | … | 0x3000: spec JSON ≤ 52 KiB]
0x51000  ECS     13 SoA arrays × 1024 entities  (x y vx vy hp maxHp radius speed damage cooldown timer value | mask kind team glyph target level) + free-list
```
פורמט בלוק (640 בייט = 40 × v128): `W[144] | w_base[12] | bias | lo | hi | reserved`. ה-reduction של `W⊙D` הוא **36 פעולות `f32x4_mul/add`**, ובנוסף 3 פעולות עבור `w_base·x̂`.

**Ring (SPSC, lock-free):** יש producer אחד (ה-worker) ו-consumer אחד (ה-feed). מצבי סלוט: `EMPTY → WRITING → READY → ACTIVE → EMPTY`.
- **Prefetch:** `CAS EMPTY→WRITING`, memcpy, `READY`, `HEAD++`.
- **Swap:** `CAS READY→ACTIVE`, הסלוט הפעיל הקודם עובר ל-`EMPTY`, `TAIL++`. ה-swap רק מעביר מצביע, בלי העתקה ובלי הקצאה.
- **שדרוג LLM:** `CAS READY→WRITING` רק אם `SLOT_SEQ` תואם. אם השחקן כבר הגיע לסלוט (`ACTIVE`), השדרוג נכשל בשקט.

**Fallback:** כשאין cross-origin isolation (באירוח סטטי בלי headers, או בטלפון שנכנס דרך `http://` רגיל ולא HTTPS), הזיכרון נוצר כלא-משותף וה-kernel נטען בגרסת "local". ה-worker שולח את ה-image ב-transfer, וה-main מבצע את ה-commit. ה-swap נשאר העברת מצביע, וההעתקה היחידה קורית בזמן ה-prefetch.

---

## 4. ציר Z — סכמה ואלגוריתם

### 4.1 ציון סינרגיה
```
S = 100 · P · ( 0.35·GT + 0.15·TT + 0.15·TR + 0.10·ERA + 0.15·FIT + 0.10·NOV )
```
| איבר | משמעות |
|---|---|
| GT | דירוג ז'אנר×נושא 1..5 בסגנון MGT, ממוצע של שני הנושאים, מנורמל ל-[0,1] |
| TT | תאימות נושא×נושא: טבלת תגיות + השלמת תפקידים (subject+activity = "כלב" + "שוד בנק") |
| TR | טרנד בזמן: גל עונתי לכל נושא (מחזור של 9–31 יום) + רעש שבועי דטרמיניסטי |
| ERA | זיקה של שני הנושאים לעידן (past/present/future) |
| FIT | `½ + ½·cos(trains_Y, x̂ − mean(x̂))`: הפיד נוטה לכיוון הבילד של השחקן |
| NOV | עונש על ז'אנרים ונושאים מ-8 המשחקים האחרונים, **כולל המשחקים שכבר בתור** |
| P | ×0.6 אם אחד הדירוגים הוא 1 (שילוב "אסור") |

**בחירה:** ה-worker מונה את כל המועמדים: 13 ז'אנרים × 136 זוגות נושאים × 3 עידנים = 5,304, עם caches לטרנד, להתאמה לשחקן ולתאימות הנושאים. הוא מחשב ציון לכל אחד ודוגם עם softmax (τ=6) מ-PRNG שה-seed שלו הוא `hash(player, seq)`. אותם קלטים נותנים תמיד אותו spec, עד הבייט.

### 4.2 חלוקת סמכויות
| שכבה | אחראית על | אסור לה |
|---|---|---|
| מנוע חוקים דטרמיניסטי ([generator.ts](../src/z/generator.ts)) | כל מספר שמשפיע על איזון: HP, קצבים, מטרות, קושי, XP | — |
| LLM (Gemma, [llm.ts](../src/z/llm.ts)) | שמות, גליפים, נרטיב, ו-**mods חסומים** (±0.5) | לגעת במספרים, להפוך סוג של event, להמציא פרמטר או סטאט |

### 4.3 GameSpec — מבנה אחיד ל-13 הז'אנרים
ה-spec הוא `cast` (מה הז'אנר צריך מציר Z) ועוד `tuning` (מספרים דטרמיניסטיים). הטבלה `GENRE_CAST` קובעת לכל ז'אנר מה הוא מקבל, וזה גם מה שקובע את הסכמה ש-Gemma כפוף לה (אורכי רשימות מדויקים):

| ז'אנר | cast | מטרה |
|---|---|---|
| FPS | enemies 3, boss, loot 1 | kills / boss |
| TPS | enemies 3, boss, loot 1 | kills מכיסוי |
| ARPG | enemies 3, boss, loot 3 (rarity) | packs ואז boss |
| RPG | enemies 3, boss, allies 1, loot 1 | 3 קרבות |
| RTS | enemies 3, boss (HQ), allies 3, resource, stations 1 | destroy base |
| Roguelike | enemies 3, boss, loot 2 | collect / survive / boss |
| Tycoon | stations 4, resource, events 3 | reach money |
| Simulation | stations 4, resource, events 3 | build ושמירה על המושבה |
| Puzzle | loot 5 (tiles) | score |
| Sandbox | stations 4 (blocks), loot 2 (materials) | blueprint |
| Battlegrounds | enemies 3 (bots), loot 2 | last standing |
| Sport | enemies 2 (keeper, wall), loot 1 (ball), resource | goals |
| D&D | rooms 5, enemies 3, boss, loot 2 | clear rooms |

דוגמה (מקוצרת; ההגדרה המלאה ב-[schema.ts](../src/z/schema.ts)):
```jsonc
{
  "specVersion": 2, "id": "a1b2c3d4", "seq": 0, "seed": 2505035670,
  "genre": "roguelike", "topics": ["dog", "bank_heist"], "era": "present",
  "title": "Furry Job", "pitch": "...", "narrative": { "intro": "...", "win": "...", "lose": "..." },
  "theme": { "bg": "#2a2620", "fg": "#f4f1ea", "accent": "#e0a458", "accent2": "#d4af37" },
  "hero": { "name": "Rex the Good Boy", "glyph": "🐕" },
  "objective": { "type": "collect", "target": 16, "timeLimitSec": 80, "label": "Grab 16 × Money Bag" },
  "difficulty": 0.4,
  "synergy": { "score": 76.1, "genreTopic": 0.75, "topicTopic": 0.88, "trend": 0.62, "era": 1, "playerFit": 0.5, "novelty": 1 },
  "cast": { "enemies": [{ "name": "Security Guard", "glyph": "👮", "hp": 25, "speed": 70, "damage": 7, "radius": 14, "weight": 0.55 }], "boss": {}, "loot": [] },
  "tuning": { "waveInterval": 5, "spawnPerWave": 5 },
  "mods": { "base": [{ "param": "moveSpeed", "stat": "speed", "delta": 0.1 }], "diff": [{ "param": "moveSpeed", "a": "speed", "b": "crafting", "delta": 0.25 }] },
  "rewards": { "xp": 95, "trains": { "damage": 0.3, "agility": 0.25, "hp": 0.2, "luck": 0.15, "stamina": 0.1 } },
  "source": "deterministic"
}
```

## 4.5 Genesis: מנוע שמייצר את המשחקים עצמם (Rust → WASM)

עד עכשיו ה-Z בחר ז'אנר ונושאים, וזה הלביש סימולציה שנכתבה ביד. מעכשיו **המשחק עצמו נוצר אוטומטית** בקרייט [genesis/](../genesis/), שכתוב ב-Rust ומקומפל ל-WASM (בלי imports, בערך 210 KB). Z מחליט **מה** לייצר: ז'אנר × נושאים × עידן וקושי. Genesis מייצר **את המשחק**.

```
genre prior ──sample──► genome × 8 ──► playtest (bots) ──► fitness ──► (μ+λ) × 2 generations ──► best genome
                                         skilled ×2 · novice · idle                                  │
spec.genome (200 f32) ◄──────────────────────────────────────────────────────────────────────────────┘
        └──► Genesis VM (Rust/WASM) — אותו קוד בפיד, בשרת, בטסטים וב-Lab
```

| קובץ | תפקיד |
|---|---|
| [genome.rs](../genesis/src/genome.rs) | המשחק כ-data, בהשראת VGDL: מפה, מצלמה, מצב (coop/ffa/teams), עד 3 יכולות, עד 6 ארכיטיפים (תפקיד × התנהגות × spawn), עד 10 חוקים `when → then`, תנאי ניצחון. 200 floats קבועים |
| [gen.rs](../genesis/src/gen.rs) | **ז'אנר = התפלגות, לא תבנית.** לכל ז'אנר יש prior: הסתברויות על מכניקות וטווחי מספרים. 20% "multiverse crossover" שמשתיל מכניקה מז'אנר אחר. בנוסף: mutation ו-`repair`, שמבטיח שכל הפניה תקפה ושאפשר להגיע לכל יעד |
| [bots.rs](../genesis/src/bots.rs) | סוכנים שלא יודעים כלום על ז'אנרים. הם קוראים את הגנום (חוקים, יעד, יכולות) ובוחרים מטרה לפי utility. משמשים גם כ-playtesters וגם כממלאי מקומות במשחק אמיתי |
| [eval.rs](../genesis/src/eval.rs) | Playtest אוטומטי ופונקציית fitness לפי הספרות (Browne & Maire 2010, Togelius 2008, Nelson 2011): ניתן לנצח, **פער מיומנות** (skilled ≫ novice ≫ idle), משך ≈ 60% מהזמן, מתח, צפיפות אירועים, דרמה, ו**fair start** (אסור להפסיד לפני שמבינים את המשחק) |
| [sim.rs](../genesis/src/sim.rs) | ה-VM שמריץ כל גנום: דטרמיניסטי, flow-field ל-AI, BFS לבוטים, banks (score/resources) לפי מצב, zone, כדור, d20 |

**אוצר המכניקות** (כל ז'אנר יכול להשתמש בכל אחת, והאבולוציה בוחרת):
| מכניקה | חוק בגנום | מה זה פותח |
|---|---|---|
| איסוף, נזק, ריפוי, spawn | `touch/kill → score/res/hurt/heal/spawn` | shooters, ARPG, roguelike |
| ייצור ושדרוג | `every (per owned structure) → res`, `touch → upgrade` | tycoon, RTS, מושבה |
| כדור ושערים | `ball_in → score` | ספורט |
| **Carry & Deliver** | `touch X → carry`, `deliver X to Y → …` | capture-the-flag, שוד (שלל ליציאה), משלוחים ב-tycoon, מפתחות לכספת |
| **Chain / Combo** | `chain X within t → score × chain` | פאזל צבעים, משחקי match |
| **Claim** | `touch/hold X → claim`, `every (per owned X) → score` | שטחים, domination, מתגים בפאזל |

כל מכניקה נבדקת לבד ב-Rust (`eval::mechanics`): בוט מיומן חייב לנצח דרכה ושחקן שלא עושה כלום חייב להפסיד. בנוסף נבדק שהאבולוציה באמת בוחרת בה: ב-24 חיפושים, 13 משחקים שנבחרו השתמשו במכניקה חדשה.

**שילובים שלא היו קיימים קודם.** כי המשחקים מורכבים אוטומטית, מופיעים צירופים שהקוד הידני לא ראה, למשל מצלמת overview מעל מפת מבוך. זה חשף באג תצוגה (ערפל המבוך החשיך את כל המפה), שתוקן ב-[rtView.ts](../src/three/rtView.ts).

**פסילה אוטומטית אמיתית.** ה-playtesters תפסו באגים של עיצוב שאף אחד לא כתב בטסט: roguelike שבו שחקן שעומד במקום מנצח (auto-fire + survive), מושבה שהבוט פושט עליה רגל תוך 4 שניות, תיקו בכדורגל שנספר כהפסד, ומשחק DESTROY שבו הבוס עוד לא נוצר ולכן הניצחון מיידי. כולם תוקנו, וגנומים כאלה מקבלים fitness נמוך.

**X עדיין קובע.** הקרנל מקרין את X ל-`y_k` כמו קודם. [channels.ts](../src/genesis/channels.ts) מתרגם אותם ל-8 ערוצים של ה-VM: hp, dmg, speed, rate, crit, armor, res, reach. כל ערוץ נמדד ביחס לשחקן חדש, ולכן שחקן חדש משחק **בדיוק** את האיזון שנבדק ב-playtest (×1.00), ו-X מזיז אותו מזה.

**חיבורים:**
- ה-Z-worker מריץ את החיפוש לכל סלוט, ב-170 עד 430 ms, מחוץ ל-hot path. התוצאה נכנסת ל-`spec.genome` ול-`spec.genesis` (lineage, fitness ומדדים), ומשם ל-ring.
- [genesis/sim.ts](../src/genesis/sim.ts) הוא adapter ל-`RtSim`: אותו view תלת-ממדי, אותו HUD, אותם חדרי WebSocket. השמות מגיעים מה-cast של הנושאים. בכל 13 הז'אנרים, כולל D&D.
- השרת מייצר בעצמו את המשחק לחדר אונליין (`hello {genesis:true}`) ומריץ את ה-VM כסמכות.
- `?legacy=1` מחזיר את הסימולציות שנכתבו ביד (`rt/sims/*`, `genres/dnd.ts`) לצורך השוואה.

### 4.6 Architecture Lab ([lab.html](../lab.html))
עמוד שמריץ את המודולים האמיתיים ומראה אותם עובדים: `npm run dev` ואז `/lab.html`, או ⚙ בפיד ואז "Open the Architecture Lab".
- **X:** סליידרים שמפעילים את `bus.writeX` (קרנל Rust SIMD), עם x̂ ומפת חום של D(x).
- **Y:** `compileBlocks` → `kernel.project` (מדידה ב-µs), y_k מול נקודת השחקן החדש, וה-seat multipliers.
- **Z:** כל 5,304 המועמדים, top-10, וה-spec שנבחר.
- **Genesis:** גרף fitness לפי דורות עם קווי lineage, נבחר/נפסל, הגנום כטקסט, וכפתורי Mutate ו-Playtest (skilled/novice/idle).
- **VM:** תצוגה חיה של הגנום, עם אפשרות לשחק בעצמך (WASD/גרירה), µs לכל tick ואירועים לשנייה.
- **BUS:** WasmBus ו-Z-worker אמיתיים שממלאים 4 סלוטים (כל אחד עם גנום שהתפתח). Swipe הוא pointer swap אטומי.

### 4.7 לולאת הלמידה: Genesis לומד מה שחקנים באמת משחקים
הבוטים יודעים לבדוק אם משחק **עובד**. רק שחקנים יכולים להגיד אם הוא **כיף**. לכן כל session הוא feedback:

```
סוף משחק / swipe ─► sessionReward()  (swipe תוך 10s ≈ −1 … סיום וניצחון = +1)
   ─► Rust NLMS (genesis/src/pref.rs) על 68 features של מכניקות
        ├─ מודל אישי (localStorage)      ├─ מודל גלובלי (שרת, POST /api/prefs)
   ─► blend לפי כמות ראיות (הגלובלי מוגבל ל-20) ─► Z-worker ─► החיפוש מדרג מועמדים *תקינים* לפי engagement חזוי
```
- **המודל:** `pred = tanh(b + Σ w_f)`. הבחירה ב-tanh ולא ב-clamp היא כדי שמשחקים עם הרבה מכניקות אהובות לא יתנקזו לתיקו של +1. ה-bias סופג את "אוהב משחקים באופן כללי", והמשקלות נושאים רק את מה ש**מבדיל**.
- **בטיחות:** ההעדפות מוסיפות עד ±0.25 לציון הבחירה ואף פעם לא בוחרות משחק פסול (`valid` +0.25 נשאר). מכניקה שעוד לא נראתה נשארת 0, ולכן ה-prior ממשיך לחקור.
- **נמדד:** אצל שחקן שאוהב קומבו, משחקי הקומבו שנבחרו עלו מ-2/10 ל-7/10. שחקן שמדלג על קומבו מפסיק לקבל אותם תוך כ-20 sessions (`tests/prefs.test.ts`).
- **ב-Lab:** פאנל TASTE עם 👍/👎, ה-likes/dislikes החזקים, ו-"your taste (pred.)" לכל מועמד.

### 4.8 Sessions מאומתים: ה-ledger כבר לא סומך על ה-perf של הלקוח
ה-VM דטרמיניסטי: אותם bytes של WASM, צעד קבוע, ו-PRNG בתוך ה-state. לכן session מתואר במלואו על ידי: ה-spec, הקלט המכומת בכל tick, וה-`xSeq` (מאיזה מצב ledger נלקחו הסטאטס). הלקוח שולח `proof` עם ה-append (מחוץ ל-hash, ולא נשמר ב-localStorage). השרת ([replay.ts](../src/genesis/replay.ts)) בודק שלושה דברים:
1. **המשחק אמיתי:** הוא מחולל מחדש את הגנום מ-(genre, seed, difficulty, מודל הטעם), ולכן גנום "קל" שנבנה ביד נדחה. גם ה-XP חסום לפי הקושי.
2. **הסטאטס אמיתיים:** הוא מקרין X → Y מה-ledger **שלו** ב-`xSeq` עם קרנל ה-Rust.
3. **התוצאה אמיתית:** הוא מריץ replay של לוג הקלט (RLE, בערך 17 KB ל-90 שניות) ב-VM ומחשב מחדש won/perf עם **אותה** נוסחה (`liveOutcome`).

נבדק end-to-end מול השרת דרך HTTP: טענת "ניצחתי, perf 1.0" נדחתה עם הסיבה המדויקת, ו-session כן אומת ב-29 ms. ‏`LEDGER_REQUIRE_PROOF=1` הופך את זה לחובה.

**באג שהתגלה בדרך (קדם לעבודה הזו):** `makeEvent` חישב XP מה-perf הלא-מעוגל, אבל `validateEvent` חישב מהמעוגל. כתוצאה, **31% מה-sessions הכנים** נדחו ב-409, והלקוח עבר בשקט למצב local. תוקן ב-[ledger-rules.mjs](../shared/ledger-rules.mjs), ויש טסט רגרסיה שנכשל על הקוד הישן.

### 4.9 פאזל אמיתי: דחיפת ארגזים על גריד ([grid.rs](../genesis/src/grid.rs))
- **מצב grid ב-VM:** צעד אחד לתא כל 0.15 שניות, לפי הציר הדומיננטי של הג'ויסטיק. ארגזים נדחפים, ואם מאחוריהם קיר או ארגז אחר הם לא זזים. יש ↩️ undo (‏`ab::UNDO`) וניצחון `win::SOLVE`, כל המטרות מכוסות.
- **יצירת שלבים ב-reverse play** (Murase 1996; Taylor & Parberry 2011): מתחילים עם כל ארגז על המטרה שלו, ואז "מושכים" אותם. כל משיכה היא ההיפוך המדויק של דחיפה, ולכן **כל שלב פתיר בהגדרה**.
- **Solver:** ‏BFS על **דחיפות** ולא על צעדים. ה-state הוא הארגזים הממוינים יחד עם האזור שהשחקן יכול להגיע אליו (מנורמל לתא הקטן ביותר), עם pruning של dead squares. ה-solver מודד קושי (מינימום דחיפות), והוא גם התוכנית של הבוט המיומן. הבוט המתחיל הולך בקו הנכון עד הטעות הראשונה, ואחר כך משוטט.
- **הערכת זמן אנושי:** בוט עם solver פותר תוך שניות. לכן ה-fitness משתמש ב-`6 + 0.5·צעדים + 2.2·דחיפות` שניות, ושלב עם פחות מ-3 דחיפות נחשב טריוויאלי.
- **השלב הוא חלק מהגנום:** הוא נגזר מה-id, ולכן ה-playtests, המשחק עצמו וה-replay בשרת רואים את אותו שלב. טסט roundtrip על 520 גנומים מוודא ש-encode → decode זהה (הוא תפס clamp של רוחב ≥10 שהיה משנה את השלב ב-WASM).
- **נמדד:** בוט מיומן פותר 6/6, מתחיל 1/6, idle 0/6. קושי: 2.9 דחיפות בממוצע ב"קל" ו-7.6 ב"קשה". חיפוש של פאזל לוקח 55–100 ms (היה 0.5–2.2 שניות לפני האופטימיזציות: buffer נפרד ל-reachability, עצירה כשמגיעים לקושי מינימלי, עד 3 ארגזים).

### 4.10 Sessions אונליין וחיזוק מודל הטעם
- **אונליין:** השרת מריץ את החדר בעצמו, ולכן הוא שומר "קבלה" לכל שחקן: בסוף החדר, או כשהשחקן עוזב (skip). Commit מהלקוח מגיע עם `{online:true}` ועם ה-spec של החדר. הטענה מתקבלת רק אם היא לא עולה על מה שהשרת ראה, כולל won, perf ו-XP (`checkOnlineClaim`).
- **המודל הגלובלי** כבר לא מקבל POST פתוח. הוא לומד **רק** ממה שהשרת אימת: replay של session offline, חדר שהשרת הריץ, ו-skip מהיר (`/api/prefs/skip`) שהגנום שלו נגזר מחדש בשרת. בנוסף, לכל שחקן יש תקרה של 300 עדכונים ביום.
- **בוטים מגינים על נקודות:** רק חבר הקבוצה הקרוב ביותר מגן על נקודה מאוימת, והשאר ממשיכים לכבוש. בזמן העבודה על זה התגלה באג ב-VM: מגע עם בניין שחוסם תא (נקודה, בסיס) לא נרשם מכיוון אלכסוני. ‏`skilled` מול `novice` במרוץ שטחים: היה 3/8, עכשיו 6/8.

### 4.11 מבחן עומס בדפדפן ומה שהוא מצא
הרצנו `soak`: הפיד האמיתי ב-Firefox headless במסך טלפון, עם 40 swipes ברצף (שילוב של skips מהירים ומשחק קצר). הוא מצא שלוש בעיות אמיתיות:

| מה נמצא | הסיבה | התיקון | אחרי |
|---|---|---|---|
| **דליפת זיכרון:** ‏WASM ‏1,216 → 1,984 KiB ב-40 swipes | משחק שעוזבים באמצע נשאר חי במנוע ה-Rust. נוסף על זה, השרת דלף בכל אימות ובכל חדר ריק | `RtSim.dispose()` נקרא בסגירת session, בחדר שהתרוקן וב-replay | ‎+64 KiB חד-פעמי. ב-200 sessions נטושים הזיכרון שטוח (`tests/soak.test.ts`) |
| **פיד מוטה:** ‏tycoon, simulation ו-roguelike היו חצי מהמשחקים | ה-novelty לא ראה skips מהירים (רק commits). ז'אנר עם הרבה זוגות נושאים טובים לקח יותר מסה ב-softmax | **דגימה דו-שלבית:** קודם ז'אנר, לפי המועמד הטוב ביותר שלו (τ=12, ‏×0.12 לכל חזרה ב-5 המשחקים האחרונים), ואז נושאים ועידן בתוכו (τ=6). ה-worker זוכר מה **הוצג** | 13/13 ז'אנרים, אף אחד לא מעל 6 מתוך 41. בסימולציה של 130 משחקים כל ז'אנר מופיע לפחות 4 פעמים, והיו רק 1 חזרות רצופות |
| **משחק ראשון איטי:** ‏1.25–1.36 שניות על מחשב, כלומר 4–5 שניות בטלפון | חיפוש מלא לסלוט הראשון | `FAST_BUDGET` (‏5/1/3) כשאין משחק מוכן. התקציב נשמר ב-spec והשרת מקבל רק תקציבים מרשימה. **משחקים שנטענו מראש ולא שוחקו נשמרים ביציאה** ומוגשים מיד בכניסה הבאה | כניסה ראשונה: 520–810 ms. כניסה חוזרת: 320–360 ms בלי generation בכלל (נמדד מתחילת הניווט) |

### 4.12 עולמות ויזואליים: כל משחק נראה אחרת
עד עכשיו כל משחק נראה כמו מבוך עם שלדים. עכשיו כל משחק מקבל **עולם** לפי הנושאים שלו (Z), הז'אנר והעידן. יש 9 עולמות, שנבנו מ-10 חבילות KayKit בהיתר **CC0**. כולן מאותו סטודיו ובאותו סגנון כמו הדמויות, ולכן הכול נשאר עקבי.

| עולם | חבילה | נושאים טיפוסיים |
|---|---|---|
| מבוך (המקורי) | Dungeon Remastered | wizard, medieval, D&D |
| עיר | City Builder Bits | car, bank_heist, cyberpunk |
| בסיס חלל | Space Base Bits | space, robots |
| מטבח | Restaurant Bits | cooking |
| בית קברות | Halloween Bits | zombies |
| כפר / טבע | Medieval Hexagon (nature) | farm, dinosaurs, ocean |
| כפר ימי-ביניימי | Medieval Hexagon (buildings) | medieval, pirates, ninja |
| בית חמים | Furniture Bits | dog |
| מגרש אימונים | Prototype Bits | soccer, shooters |

- **Pipeline:** ‏`npm run build:themes` ([build-themes.mjs](../scripts/build-themes.mjs)) הופך 154 חלקים ל-GLB דחוסים (meshopt ו-WebP), סך הכול 2.4 MB, כלומר 180–480 KB לעולם. העולם **נטען רק כשמשחק בו מופיע**.
- **נרמול אוטומטי:** כל חבילה בקנה מידה אחר, ולכן כל חלק מנורמל לפי ה-bounding box שלו. תפקיד (קיר, קישוט, פריט) תמיד ממלא את אותו חלק של תא. הקירות עשויים מחלקים מ-instancing, כלומר draw אחד לכל סוג חלק.
- **מה עולם משנה:** רצפה, קירות (בניינים, דלפקים, מצבות, עצים), תפאורה **רק מחוץ** לזירה (כדי שלא תבלבל את המשחק), שמיים, ערפל ותאורה, מודלים לפריטים לפי ה-look (ארגז הופך למגש אוכל במטבח או ללבנת זהב במגרש), וגוון למפלצות (ירוק-זומבי, פלדה-רובוט). במצלמת third/first person הקירות מוגבלים בגובה, כדי שלא יסתירו את השחקן.
- **בחירה:** משקלות לפי נושא, ז'אנר ועידן, בריבוע. העולם המתאים מנצח ברוב המקרים, אחרים מופיעים לגיוון, וכל 9 העולמות מופיעים בפיד (`tests/themes.test.ts`). הבחירה דטרמיניסטית לכל משחק.
- **ספרייטים ל-2D:** ‏`npm run bake:sprites` ([bake-sprites.mjs](../scripts/bake-sprites.mjs) עם [spriteBaker.ts](../src/tools/spriteBaker.ts)) מרנדר את **אותם** מודלים, כולל 8 הדמויות בתנוחת idle, למבט עליון שקוף בגודל 96px. התוצאה היא 10 atlases, ‏167 ספרייטים, 182 KB, בהיתר CC0 כי הם נגזרים מ-CC0. התצוגה הדו-ממדית (כשאין WebGL) מציירת בהם קירות, דמויות ופריטים.
- **קרדיטים:** ‏`public/assets/themes/CREDITS.txt` ו-`public/assets/sprites/CREDITS.txt`. ‏Kay Lousberg, ‏www.kaylousberg.com.

### 4.13 הדרכה שנוצרת מהגנום
כל משחק חדש, ולכן גם ההדרכה שלו נוצרת אוטומטית ([howto.ts](../src/genesis/howto.ts)), רק מהגנום ומה-state:
- **כרטיס "How to play"** בתחילת כל משחק: המטרה, עד 3 הכללים שהכי משנים את מה שצריך לעשות (מדורגים לפי משקל: "🎒 Carry…", "⚠️ Avoid…", "🚩 Claim…"), והשליטה ביכולות שיש **במשחק הזה**. המשחק עומד עד הקשה, או עד 3.5 שניות. **חדר אונליין עם שחקן אחד ממתין** להודעת `ready` (לכל היותר 6 שניות). חדר שכבר משחקים בו לא ממתין, והכרטיס בו מתקצר.
- **חץ הכוונה:** סמן קופץ מעל המטרה, או חץ בקצה המסך. היעד נגזר מהחוקים: המקום שאליו מובילים את מה שסוחבים, מה שאפשר לסחוב, הכדור, נקודות לכבוש, הבוס או הבסיס להשמדה, מה שאוספים. במשחקי "survive", "build" ופאזלים אין חץ.
- טסטים: `tests/howto.test.ts`, לכל 13 הז'אנרים.

---

## 5. Gemma 4 E4B כקומפיילר prefetch אסינכרוני

1. ה-worker כותב קודם spec **דטרמיניסטי** לסלוט (פחות מ-2 ms), ולכן הפיד אף פעם לא מחכה למודל.
2. אחר כך הוא שולח את ה-spec ל-Gemma. התור הוא FIFO, בקשה אחת בכל פעם, ותמיד קודם הסלוט הקרוב ביותר.
3. **Constrained decoding:** ב-Ollama נשלח `format: <JSON Schema>`, וב-llama.cpp נשלח `response_format: json_schema`. שני ה-runtimes ממירים את הסכמה ל-GBNF וממסכים טוקנים, ולכן המודל לא מסוגל לפלוט מפתח פרמטר לא קיים (`enum`), סטאט לא קיים או JSON שבור.
4. **Defense in depth:** `applyEnrichment` בודקת שוב הכול: חוסמת deltas, דוחה glyph שאינו אימוג'י, מנקה תווי בקרה, ומשאירה את כל מספרי האיזון ואת סוגי ה-events כמו שהיו.
5. **שדרוג במקום:** `commitImage(image, seq)` מצליח רק אם הסלוט עדיין במצב `READY`.
6. אם המודל לא זמין, יש probe כל 30 שניות. בינתיים המערכת ממשיכה במצב דטרמיניסטי, בלי אף שגיאה למשתמש.

---

## 6. Multiverse State Ledger

- **Append-only עם hash chain:** לכל event יש `prevHash` ו-`hash = SHA-256(canonical(event))`.
- **כתיבה מנורמלת:**
  ```
  XP = specXp · (0.25 + 0.75·perf) · (won ? 1.4 : 1)
  Δs_i = min(6, XP·0.08 · trains_i / (1 + s_i/150))
  ```
  וקטור ה-`trains` של הז'אנר קובע לאן הולך ה-XP, ו-`1/(1+s/150)` נותן תשואה פוחתת.
- הקובץ [shared/ledger-rules.mjs](../shared/ledger-rules.mjs) מורץ **אותו קובץ בדיוק** בלקוח ובשרת. השרת מחשב מחדש את ה-XP, את ה-deltas ואת ה-hash, ודוחה כל אי-התאמה (409).
- **Offline-first:** יש מראה ב-localStorage. ב-boot השרת הוא הסמכות, וה-tail המקומי נשלח אליו אם הוא חסר בשרת.
- גלילה הלאה אחרי פחות מ-10 שניות של משחק לא נותנת XP, כדי שאי אפשר יהיה לצבור XP מגלילה רצופה.

---

## 7. ציר Y — 13 ז'אנרים, טלפון קודם

ה-runtimes נבנים פעם אחת ב-boot ([registry.ts](../src/genres/registry.ts)), וגלילה רק קוראת `enter()`. **12 ז'אנרים חיים משתמשים בתבנית אחת** ([genres/live.ts](../src/genres/live.ts)): דמויות KayKit בתלת-ממד, הליכה אנלוגית חופשית, וחדרים מקוונים שבוטים ממלאים בהם מקומות. ל-D&D יש runtime משלו, מבוסס תורות לפי SRD 5.1 (§7.2–7.3).

| ז'אנר | מצלמה | שליטה בטלפון | מולטיפלייר (שרת סמכותי) |
|---|---|---|---|
| FPS | גוף ראשון | ג'ויסטיק משמאל, look-pad מימין, ירי אוטומטי בקונוס הכוונת, 🔄 טעינה | ‏3v3 team deathmatch |
| TPS | מעל הכתף | כמו FPS, הגוף פונה לכיוון המבט (strafe) | ‏3v3 |
| ARPG | דיורמה | ג'ויסטיק, תקיפה אוטומטית, ⚡ Whirlwind | co-op במבוך, עד 4 |
| RPG | מבט-על | ‏ATB: כשהמד מלא בוחרים אחת מ-4 פעולות | co-op, עד 4 |
| RTS | מבט-על על כל המפה | 3 כפתורי אימון יחידות | ‏1v1 מפקדים |
| Roguelike | דיורמה | ג'ויסטיק, ירי אוטומטי, 💨 dash | co-op בגלים, עד 4 |
| Tycoon | דיורמה | הולכים לתחנות כדי לאסוף, ⬆ לשדרג או לפתוח | מירוץ הכנסות, 4 |
| Simulation | דיורמה | הולכים לבניין כדי לזרז אותו, −/+ עובדים | מושבה co-op |
| Puzzle | במה + לוח | החלקה על אריח | מירוץ match-3, 4 שחקנים על אותו seed |
| Sandbox | דיורמה | נוגעים בארגזים כדי לאסוף, 🧱 להניח, 🔄 בלוק | בנייה co-op לפי שרטוט |
| Battlegrounds | דיורמה | ג'ויסטיק, ירי אוטומטי, ארגזים | royale של 10 |
| Sport | דיורמה | ג'ויסטיק ו-⚽ בעיטה | ‏3v3 כדורגל |
| D&D | דיורמה | הליכה חופשית בחקירה, צעדים על הגריד ו-d20 בקרב | co-op, עד 4 |

**הליכה ("כיוון מצוין"):** הג'ויסטיק צף, כלומר האגודל נוחת בכל מקום שאין בו כפתור. הקלט אנלוגי: עקומת תגובה עם deadzone רדיאלי, והבסיס עוקב אחרי האגודל כשהוא יוצא מהרדיוס. התנועה יחסית למצלמה. הגוף פונה בדיוק לכיוון התנועה (`yaw = atan2(vx, vy)`), עם סיבוב בקשת הקצרה. גם multi-touch נתמך, כך שאפשר לנווט ולהקיש על כפתור באותו זמן. הדמות שלכם **צפויה מקומית** עם אותו קוד `steer`/`move` של הסימולציה, ומיושרת בעדינות למצב הסמכותי, כך שהתגובה מיידית גם אונליין. ההתנגשות היא עיגול מול גריד עם החלקה לאורך קירות.

**ניווט בפיד בטלפון:** ▲ ב-rail, החלקה למעלה על ה-rail, **החלקה למעלה בשתי אצבעות בכל מקום**, או flick למעלה כשהמשחק נגמר (או בז'אנר בלי גרירה). ה-rail והכרטיס יושבים ברצועה התחתונה (y > 700 לוגי), שאין בה gameplay. הפאנלים הם drawers שנשלפים מהצד. יש safe-areas, `viewport-fit=cover`, PWA manifest (fullscreen, portrait) ו-haptics (`navigator.vibrate`).

**הרצה מהטלפון:** `npm run mobile` מגיש HTTPS ב-LAN (תעודה self-signed). זה חשוב: רק ב-secure context הטלפון מקבל `crossOriginIsolated`, ובלעדיו אין SharedArrayBuffer. Gemma ממשיך לרוץ על המחשב, והטלפון מגיע אליו דרך ה-proxy של אותו שרת.

## 7.1 איכות המשחקים — מה נלקח מ-`awesome-gamedev-agent-skills`

הסקילים נקראו מהריפו (בתיקייה `~/gamedev-skills-src`, מחוץ לפרויקט) והוחלו על כל 13 הז'אנרים:

| סקיל | מה מומש | איפה |
|---|---|---|
| **game-feel** | `feedback(tier, x, y)` אחד לכל אירוע: shake מבוסס trauma² עם סינוסים, שדועך בזמן אמיתי. hit-stop שרק העצירה החדשה מבטלת, ולא בזמן עצירה פעילה (‎≤0.15s). חלקיקים מ-pool קבוע, squash & stretch עם זוהר לבן על פגיעה, number pops עם easeOutBack ו-drift. ה-juice לעולם לא משנה את הסימולציה | [src/fx/fx.ts](../src/fx/fx.ts) |
| **audio-design** | WebAudio פרוצדורלי בלי קבצים. buses (‏Master+limiter ← Music ← Duck, ‏SFX). סליידרים בריבוע. ducking דרך bus נפרד. וריאציה של ±1 חצי טון ו-±2dB, polyphony cap ו-rate limit. מוזיקה אדפטיבית על השעון של ה-AudioContext, ושכבת intensity שעולה עם האקשן ועם הלחץ של הזמן | [src/fx/sfx.ts](../src/fx/sfx.ts) |
| **fps-shooter** | fire clock (אותו קצב ב-30/60/144 FPS, בלי "לחסוך" יריות). recoil כ-offset שמתאושש, לא נכתב לכוונת. telegraph לאויבים לפני מכה | [rt/sims/action.ts](../src/rt/sims/action.ts) (‏shooterSim) |
| **rpg / roguelike** | **Enemy intent**: כל אויב מציג מראש בדיוק את מה שהוא יעשה (‏⚔ 12). הבוס מתריע על מכה כבדה (‏⚠) כל תור שלישי, ולכן ל-Defend יש משמעות. variance של ±10%, crit של ×1.75 | [rt/sims/board.ts](../src/rt/sims/board.ts) |
| **puzzle** | לוח כ-data טהור ו-`resolveStep` שרץ עד יציבות. specials נקבעים *לפני* הניקוי (4 → ‏↔/↕, ‏5 → ‏💣). אנימציית נפילה מ-events. קלט נעול בזמן cascade. hint אוטומטי אחרי 8 שניות idle. reshuffle כשאין מהלכים | [match3.ts](../src/genres/match3.ts), [rt/sims/board.ts](../src/rt/sims/board.ts) |
| **input-systems** | `ActionBuffer` של 150ms בזמן משחק (dash, skill). ג'ויסטיק צף אנלוגי עם deadzone רדיאלי ו-multi-touch | [live.ts](../src/genres/live.ts) |
| **game-ai** | separation בין גופים, ‏BFS על הגריד הגס, בוטים שמשוטטים בתוך ה-zone | [rt/core.ts](../src/rt/core.ts), [rt/sims/action.ts](../src/rt/sims/action.ts) |
| **survival-crafting** | התראה (צליל, רטט וטקסט) כשצורך יורד מתחת ל-25% | [rt/sims/world.ts](../src/rt/sims/world.ts) |
| **game-ui-ux** | טקסט HUD של ‎14–20px עם קו מתאר לניגודיות. מסך הגדרות: עוצמות, shake %, reduce flashing (‏≤3 הבזקים לשנייה לפי WCAG 2.3.1), רטט | [renderer.ts](../src/render/renderer.ts), [hud.ts](../src/render/hud.ts) |

הבדיקות שהסקילים דורשים רצות ב-[tests/feel.test.ts](../tests/feel.test.ts):
- ה-trauma מגיע ל-0 בתוך ‎1/decay.
- hit-stops חופפים מחזירים את מהירות הזמן ל-1.
- squash חוזר למנוחה.
- הבזקים מוגבלים ל-3 בשנייה.
- קצב הירי שווה ב-30/60/144 FPS.
- ה-buffer יורה פעם אחת ופג אחרי החלון.
- ‏2,000 לוחות בלי match מוכן ועם מהלך.
- cascades מסתיימים.
- 4 ברצף יוצר special בתא שהוחלף.
- פצצה מפוצצת 3×3.

## 7.2 D&D: חוקי 5e אמיתיים בתלת-ממד

התקציר המלא נמצא ב-[docs/research/dnd-brief.md](research/dnd-brief.md). העיקר:

- **מקורות:** ‏SRD 5.1, ‏CC-BY-4.0 (החוקים ו-10 stat blocks של מפלצות). REA על BrowserQuest (‏MPL-2.0) עבור מוסכמות MMO. **לא** WoW: אין הרשאה לנתח אותו, וגם לא משחזרים משחק ספציפי.
- **מטריצת ה-D&D (מ-X ל-Y):** הקרנל מקרין את 9 הסטאטס ל-6 ה-ability scores (‏8–20), ל-level (‏1–5) ול-consumables. ה-modifiers, ‏AC, ‏HP, ‏attack bonus, ‏DCs, ‏spell slots והמחלקה כולם נגזרים בנוסחאות SRD ב-[dnd5e.ts](../src/genres/dnd5e.ts).
- **מחלקות:** ‏Fighter (‏Second Wind, ‏Action Surge, ‏Extra Attack ברמה 5, ‏Dueling), ‏Rogue (‏Sneak Attack, ‏Hide/Cunning Action), ‏Wizard (‏Fire Bolt, ‏Magic Missile, ‏Burning Hands, ‏Fireball), ‏Cleric (‏Sacred Flame, ‏Guiding Bolt, ‏Cure Wounds, ‏Turn Undead).
- **חוקים:** ‏initiative, ‏attack מול AC, ‏crit שמכפיל קוביות, ‏advantage/disadvantage, ‏saving throws, ‏surprise לפי stealth מול passive Perception, ‏death saves (מכה על גיבור מחוסר הכרה = 2 כישלונות), ‏heroic inspiration.
- **תלת-ממד:** ‏raycaster ‏DDA עם טקסטורה פרוצדורלית, ערפל, להבה מהבהבת, נדנוד ראש, ‏billboards עם z-buffer, ‏nameplates ומינימפה. המבוך seeded ומחובר ([dungeon.ts](../src/genres/dungeon.ts)).
- **התאמות סולו (ADAPTATION, מתועדות בקוד):** ‏HP ×2, ‏short rest בין חדרים, תוכניות היתקלות לפי רמה. כוילו בסימולציית Monte-Carlo, ו-[tests/dnd-balance.test.ts](../tests/dnd-balance.test.ts) נכשל אם האיזון נשבר. בלי ההתאמות, גיבור בודד ניצח ב-0% מהמבוכים.

### Attribution
This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC,
available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the
Creative Commons Attribution 4.0 International License, https://creativecommons.org/licenses/by/4.0/legalcode.

## 7.3 מולטיפלייר ותלת-ממד (כל 13 הז'אנרים)

```
טלפון A ─┐                    ┌─ server/game-server.ts (Node, port 8787)
טלפון B ─┼── WebSocket /ws ──►│   hello{genre} → matchmaking לפי ז'אנר
טלפון C ─┘   input/cmd ▲      │   D&D: Room{CoopState} · tick 10Hz · broadcast אחרי כל intent
             state+events ▼   │   12 ז'אנרים חיים: LiveRoom{RtState} · tick 20Hz · snapshot 10Hz
                              │   Rust WASM kernel: Ledger stats → params מקומיים (לא סומכים על הלקוח)
                              └─ bots ממלאים מקומות פנויים / ממשיכים שחקן שעזב
```
- **ליבה בזמן אמת משותפת:** ‏[src/rt/core.ts](../src/rt/core.ts) טהורה, דטרמיניסטית וניתנת לסריאליזציה (ה-RNG בתוך ה-state). היא מספקת תנועה רציפה, התנגשות עם wall sliding, ‏BFS ל-bots, ‏LOS, קליעים ונזק. ה-sims של כל ז'אנר נמצאים ב-[src/rt/sims/](../src/rt/sims/). אותו קוד רץ בשרת (סמכותי) ובלקוח במצב offline ([net/liveSession.ts](../src/net/liveSession.ts), ‏fixed step של 1/30).
- **קלט מהרשת = לא אמין:** ‏`applyInput` מגביל ומנרמל וקטורים, דוחה NaN ולא מאפשר לשלוט בבוט. פקודות עם ארגומנט לא תקין נזרקות, ויש rate-limit של 45 הודעות לשנייה. הלקוח שולח קלט לכל היותר 20 פעמים בשנייה, plus keep-alive.
- **תלת-ממד:** ‏[three/rtView.ts](../src/three/rtView.ts). מפות dungeon/arena מאריחי KayKit, ומפות field עם דשא, משוכות, עצים וסלעים low-poly (בכדורגל מצטרפים קווים ושערים, ובארגז החול שרטוט שקוף). דמויות KayKit עם `SkeletonUtils`, ‏mixer לכל דמות, קליפ תנועה וקצב לפי המהירות האמיתית, טבעת צבע לפי קבוצה וצל blob. יש 5 מצלמות: topdown, ‏overview, ‏third, ‏first ו-board. renderer אחד (הקשר WebGL אחד) משמש את כל הפיד.
- **D&D:** הסימולציה [src/sim/dndcoop.ts](../src/sim/dndcoop.ts) והתצוגה [three/coopView.ts](../src/three/coopView.ts). בחקירה ההליכה חופשית ואנלוגית: הגיבור זז ברצף, והסימולציה עוקבת תא אחרי תא. בקרב חוזרים לגריד הטקטי של 5e.

## 8. סטאק

| שכבה | בחירה | למה |
|---|---|---|
| Kernel | **Rust** `no_std` → `wasm32-unknown-unknown` + `simd128` | SIMD מפורש, 2 KB, בלי runtime |
| Genesis | **Rust** → `wasm32-unknown-unknown`, C ABI, בלי imports | יצירת משחקים, playtests ו-VM. אותו binary בכל מקום |
| Build | Vite + TypeScript, `@vitejs/plugin-basic-ssl` | HMR, workers, COOP/COEP, HTTPS ל-LAN |
| ECS | SoA משלי בתוך זיכרון ה-bus | חייב לשבת בתוך ה-bus |
| Render | Canvas2D + אימוג'י | "ספריית נכסים" מיידית: ה-LLM מלביש כל מכניקה |
| LLM | Ollama או llama.cpp (מקומי) | JSON schema → GBNF |
| Ledger | Node `http` + JSONL | אפס תלויות, אותם כללים כמו בלקוח |
| טסטים | Vitest (78) + Playwright e2e במסך טלפון (כולל שני שחקנים במקביל) | Rust מול JS reference, איזון, ring, Z, smoke לכל 13 הז'אנרים, ledger |

## 9. מפת דרכים

| שלב | תוכן |
|---|---|
| **M0 (נעשה)** | bus, קרנל Rust, ECS, **13 ז'אנרים**, UI לטלפון, Z דטרמיניסטי, Gemma, ledger, טסטים |
| M1 | Balancing אמיתי עם שחקנים (הטסט האוטומטי משתמש בשחקן אקראי בלבד), כלי tuning ויזואלי ל-`W^(Y,k)` |
| **M2 (נעשה למשחקי Genesis)** | Anti-cheat: replay של sessions offline, וקבלות לחדרי אונליין (§4.8, §4.10) |
| M3 | Renderer ב-WebGL/WebGPU שקורא את ה-SoA כ-instance buffers. Sprite atlas גנרטיבי |
| M4 | Gemma ב-WebGPU בתוך הטלפון עצמו. **נעשה:** למידת מכניקות לפי engagement (§4.7). חסר: גם הסינרגיה של Z לפי retention |
| M5 | Multiplayer אמיתי ל-Battlegrounds |

## 10. מגבלות ידועות (בכנות)

- **Gemma לא נבדק מול מודל אמיתי**, כי Ollama לא מותקן כאן. הנתיב נבדק end-to-end מול Ollama מדומה שבונה תשובה מהסכמה, בכל סוגי הז'אנרים. בדקו את ה-tag ב-`ollama list` ועדכנו את `VITE_LLM_MODEL`.
- **לא נבדק על מכשיר פיזי.** הבדיקות רצו ב-Firefox headless במסך 390×844 עם עכבר. גלילה בשתי אצבעות ו-haptics אמיתיים צריכים בדיקה בטלפון.
- האיזון נבדק רק מול שחקן אקראי (smoke test), לא מול שחקנים אנושיים.
- sessions offline ואונליין של Genesis מאומתים (§4.8, §4.10). חדרי D&D וה-sims הישנים (`?legacy=1`) לא מאומתים.
- מודל הטעם הגלובלי לומד רק מ-sessions מאומתים, עם תקרה יומית לשחקן. מי שמשחק הרבה עדיין יכול להשפיע עליו, אבל רק דרך משחק אמיתי.
- הלוח הלוגי הוא 9:16 קבוע. בטלפונים ארוכים (19.5:9) נשארים פסים למעלה ולמטה, והם צבועים בצבעי המשחק.
