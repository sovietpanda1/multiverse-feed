//! ============================================================================
//!  Automatic playtesting + evolutionary search.
//!
//!  Each candidate genome is played headless by three kinds of agents:
//!     skilled ×2 seeds · novice ×1 · idle ×1
//!  and scored on design heuristics from the automated-game-design literature
//!  (Browne & Maire 2010 "Evolutionary game design"; Togelius & Schmidhuber 2008;
//!  Nelson 2011 "Game metrics without players"):
//!     winnable      — a skilled player can win
//!     skill gap     — skill matters: skilled ≫ novice ≫ idle
//!     duration      — a session ends near 60% of its time limit (not instantly, not by timeout)
//!     tension       — the skilled player is pushed (hp dips / it's a close race)
//!     density       — things happen (hits, pickups, builds, rule firings per second)
//!     drama         — lead changes in competitive modes
//!  Selection: (μ+λ) — keep the best, mutate them, repeat.
//! ============================================================================
use crate::gen::{mutate, sample};
use crate::genome::*;
use crate::rng::hash32;
use crate::sim::{bot, Game};

pub const EVAL_DT: f32 = 1.0 / 15.0;

#[derive(Clone, Copy, Debug, Default)]
pub struct RunOut {
    pub won: bool,
    pub t: f32,
    pub progress: f32,
    pub min_hp: f32,
    pub density: f32,
    pub leads: u32,
    pub finished: bool,
    /// grid puzzles: optimal pushes / steps of the level (0 otherwise)
    pub pushes: u32,
    pub moves: u32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Eval {
    pub fitness: f32,
    pub win_skilled: f32,
    pub win_novice: f32,
    pub win_idle: f32,
    pub duration: f32,
    pub tension: f32,
    pub density: f32,
    pub gap: f32,
    pub progress: f32,
    pub ticks: u32,
    pub valid: bool,
}

pub fn run(g: &Genome, seed: u32, agent: u8) -> (RunOut, u32) {
    let coop = g.mode == mode::COOP;
    let n = g.seats as usize;
    // coop: the whole party is the tested agent; competitive: p0 is tested, rivals are skilled
    let bots: Vec<u8> = (0..n).map(|i| if i == 0 || coop { agent } else { bot::SKILLED }).collect();
    let mut game = Game::new(g, seed, &[], &bots);
    game.record = false;
    let max = g.time + 1.0;
    let mut ticks = 0u32;
    while !game.over && game.t < max {
        game.tick(EVAL_DT);
        ticks += 1;
    }
    let b0 = game.players[0].bank;
    let m = game.m;
    let events = (m.hits + m.kills * 2 + m.picks * 2 + m.builds * 3 + m.rules) as f32;
    (
        RunOut {
            won: game.over && game.winner == b0 as i8,
            t: game.t,
            progress: game.progress(b0),
            min_hp: m.min_hp0,
            density: events / game.t.max(1.0),
            leads: m.lead_changes,
            finished: game.over && game.winner >= 0,
            pushes: game.level.as_ref().map(|l| l.pushes).unwrap_or(0),
            moves: game.level.as_ref().map(|l| l.moves).unwrap_or(0),
        },
        ticks,
    )
}

fn band(x: f32, lo: f32, hi: f32, soft: f32) -> f32 {
    if x < lo {
        (1.0 - (lo - x) / soft).max(0.0)
    } else if x > hi {
        (1.0 - (x - hi) / soft).max(0.0)
    } else {
        1.0
    }
}

pub fn evaluate(g: &Genome) -> Eval {
    let s = hash32(g.id ^ 0x2545_f491);
    let (a, t1) = run(g, s, bot::SKILLED);
    let (b, t2) = run(g, s.wrapping_add(1), bot::SKILLED);
    let (nv, t3) = run(g, s.wrapping_add(2), bot::NOVICE);
    let (idle, t4) = run(g, s.wrapping_add(3), bot::IDLE);
    let coop = g.mode == mode::COOP;
    let win_s = (a.won as u8 + b.won as u8) as f32 / 2.0;
    let win_n = nv.won as u8 as f32;
    let win_i = idle.won as u8 as f32;
    let prog_s = (a.progress + b.progress) / 2.0;
    let skilled_t = if a.won && b.won {
        (a.t + b.t) / 2.0
    } else if a.won {
        a.t
    } else if b.won {
        b.t
    } else {
        g.time
    };
    // a solver-driven bot finishes a puzzle in seconds; a person needs time to think:
    // estimate human solve time from the level's optimal solution instead
    let human_t = 6.0 + 0.5 * a.moves as f32 + 2.2 * a.pushes as f32;
    let skilled_t = if g.grid == 1 { human_t.min(g.time) } else { skilled_t };
    let dur = if g.grid == 1 { human_t / g.time } else { skilled_t / g.time };
    let dur_fit = (-((dur - 0.62) / 0.25).powi(2)).exp();
    let hp_t = 1.0 - (a.min_hp + b.min_hp) / 2.0;
    let tension = hp_t.max(if a.won || b.won { dur * 0.8 } else { 0.0 });
    let tension_fit = 1.0 - ((tension - 0.55).abs() / 0.55).min(1.0);
    let dens = (a.density + b.density) / 2.0;
    let dens_fit = if g.grid == 1 { 1.0 } else { band(dens, 0.8, 9.0, 4.0) };
    let gap;
    let fitness;
    if coop {
        // skill must matter, and doing nothing must lose
        gap = (win_s + prog_s * 0.25) - (win_n * 0.5 + nv.progress * 0.25) - win_i;
        let winnable = if win_s > 0.0 { win_s } else { prog_s * 0.3 };
        let trivial = if (skilled_t < 12.0 && win_s > 0.0) || (g.grid == 1 && a.pushes < 3) { 0.4 } else { 1.0 };
        fitness = trivial
            * (0.32 * winnable + 0.22 * gap.clamp(0.0, 1.0) + 0.18 * dur_fit + 0.14 * tension_fit + 0.10 * dens_fit + 0.04 * (1.0 - win_i))
            * if win_i > 0.0 { 0.35 } else { 1.0 };
    } else {
        // competitive: the game must produce a winner, and skill should beat novice play
        let finished = (a.finished as u8 + b.finished as u8) as f32 / 2.0;
        gap = (prog_s - nv.progress).clamp(-1.0, 1.0) * 0.5 + (win_s - win_n) * 0.5 - win_i * 0.5;
        let drama = ((a.leads + b.leads) as f32 / 2.0 / 3.0).min(1.0);
        fitness = 0.26 * finished + 0.22 * (gap.clamp(0.0, 1.0) + 0.15).min(1.0) + 0.18 * dur_fit + 0.12 * tension_fit + 0.10 * dens_fit + 0.12 * drama
            - if win_i > 0.0 { 0.25 } else { 0.0 };
    }
    // fair start: a player must get time to understand the game before losing
    let grace = (0.2 * g.time).min(15.0);
    let fitness = if !idle.won && idle.t < grace { fitness * 0.6 } else { fitness };
    let valid = if coop { win_s > 0.0 && win_i == 0.0 } else { a.finished || b.finished };
    Eval {
        fitness: fitness.clamp(0.0, 1.0),
        win_skilled: win_s,
        win_novice: win_n,
        win_idle: win_i,
        duration: dur,
        tension,
        density: dens,
        gap,
        progress: prog_s,
        ticks: t1 + t2 + t3 + t4,
        valid,
    }
}

#[derive(Clone, Debug)]
pub struct Candidate {
    pub g: Genome,
    pub e: Eval,
    pub gen: u8,
    /// predicted player engagement (preference model), 0 when untrained
    pub pref: f32,
}

pub struct Search {
    pub all: Vec<Candidate>,
    pub best: usize,
    pub ticks: u64,
}

/// (μ+λ) evolutionary search over genomes of one genre.
pub fn search(genre: u8, seed: u32, difficulty: f32, pop: usize, gens: usize, kids: usize) -> Search {
    search_with(genre, seed, difficulty, pop, gens, kids, None)
}

/// The search, optionally steered by a player preference model (pref.rs):
/// bots decide what WORKS (fitness, validity), the model decides what this player ENJOYS.
pub fn search_with(genre: u8, seed: u32, difficulty: f32, pop: usize, gens: usize, kids: usize, prefs: Option<&[f32]>) -> Search {
    let prefs = prefs.filter(|p| crate::pref::trained(p));
    let pred = |g: &Genome| prefs.map(|p| crate::pref::predict(p, &crate::pref::features(g))).unwrap_or(0.0);
    let mut all: Vec<Candidate> = Vec::new();
    let mut ticks = 0u64;
    for i in 0..pop.max(1) {
        let g = sample(genre, hash32(seed.wrapping_add(i as u32 * 0x9e37)), difficulty);
        let e = evaluate(&g);
        ticks += e.ticks as u64;
        let pref = pred(&g);
        all.push(Candidate { g, e, gen: 0, pref });
    }
    let score = |c: &Candidate| c.e.fitness + if c.e.valid { 0.25 } else { 0.0 } + crate::pref::PREF_GAIN * c.pref;
    for gen in 1..=gens {
        let mut order: Vec<usize> = (0..all.len()).collect();
        order.sort_by(|&a, &b| score(&all[b]).partial_cmp(&score(&all[a])).unwrap());
        let parents: Vec<usize> = order.into_iter().take(3).collect();
        for k in 0..kids {
            let p = parents[k % parents.len()];
            let child = mutate(&all[p].g, hash32(seed ^ ((gen as u32) << 16) ^ (k as u32 * 0x85eb)));
            let e = evaluate(&child);
            ticks += e.ticks as u64;
            let pref = pred(&child);
            all.push(Candidate { g: child, e, gen: gen as u8, pref });
        }
    }
    let best = (0..all.len()).max_by(|&a, &b| score(&all[a]).partial_cmp(&score(&all[b])).unwrap()).unwrap_or(0);
    Search { all, best, ticks }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gen::GENRES;

    #[test]
    fn every_genre_evolves_a_playable_game() {
        for genre in 0..GENRES as u8 {
            let s = search(genre, 1234 + genre as u32, 0.4, 8, 2, 6);
            let b = &s.all[s.best];
            eprintln!(
                "genre {:2} fit {:.2} valid {} win s/n/i {:.1}/{:.1}/{:.1} dur {:.2} tension {:.2} dens {:.1} arch {} rules {} ticks {}",
                genre, b.e.fitness, b.e.valid, b.e.win_skilled, b.e.win_novice, b.e.win_idle, b.e.duration, b.e.tension, b.e.density, b.g.n_arch, b.g.n_rule, s.ticks
            );
            assert!(b.e.fitness > 0.2, "genre {genre}: best fitness {}", b.e.fitness);
        }
    }

    #[test]
    fn deterministic() {
        let a = search(5, 77, 0.5, 3, 1, 2);
        let b = search(5, 77, 0.5, 3, 1, 2);
        assert_eq!(a.all[a.best].g, b.all[b.best].g);
        assert_eq!(a.all[a.best].e.fitness, b.all[b.best].e.fitness);
    }

    #[test]
    fn genomes_differ_between_seeds() {
        let a = sample(0, 1, 0.4);
        let b = sample(0, 2, 0.4);
        assert_ne!(a, b);
    }
}

#[cfg(test)]
mod mechanics {
    //! Each new mechanic in isolation: a skilled bot must win through it, an idle one must not.
    use super::*;
    use crate::sim::{bot, Game};

    fn base(seats: u8, m: u8) -> Genome {
        Genome { genre: 8, layout: layout::ARENA, w: 16, h: 16, density: 0.03, mode: m, seats, time: 70.0, respawn: 2.0, id: 7, ..Genome::default() }
    }
    fn pickup(lk: u8, init: f32, every: f32, cap: f32, at: u8) -> Arch {
        Arch { role: role::PICKUP, behav: behav::STATIC, look: lk, place: at, hp: 1.0, radius: 0.32, init, every, per: 1.0, cap, ..Default::default() }
    }
    fn point(at: u8, init: f32) -> Arch {
        Arch { role: role::GOAL, behav: behav::STATIC, look: look::COLUMN, place: at, hp: 999.0, radius: 0.5, init, cap: init, ..Default::default() }
    }
    fn play(g: &Genome, agent: u8, seed: u32) -> Game {
        let mut game = Game::new(g, seed, &[], &vec![agent; g.seats as usize]);
        game.record = false;
        while !game.over && game.t < g.time + 1.0 {
            game.tick(EVAL_DT);
        }
        game
    }

    #[test]
    fn carry_and_deliver() {
        let mut g = base(1, mode::COOP);
        let item = g.push_arch(pickup(look::CHEST, 2.0, 4.0, 3.0, place::FAR)).unwrap();
        let home = g.push_arch(point(place::NEAR, 1.0)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: item, then: then::CARRY, b: 0, n: 0.0, t: 0.0 });
        g.push_rule(Rule { when: when::DELIVER, a: home, then: then::SCORE, b: 0, n: 1.0, t: item as f32 });
        g.win = win::SCORE;
        g.win_n = 4.0;
        crate::gen::repair(&mut g);
        assert_eq!(g.n_rule, 2, "repair must keep a consistent carry/deliver pair");
        let s = play(&g, bot::SKILLED, 1);
        assert!(s.over && s.winner == 0, "skilled must deliver 4 (score {}, t {})", s.banks[0].score, s.t);
        let i = play(&g, bot::IDLE, 1);
        assert!(!(i.over && i.winner == 0), "idle must not win a delivery game");
    }

    #[test]
    fn carry_without_delivery_is_repaired_away() {
        let mut g = base(1, mode::COOP);
        let item = g.push_arch(pickup(look::CHEST, 2.0, 0.0, 2.0, place::RANDOM)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: item, then: then::CARRY, b: 0, n: 0.0, t: 0.0 });
        crate::gen::repair(&mut g);
        assert!(!g.rules().iter().any(|r| r.then == then::CARRY));
    }

    #[test]
    fn chains_pay_more_than_single_pickups() {
        let mut g = base(1, mode::COOP);
        let gem = g.push_arch(pickup(look::GEM, 10.0, 1.5, 12.0, place::RANDOM)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: gem, then: then::SCORE, b: 0, n: 1.0, t: 0.0 });
        g.push_rule(Rule { when: when::CHAIN, a: gem, then: then::SCORE, b: 0, n: 1.0, t: 4.0 });
        g.win = win::SCORE;
        g.win_n = 999.0;
        g.time = 40.0;
        let s = play(&g, bot::SKILLED, 3);
        assert!(s.m.picks > 3);
        assert!(s.banks[0].score > s.m.picks as f32 * 1.5, "combo bonus missing: score {} for {} picks", s.banks[0].score, s.m.picks);
    }

    #[test]
    fn claimed_points_pay_their_owner_and_can_be_stolen() {
        let mut g = base(3, mode::FFA);
        let pt = g.push_arch(point(place::RANDOM, 4.0)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: pt, then: then::CLAIM, b: 0, n: 0.0, t: 0.0 });
        g.push_rule(Rule { when: when::EVERY, a: pt, then: then::SCORE, b: 0, n: 1.0, t: 2.0 });
        g.win = win::SCORE;
        g.win_n = 25.0;
        let s = play(&g, bot::SKILLED, 5);
        assert!(s.over && s.winner >= 0, "a territory race must produce a winner");
        assert!(s.m.lead_changes >= 1 || s.t > 20.0, "claims should contest the lead");
    }

    #[test]
    fn capture_the_flag_between_teams() {
        let mut g = base(4, mode::TEAMS);
        g.push_ab(Ability { kind: ab::SHOOT, trig: trig::A1, cd: 0.3, power: 12.0, range: 7.0, cost: 0.0 });
        let flag = g.push_arch(pickup(look::CHEST, 1.0, 3.0, 1.0, place::CENTER)).unwrap();
        let b0 = g.push_arch(point(place::NEAR, 1.0)).unwrap();
        let b1 = g.push_arch(point(place::FAR, 1.0)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: flag, then: then::CARRY, b: 0, n: 0.0, t: 0.0 });
        g.push_rule(Rule { when: when::DELIVER, a: b0, then: then::SCORE, b: 0, n: 1.0, t: flag as f32 });
        g.push_rule(Rule { when: when::DELIVER, a: b1, then: then::SCORE, b: 0, n: 1.0, t: flag as f32 });
        g.win = win::SCORE;
        g.win_n = 3.0;
        g.time = 120.0;
        let s = play(&g, bot::SKILLED, 9);
        let total: f32 = s.banks.iter().map(|b| b.score).sum();
        assert!(total >= 2.0, "flags must get captured (total {total})");
    }

    #[test]
    fn new_mechanics_appear_in_evolved_games() {
        // across seeds, the search must actually pick games built on the new vocabulary
        let mut seen = [0u32; 3]; // carry, chain, claim
        for genre in [0u8, 5, 6, 8] {
            for seed in 0..6u32 {
                let s = search(genre, 500 + seed * 31, 0.4, 6, 1, 4);
                let g = &s.all[s.best].g;
                seen[0] += g.rules().iter().any(|r| r.then == then::CARRY) as u32;
                seen[1] += g.rules().iter().any(|r| r.when == when::CHAIN) as u32;
                seen[2] += g.rules().iter().any(|r| r.then == then::CLAIM) as u32;
            }
        }
        eprintln!("chosen games using carry {} · chain {} · claim {} (of 24)", seen[0], seen[1], seen[2]);
        assert!(seen.iter().all(|&n| n > 0), "every new mechanic must survive selection somewhere: {seen:?}");
    }

    #[test]
    fn player_preferences_steer_which_game_is_chosen() {
        use crate::pref::{features, update, PREF_FLOATS};
        // a player who loves combos and skips anything with a hazard
        let mut p = vec![0f32; PREF_FLOATS];
        let mut liked = Genome::default();
        liked.push_rule(Rule { when: when::CHAIN, a: 0, then: then::SCORE, b: 0, n: 1.0, t: 2.0 });
        let mut hated = Genome::default();
        hated.push_arch(Arch { role: role::HAZARD, ..Default::default() });
        for _ in 0..20 {
            update(&mut p, &features(&liked), 1.0);
            update(&mut p, &features(&hated), -1.0);
        }
        let combo = |g: &Genome| g.rules().iter().any(|r| r.when == when::CHAIN);
        let (mut plain, mut steer) = (0, 0);
        for seed in 0..10u32 {
            let base = search(8, 900 + seed, 0.4, 8, 1, 4);
            let steered = search_with(8, 900 + seed, 0.4, 8, 1, 4, Some(&p));
            plain += combo(&base.all[base.best].g) as u32;
            steer += combo(&steered.all[steered.best].g) as u32;
            let has_valid_combo = steered.all.iter().any(|c| c.e.valid && combo(&c.g));
            assert!(steered.all[steered.best].e.valid || !base.all[base.best].e.valid, "preferences never override playability");
            let _ = has_valid_combo;
        }
        eprintln!("combo games chosen: unsteered {plain}/10 · steered for a combo-lover {steer}/10");
        assert!(steer > plain, "the preference model must shift the choice toward liked mechanics");

    }

    fn crate_puzzle() -> Genome {
        (0..200u32).map(|s| crate::gen::sample(8, 7000 + s, 0.5)).find(|g| g.grid == 1).expect("the puzzle prior produces crate puzzles")
    }

    #[test]
    fn crate_puzzles_need_skill() {
        let mut solved = [0u32; 3];
        for k in 0..6u32 {
            let mut g = crate_puzzle();
            g.id = g.id.wrapping_add(k * 101);
            for (i, agent) in [bot::SKILLED, bot::NOVICE, bot::IDLE].into_iter().enumerate() {
                let s = play(&g, agent, k);
                solved[i] += (s.over && s.winner == 0) as u32;
            }
        }
        eprintln!("solved: skilled {}/6 · novice {}/6 · idle {}/6", solved[0], solved[1], solved[2]);
        assert_eq!(solved[0], 6, "the solver-driven bot solves every generated level");
        assert_eq!(solved[2], 0);
        assert!(solved[1] < solved[0]);
    }

    #[test]
    fn undo_restores_the_last_move() {
        let g = crate_puzzle();
        let mut game = Game::new(&g, 1, &[crate::sim::Mul::default()], &[]);
        let start = (game.players[0].cell, game.crate_cells());
        let l = game.level.clone().unwrap();
        // take the first planned step (always legal)
        let (dx, dy) = crate::grid::DIRS[l.plan[0] as usize];
        game.players[0].input = crate::sim::Input { mx: dx as f32, my: dy as f32, ..Default::default() };
        game.tick(1.0 / 30.0);
        assert_ne!(game.players[0].cell, start.0, "a planned step must move the player");
        game.players[0].input = crate::sim::Input::default();
        for _ in 0..10 {
            game.tick(1.0 / 30.0);
        }
        game.players[0].input = crate::sim::Input { a2: true, ..Default::default() };
        game.tick(1.0 / 30.0);
        assert_eq!((game.players[0].cell, game.crate_cells()), start, "undo puts player and crates back");
    }

    #[test]
    fn bots_defend_claimed_points() {
        // a territory race where one side defends: the skilled side must out-own the novices
        let mut g = base(4, mode::TEAMS);
        let pt = g.push_arch(point(place::RANDOM, 3.0)).unwrap();
        g.push_rule(Rule { when: when::TOUCH, a: pt, then: then::CLAIM, b: 0, n: 0.0, t: 0.0 });
        g.push_rule(Rule { when: when::EVERY, a: pt, then: then::SCORE, b: 0, n: 1.0, t: 2.0 });
        g.win = win::SCORE;
        g.win_n = 30.0;
        let mut wins = 0;
        for seed in 0..8u32 {
            // team 0 (even seats) skilled, team 1 novice
            let mut game = Game::new(&g, seed, &[], &[bot::SKILLED, bot::NOVICE, bot::SKILLED, bot::NOVICE]);
            game.record = false;
            while !game.over && game.t < g.time + 1.0 {
                game.tick(EVAL_DT);
            }
            wins += (game.winner == 0) as u32;
        }
        eprintln!("skilled defenders won {wins}/8 territory races");
        assert!(wins >= 6);
    }
}
