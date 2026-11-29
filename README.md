# Multiverse Feed — "TikTok של משחקים" (לטלפון)

פיד גלילה של מיקרו-משחקים לטלפון. וקטור סטאטס אחד של השחקן (**X**) עובר בין **13 ז'אנרים** (**Y**): FPS, TPS, ARPG, RPG, RTS, Roguelike, Tycoon, Simulation, Puzzle, Sandbox, Battlegrounds, Sport ו-D&D. את המשחקים עצמם מייצר מנוע נושאים×זמן (**Z**). הנרמול רץ בקרנל **Rust → WASM SIMD** על זיכרון משותף, ו-Gemma 4 E4B המקומי משמש כקומפיילר prefetch אסינכרוני.

ארכיטקטורה, מתמטיקה, סכמות ומפת דרכים: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

## המשחקים נוצרים אוטומטית (Genesis, Rust → WASM)

אף משחק בפיד לא נכתב ביד. ה-Z בוחר ז'אנר ונושאים, ו**Genesis** ([genesis/](genesis/), Rust → WASM) מגריל גנומים של משחקים מתוך ה-prior של הז'אנר. בוטים משחקים בכל אחד (מיומן, מתחיל ושחקן שלא עושה כלום), ואבולוציה בוחרת את המשחק הטוב ביותר. אותו VM מריץ אותו בטלפון ובשרת. פירוט ב-[docs/ARCHITECTURE.md §4.5](docs/ARCHITECTURE.md).

**לומד מהשחקנים:** כל swipe או סיום מלמד מודל Rust אילו מכניקות אתה (וכולם) באמת משחק, וה-Genesis מעדיף אותן ([§4.7](docs/ARCHITECTURE.md)). **פאזלים אמיתיים:** שלבי דחיפת-ארגזים נוצרים ב-reverse play (פתירים בהגדרה), ו-solver ב-Rust מודד את הקושי שלהם ([§4.9](docs/ARCHITECTURE.md)). **Sessions מאומתים:** השרת מריץ replay של כל משחק offline ב-VM ולא סומך על התוצאה שהלקוח מדווח ([§4.8](docs/ARCHITECTURE.md)).

**עולמות ויזואליים:** כל משחק נבנה בעולם שמתאים לנושאים שלו: עיר, בסיס חלל, מטבח, בית קברות, כפר, טבע, בית, מגרש אימונים או מבוך. הם בנויים מ-10 חבילות KayKit בהיתר CC0, עם ספרייטים אפויים לתצוגה הדו-ממדית ([§4.12](docs/ARCHITECTURE.md)). ‏`npm run build:themes` ו-`npm run bake:sprites` בונים אותם מחדש.

**Architecture Lab:** `npm run dev` ואז http://localhost:5173/lab.html, כדי לראות את X → קרנל → Y, את ה-Z, את האבולוציה, את ה-VM ואת ה-ring עובדים בזמן אמת. משחקי ה-legacy שנכתבו ביד: `?legacy=1`.

## דרישות

- Node 22 ומעלה
- Rust עם target ל-WASM:
  ```bash
  curl https://sh.rustup.rs -sSf | sh -s -- -y --profile minimal --target wasm32-unknown-unknown
  ```

## הרצה על הטלפון

```bash
npm install
npm run server      # טרמינל 1: שרת המשחק (פורט 8787): Ledger, טבלאות שיאים, חדרי מולטיפלייר חיים
npm run mobile      # טרמינל 2: HTTPS ב-LAN
```
1. פתחו בטלפון את הכתובת ש-Vite מדפיס תחת `Network`, למשל `https://192.168.1.20:5173`. הטלפון והמחשב צריכים להיות על אותה רשת Wi-Fi.
2. אשרו את אזהרת התעודה. היא self-signed, וזה צפוי.
3. אפשר להוסיף למסך הבית: Share → Add to Home Screen. האפליקציה תיפתח במסך מלא.

> למה HTTPS? רק בחיבור מאובטח הטלפון מקבל `crossOriginIsolated`, ובלעדיו אין SharedArrayBuffer. ב-`http://` רגיל המערכת עדיין עובדת, אבל במצב "local bus" במקום zero-copy.

פיתוח במחשב: `npm run dev` ואז `http://localhost:5173`. הממשק מוצג בפורמט של טלפון.

דמו לכל ז'אנר: `?force=dog,bank_heist,fps`. במקום `fps` אפשר כל אחד מ-`tps arpg rpg rts roguelike tycoon simulation puzzle sandbox battlegrounds sport dnd`.

```bash
npm test            # 156 טסטים, כולל Genesis: כל 13 הז'אנרים מתפתחים למשחק תקין ש-VM משחק עד הסוף
(cd genesis && cargo test --release)   # טסטי Rust של המנוע: evolution לכל ז'אנר, דטרמיניזם, גנום roundtrip
```

### REA: מה ה-build באמת מכיל

```bash
npm run rea:audit   # REA על הקרנל (shared/local) ועל dist: תקינות, ABI, ‏≥150 פקודות SIMD, בלי סודות. דוח ב-reports/rea/latest.md
```
REA משמש גם למחקר מכניקות במשחקים שמותר לך לנתח, והופך אותן למימוש מקורי. ההוראות והגבולות נמצאים ב-[.claude/skills/rea-game-research/SKILL.md](.claude/skills/rea-game-research/SKILL.md).

### Gemma 4 E4B מקומי (רץ על המחשב)

```bash
ollama pull gemma4:e4b      # בדקו את ה-tag המדויק ב-ollama list
```
`.env.local`:
```
VITE_LLM_BACKEND=ollama        # ollama | llamacpp | off
VITE_LLM_MODEL=gemma4:e4b
```
הטלפון מגיע ל-Gemma דרך ה-proxy של שרת הפיתוח. בלי מודל, המערכת עובדת דטרמיניסטית. כשהמודל זמין, משחקים שבתור משודרגים במקום ומסומנים ב-✨.

## שליטה בטלפון

| פעולה | איך |
|---|---|
| **המשחק הבא** | ▲ בפינה הימנית התחתונה, החלקה למעלה בשתי אצבעות בכל מקום, או flick למעלה בסוף משחק |
| סטאטס של השחקן (X, ‏D(x), כיסוי ז'אנרים) | 📊 |
| פאנל המנוע (bus, ring, Z, ‏y_k) | ⚙ |
| הגדרות: סאונד, מוזיקה, shake, הבהובים, רטט | 📊 ← Settings |

שליטה בכל ז'אנר: ראו את הטבלה ב-[docs/ARCHITECTURE.md §7](docs/ARCHITECTURE.md). במחשב: `↓` / `N` / גלגלת = המשחק הבא, `WASD` ו-`Space` במשחקי פעולה, והספרות `1`–`4` לכפתורים ב-RPG, D&D ו-RTS.

## מבנה

```
kernel/                    קרנל הנרמול ב-Rust (no_std, WASM SIMD)
scripts/build-wasm.mjs     cargo build → גרסאות shared/local → src/generated
src/bus/                   מפת הזיכרון, WasmBus (ring + atomics), wrapper לקרנל + JS reference
src/core/stats.ts          ציר X
src/genres/                ציר Y: params (82 פרמטרים), live.ts (תבנית ל-12 הז'אנרים החיים), dnd.ts, registry
src/rt/                    ליבה בזמן אמת + sims לכל ז'אנר (רצים בשרת ובלקוח)
src/three/                 תלת-ממד: rtView (12 ז'אנרים), coopView (D&D), assets
src/net/                   liveSession / coopSession (אונליין ← → אופליין עם בוטים)
server/game-server.ts      Ledger + שיאים + חדרים חיים לכל 13 הז'אנרים
src/fx/                    game feel (shake, hit-stop, חלקיקים) + סאונד ומוזיקה פרוצדורליים
src/ecs/world.ts           ECS בפורמט SoA בתוך זיכרון ה-bus
src/z/                     ציר Z: נושאים, סינרגיה, generator, compiler, schema, LLM
src/workers/z-worker.ts    קומפיילר ה-prefetch
src/feed/feed.ts           הפיד, ה-hot swap ומחוות המגע
src/ledger/ + shared/      ה-Ledger (כללים משותפים לשרת ולקוח)
server/ledger-server.mjs   שרת ה-Ledger
public/                    PWA manifest ואייקון
tests/                     kernel, ring, Z, genres (smoke), ledger
```

## Attribution

3D characters and dungeon pieces: KayKit Adventurers / Skeletons / Dungeon Remastered by Kay Lousberg (www.kaylousberg.com), CC0 1.0.
World themes and the baked 2D sprites: KayKit City Builder Bits / Space Base Bits / Restaurant Bits / Halloween Bits / Furniture Bits / Prototype Bits / Medieval Hexagon Pack by Kay Lousberg (www.kaylousberg.com), CC0 1.0 — https://github.com/KayKit-Game-Assets


This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC,
available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the
Creative Commons Attribution 4.0 International License, https://creativecommons.org/licenses/by/4.0/legalcode.

## מולטיפלייר בתלת-ממד (כל 13 הז'אנרים)

- **חדרים חיים לכל ז'אנר:** גוללים למשחק, ושרת המשחק (`npm run server`) מצרף אתכם לחדר פתוח מאותו ז'אנר: ‏3v3 ב-FPS/TPS/כדורגל, royale של 10, co-op של 4 ב-ARPG/Roguelike/RPG/Sandbox/Simulation, מירוץ של 4 ב-Tycoon/Puzzle, ו-1v1 ב-RTS. מקום פנוי ממולא בבוט, ואם שחקן עוזב, בוט ממשיך אותו. השרת הוא הסמכות: הוא מחשב את הפרמטרים שלכם מה-Ledger עם קרנל ה-Rust ומאמת כל קלט.
- **בלי שרת:** אותה סימולציה רצה בטלפון, נגד בוטים (התג למעלה מראה `🌐 LIVE` או `🤖 offline`).
- **אסינכרוני:** טבלת שיאים לכל משחק בפיד (`/api/scores/<specId>`).
- **הליכה:** ג'ויסטיק אנלוגי צף. האגודל נוחת בכל מקום שאין בו כפתור, והדמות פונה בדיוק לכיוון ההליכה. ב-FPS/TPS הצד הימני של המסך הוא look-pad. אפשר להחזיק את הג'ויסטיק וללחוץ על כפתור באותו זמן. ב-D&D ההליכה חופשית בזמן חקירה, ובקרב עוברים לגריד של 5e.
- **נכסים:** דמויות ומבוך מ-KayKit (‏Kay Lousberg, ‏CC0). המקור נמצא ב-`~/gamedev-assets-src`, ו-`npm run build:assets` מייצר את `public/assets/dnd` (כ-2.2MB, עם שלד אנימציות משותף).
