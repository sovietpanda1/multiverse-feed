//! ============================================================================
//!  Multiverse GENESIS — automatic game generation, Rust → WASM.
//!
//!    gen.rs    genre priors → genome samples, mutation, repair
//!    eval.rs   bot playtests → fitness → (μ+λ) evolution
//!    sim.rs    the VM that runs any genome (live play + playtests)
//!    bots.rs   genre-agnostic agents (playtesters + seat fillers)
//!
//!  C ABI over this module's own linear memory. JS reads/writes the IO buffers
//!  through the pointers below (no wasm-bindgen, no imports).
//! ============================================================================
#![allow(static_mut_refs)]

pub mod bots;
pub mod eval;
pub mod gen;
pub mod grid;
pub mod pref;
pub mod genome;
pub mod rng;
pub mod sim;

use genome::*;
use sim::{bot, ev, Game, Input, Mul};

pub const ABI_VERSION: u32 = 1;
pub const ENT_STRIDE: usize = 16;
pub const PLAYER_STRIDE: usize = 14;
pub const REPORT_HDR: usize = 8;
pub const CAND_STRIDE: usize = 15;
pub const MAX_CANDS: usize = 64;
pub const HUD_LEN: usize = 32;

static mut GENOME_IO: [f32; GENOME_FLOATS] = [0.0; GENOME_FLOATS];
static mut PARAMS_IO: [f32; 8 * 4] = [0.0; 32];
static mut ENTS_IO: [f32; sim::MAX_ENTS * ENT_STRIDE] = [0.0; sim::MAX_ENTS * ENT_STRIDE];
static mut PLAYERS_IO: [f32; sim::MAX_PLAYERS * PLAYER_STRIDE] = [0.0; sim::MAX_PLAYERS * PLAYER_STRIDE];
static mut HUD_IO: [f32; HUD_LEN] = [0.0; HUD_LEN];
static mut EVENTS_IO: [f32; 600 * 5] = [0.0; 3000];
static mut MAP_IO: [u8; 32 * 32] = [0; 1024];
static mut REPORT_IO: [f32; REPORT_HDR + MAX_CANDS * CAND_STRIDE + MAX_CANDS * GENOME_FLOATS] =
    [0.0; REPORT_HDR + MAX_CANDS * CAND_STRIDE + MAX_CANDS * GENOME_FLOATS];
static mut GAMES: Vec<Option<Game>> = Vec::new();
/// preference model (weights then counts) — set by JS before generate(), updated by pref_update()
static mut PREF_IO: [f32; pref::PREF_FLOATS] = [0.0; pref::PREF_FLOATS];
static mut FEAT_IO: [f32; pref::NF] = [0.0; pref::NF];

#[no_mangle]
pub unsafe extern "C" fn io_prefs() -> *mut f32 {
    PREF_IO.as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_features() -> *const f32 {
    FEAT_IO.as_ptr()
}
#[no_mangle]
pub extern "C" fn pref_len() -> u32 {
    pref::NF as u32
}
/// features of GENOME_IO → FEAT_IO; returns the model's prediction for it
#[no_mangle]
pub unsafe extern "C" fn pref_predict() -> f32 {
    let Some(g) = Genome::read(&GENOME_IO) else { return 0.0 };
    FEAT_IO = pref::features(&g);
    pref::predict(&PREF_IO, &FEAT_IO)
}
/// learn from one session of GENOME_IO (reward ∈ [−1, 1]); returns the prediction before learning
#[no_mangle]
pub unsafe extern "C" fn pref_update(reward: f32) -> f32 {
    let Some(g) = Genome::read(&GENOME_IO) else { return 0.0 };
    FEAT_IO = pref::features(&g);
    pref::update(&mut PREF_IO, &FEAT_IO, reward)
}

#[no_mangle]
pub extern "C" fn genesis_version() -> u32 {
    ABI_VERSION
}
#[no_mangle]
pub extern "C" fn genome_floats() -> u32 {
    GENOME_FLOATS as u32
}
#[no_mangle]
pub unsafe extern "C" fn io_genome() -> *mut f32 {
    GENOME_IO.as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_params() -> *mut f32 {
    PARAMS_IO.as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_ents() -> *const f32 {
    ENTS_IO.as_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_players() -> *const f32 {
    PLAYERS_IO.as_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_hud() -> *const f32 {
    HUD_IO.as_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_events() -> *const f32 {
    EVENTS_IO.as_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_map() -> *const u8 {
    MAP_IO.as_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn io_report() -> *const f32 {
    REPORT_IO.as_ptr()
}

/// Generate a game: sample `pop` genomes from the genre prior, evolve for `gens`
/// generations of `kids` mutants, return the best in GENOME_IO and the full
/// search trace (every candidate + its playtest metrics + its genome) in REPORT_IO.
/// Returns the number of candidates evaluated.
#[no_mangle]
pub unsafe extern "C" fn generate(genre: u32, seed: u32, difficulty: f32, pop: u32, gens: u32, kids: u32) -> u32 {
    let s = eval::search_with((genre % gen::GENRES as u32) as u8, seed, difficulty.clamp(0.0, 1.0), pop.clamp(1, 16) as usize, gens.min(6) as usize, kids.clamp(1, 12) as usize, Some(&PREF_IO));
    let best = &s.all[s.best];
    best.g.write(&mut GENOME_IO);
    let n = s.all.len().min(MAX_CANDS);
    let r = &mut REPORT_IO;
    r[0] = n as f32;
    r[1] = s.best.min(MAX_CANDS - 1) as f32;
    r[2] = (s.ticks / 1000) as f32;
    r[3] = gens as f32;
    for (i, c) in s.all.iter().take(n).enumerate() {
        let o = REPORT_HDR + i * CAND_STRIDE;
        let e = &c.e;
        r[o..o + CAND_STRIDE].copy_from_slice(&[
            (c.g.id & 0xffff) as f32,
            (c.g.id >> 16) as f32,
            (c.g.parent & 0xffff) as f32,
            (c.g.parent >> 16) as f32,
            c.gen as f32,
            e.fitness,
            e.win_skilled,
            e.win_novice,
            e.win_idle,
            e.duration,
            e.tension,
            e.density,
            e.gap,
            if e.valid { 1.0 } else { 0.0 },
            c.pref,
        ]);
        let go = REPORT_HDR + MAX_CANDS * CAND_STRIDE + i * GENOME_FLOATS;
        c.g.write(&mut r[go..go + GENOME_FLOATS]);
    }
    n as u32
}

/// Start a game from GENOME_IO. `humans` seats read their X-projected multipliers from
/// PARAMS_IO (8 floats each: hp dmg speed rate crit armor res reach). Returns a handle (≥1) or 0.
#[no_mangle]
pub unsafe extern "C" fn game_new(seed: u32, humans: u32) -> u32 {
    let Some(g) = Genome::read(&GENOME_IO) else { return 0 };
    let n = (humans as usize).min(4);
    let muls: Vec<Mul> = (0..n)
        .map(|i| {
            let p = &PARAMS_IO[i * 8..i * 8 + 8];
            let f = |v: f32, d: f32, lo: f32, hi: f32| if v.is_finite() && v > 0.0 { v.clamp(lo, hi) } else { d };
            Mul {
                hp: f(p[0], 1.0, 0.3, 4.0),
                dmg: f(p[1], 1.0, 0.3, 4.0),
                speed: f(p[2], 1.0, 0.5, 1.8),
                rate: f(p[3], 1.0, 0.3, 4.0),
                crit: if p[4].is_finite() { p[4].clamp(0.0, 0.6) } else { 0.05 },
                armor: if p[5].is_finite() { p[5].clamp(0.0, 0.7) } else { 0.0 },
                res: f(p[6], 1.0, 0.3, 4.0),
                reach: f(p[7], 1.0, 0.5, 2.0),
            }
        })
        .collect();
    let bots: Vec<u8> = vec![bot::SKILLED; g.seats as usize];
    let game = Game::new(&g, seed, &muls, &bots);
    if let Some(i) = GAMES.iter().position(|x| x.is_none()) {
        GAMES[i] = Some(game);
        (i + 1) as u32
    } else {
        GAMES.push(Some(game));
        GAMES.len() as u32
    }
}

unsafe fn game(h: u32) -> Option<&'static mut Game> {
    GAMES.get_mut((h as usize).wrapping_sub(1)).and_then(|g| g.as_mut())
}

#[no_mangle]
pub unsafe extern "C" fn game_free(h: u32) {
    if let Some(slot) = GAMES.get_mut((h as usize).wrapping_sub(1)) {
        *slot = None;
    }
}

/// a human seat joins (replaces a bot) — returns the player index or -1
#[no_mangle]
pub unsafe extern "C" fn game_join(h: u32) -> i32 {
    let Some(g) = game(h) else { return -1 };
    match g.players.iter().position(|p| p.bot != bot::HUMAN) {
        Some(i) => {
            g.players[i].bot = bot::HUMAN;
            g.players[i].input = Input::default();
            // the joiner's X-projected multipliers come in PARAMS_IO[0..8]
            let p = &PARAMS_IO[0..8];
            if p[0].is_finite() && p[0] > 0.0 {
                let m = Mul {
                    hp: p[0].clamp(0.3, 4.0),
                    dmg: p[1].clamp(0.3, 4.0),
                    speed: p[2].clamp(0.5, 1.8),
                    rate: p[3].clamp(0.3, 4.0),
                    crit: p[4].clamp(0.0, 0.6),
                    armor: p[5].clamp(0.0, 0.7),
                    res: p[6].clamp(0.3, 4.0),
                    reach: p[7].clamp(0.5, 2.0),
                };
                g.players[i].mul = m;
                let (hp, sp) = (g.g.hp * m.hp, g.g.speed * m.speed);
                if let Some(e) = g.idx(g.players[i].ent) {
                    let ratio = g.ents[e].hp / g.ents[e].maxhp.max(1.0);
                    g.ents[e].maxhp = hp;
                    g.ents[e].hp = hp * ratio;
                    g.ents[e].speed = sp;
                }
            }
            i as i32
        }
        None => -1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn game_leave(h: u32, p: u32) {
    if let Some(g) = game(h) {
        if let Some(pl) = g.players.get_mut(p as usize) {
            pl.bot = bot::SKILLED;
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn game_input(h: u32, p: u32, mx: f32, my: f32, a1: u32, a2: u32, aim: f32, has_aim: u32) {
    let Some(g) = game(h) else { return };
    let Some(pl) = g.players.get_mut(p as usize) else { return };
    if pl.bot != bot::HUMAN {
        return;
    }
    let c = |v: f32| if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 };
    pl.input = Input { mx: c(mx), my: c(my), a1: a1 != 0, a2: a2 != 0, aim: if aim.is_finite() { aim } else { 0.0 }, has_aim: has_aim != 0 && aim.is_finite() };
}

/// advance; returns 0 running, 1 over
#[no_mangle]
pub unsafe extern "C" fn game_tick(h: u32, dt: f32) -> u32 {
    let Some(g) = game(h) else { return 1 };
    g.events.clear();
    g.tick(dt.clamp(0.001, 0.1));
    g.over as u32
}

/// export entities → ENTS_IO, players → PLAYERS_IO, hud → HUD_IO, events → EVENTS_IO.
/// Returns entity count; hud[0..] = see layout below.
#[no_mangle]
pub unsafe extern "C" fn game_export(h: u32, viewer: u32) -> u32 {
    let Some(g) = game(h) else { return 0 };
    let mut n = 0;
    for e in g.ents.iter() {
        if e.gone || n >= sim::MAX_ENTS {
            continue;
        }
        let o = n * ENT_STRIDE;
        ENTS_IO[o..o + ENT_STRIDE].copy_from_slice(&[
            e.id as f32,
            e.kind as f32,
            e.look as f32,
            e.team as f32,
            e.owner as f32,
            e.x,
            e.y,
            e.yaw,
            e.r,
            e.hp,
            e.maxhp,
            e.scale,
            e.level,
            e.arch as f32,
            if e.alive { 1.0 } else { 0.0 },
            e.vx.hypot(e.vy),
        ]);
        n += 1;
    }
    for (i, p) in g.players.iter().enumerate().take(sim::MAX_PLAYERS) {
        let o = i * PLAYER_STRIDE;
        let b = &g.banks[p.bank];
        PLAYERS_IO[o..o + PLAYER_STRIDE].copy_from_slice(&[
            p.ent as f32,
            p.team as f32,
            p.bank as f32,
            p.bot as f32,
            p.score,
            if p.out { 1.0 } else { 0.0 },
            p.dead_t,
            b.score,
            b.res[0],
            p.kills,
            p.ab_t[0].max(0.0),
            p.ab_t[1].max(0.0),
            p.carry.ne(&0).then(|| g.idx(p.carry).map(|c| g.ents[c].arch as f32).unwrap_or(-1.0)).unwrap_or(-1.0),
            p.chain,
        ]);
    }
    let vb = g.players.get(viewer as usize).map(|p| p.bank).unwrap_or(0);
    let bk = &g.banks[vb];
    let wa = g.g.win_a as usize;
    HUD_IO[..24].copy_from_slice(&[
        g.t,
        g.g.time,
        if g.over { 1.0 } else { 0.0 },
        g.winner as f32,
        g.progress(vb),
        bk.score,
        bk.res[0],
        bk.res[1],
        bk.res[2],
        bk.kills[wa.min(MAX_ARCH - 1)],
        bk.built,
        g.zone_r,
        g.players.len() as f32,
        g.banks.len() as f32,
        vb as f32,
        g.w as f32,
        g.h as f32,
        g.arch_wave.iter().cloned().fold(0.0, f32::max),
        g.players.get(viewer as usize).map(|p| p.ab_t[2].max(0.0)).unwrap_or(0.0),
        g.events.len() as f32,
        g.m.hits as f32,
        g.m.kills as f32,
        g.m.picks as f32,
        g.m.rules as f32,
    ]);
    HUD_IO[29] = g.level.as_ref().map(|l| l.pushes as f32).unwrap_or(0.0);
    HUD_IO[30] = g.level.as_ref().map(|l| l.moves as f32).unwrap_or(0.0);
    let ne = g.events.len().min(600);
    for (i, e) in g.events.iter().take(ne).enumerate() {
        EVENTS_IO[i * 5..i * 5 + 5].copy_from_slice(e);
    }
    let _ = ev::ANIM;
    n as u32
}

/// copy the (possibly changed) collision map → MAP_IO (0 open, 1 wall, 2 built)
#[no_mangle]
pub unsafe extern "C" fn game_map(h: u32) -> u32 {
    let Some(g) = game(h) else { return 0 };
    let n = g.map.len().min(MAP_IO.len());
    MAP_IO[..n].copy_from_slice(&g.map[..n]);
    n as u32
}

/// Playtest one genome from GENOME_IO with `agent` (1 skilled, 2 novice, 3 idle) → writes
/// [won, t, progress, min_hp, density] into HUD_IO[24..29]; used by the lab UI.
#[no_mangle]
pub unsafe extern "C" fn playtest(seed: u32, agent: u32) -> u32 {
    let Some(g) = Genome::read(&GENOME_IO) else { return 0 };
    let (r, ticks) = eval::run(&g, seed, (agent as u8).clamp(1, 3));
    HUD_IO[24..29].copy_from_slice(&[r.won as u8 as f32, r.t, r.progress, r.min_hp, r.density]);
    ticks
}

/// mutate GENOME_IO in place (lab: "mutate" button). Returns 1.
#[no_mangle]
pub unsafe extern "C" fn mutate_genome(seed: u32) -> u32 {
    let Some(g) = Genome::read(&GENOME_IO) else { return 0 };
    let m = gen::mutate(&g, seed);
    m.write(&mut GENOME_IO);
    1
}
