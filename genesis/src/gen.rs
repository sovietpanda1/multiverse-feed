//! ============================================================================
//!  Genome sampling, mutation and repair.
//!
//!  A genre is NOT a template here — it is a PRIOR: a probability distribution
//!  over mechanics (camera, layout, abilities, archetype roles/behaviours, rules,
//!  win conditions, numeric ranges). Every call draws a different game; the
//!  evolutionary search (eval.rs) then mutates and selects by playtest fitness.
//!  With probability MULTIVERSE a sample also borrows a mechanic from another
//!  genre's prior (the "multiverse crossover").
//! ============================================================================
use crate::genome::*;
use crate::rng::{hash32, Rng};

pub const GENRES: usize = 13;
pub const G_FPS: u8 = 0;
pub const G_TPS: u8 = 1;
pub const G_ARPG: u8 = 2;
pub const G_RPG: u8 = 3;
pub const G_RTS: u8 = 4;
pub const G_ROGUE: u8 = 5;
pub const G_TYCOON: u8 = 6;
pub const G_SIM: u8 = 7;
pub const G_PUZZLE: u8 = 8;
pub const G_SANDBOX: u8 = 9;
pub const G_BR: u8 = 10;
pub const G_SPORT: u8 = 11;
pub const G_DND: u8 = 12;

pub const MULTIVERSE: f32 = 0.2;
/// rule target meaning "the whole world" (not an archetype)
pub const GLOBAL: u8 = 255;

fn ability(kind: u8, trig_: u8, cd: f32, power: f32, range: f32, cost: f32) -> Ability {
    Ability { kind, trig: trig_, cd, power, range, cost }
}

/// a hostile archetype; `tier` 0 = fodder, 1 = fast, 2 = brute
fn foe(r: &mut Rng, d: f32, tier: u8, behav_: u8) -> Arch {
    let f = 0.7 + 1.1 * d;
    let (hp, sp, dmg, rad, lk) = match tier {
        0 => (18.0, 1.9, 6.0, 0.32, look::SKEL_MINION),
        1 => (12.0, 2.7, 5.0, 0.3, look::SKEL_ROGUE),
        _ => (48.0, 1.35, 12.0, 0.4, look::SKEL_WARRIOR),
    };
    let lk = if behav_ == behav::SHOOTER { look::SKEL_MAGE } else { lk };
    Arch {
        role: role::FOE,
        behav: behav_,
        look: lk,
        place: place::EDGE,
        hp: (hp * f * r.range(0.85, 1.2)).round(),
        speed: sp * r.range(0.85, 1.15) * (0.9 + 0.25 * d),
        dmg: (dmg * f * r.range(0.85, 1.2)).round(),
        radius: rad,
        value: 1.0,
        init: 0.0,
        every: 0.0,
        per: 0.0,
        growth: 0.0,
        cap: 18.0,
        fire_cd: if behav_ == behav::SHOOTER { r.range(1.4, 2.4) } else { 0.0 },
    }
}

fn waves(mut a: Arch, r: &mut Rng, d: f32, init: f32) -> Arch {
    a.init = init;
    a.every = r.range(4.0, 7.0) * (1.15 - 0.4 * d);
    a.per = r.range(2.0, 3.5);
    a.growth = r.range(0.05, 0.2);
    a
}

fn boss(r: &mut Rng, d: f32, at: u8) -> Arch {
    let f = 0.7 + 1.1 * d;
    Arch {
        role: role::BOSS,
        behav: behav::CHASE,
        look: look::SKEL_WARRIOR,
        place: at,
        hp: (r.range(260.0, 420.0) * f).round(),
        speed: r.range(1.2, 1.7),
        dmg: (r.range(14.0, 20.0) * f).round(),
        radius: 0.6,
        value: 10.0,
        init: 1.0,
        every: 0.0,
        per: 0.0,
        growth: 0.0,
        cap: 1.0,
        fire_cd: if r.chance(0.6) { r.range(2.2, 3.5) } else { 0.0 },
    }
}

fn pickup(lk: u8, init: f32, every: f32, per: f32, cap: f32, behav_: u8) -> Arch {
    Arch {
        role: role::PICKUP,
        behav: behav_,
        look: lk,
        place: place::RANDOM,
        hp: 1.0,
        speed: if behav_ == behav::FLEE { 2.6 } else { 1.2 },
        dmg: 0.0,
        radius: 0.32,
        value: 1.0,
        init,
        every,
        per,
        growth: 0.0,
        cap,
        fire_cd: 0.0,
    }
}

fn structure(lk: u8, hp: f32, dmg: f32, fire_cd: f32, cap: f32) -> Arch {
    Arch {
        role: role::STRUCTURE,
        behav: behav::STATIC,
        look: lk,
        place: place::NEAR,
        hp,
        speed: 0.0,
        dmg,
        radius: 0.45,
        value: 1.0,
        init: 0.0,
        every: 0.0,
        per: 0.0,
        growth: 0.0,
        cap,
        fire_cd,
    }
}

fn resource_node(lk: u8, init: f32, every: f32, value: f32) -> Arch {
    Arch {
        role: role::RESOURCE,
        behav: behav::STATIC,
        look: lk,
        place: place::RANDOM,
        hp: 4.0,
        speed: 0.0,
        dmg: 0.0,
        radius: 0.4,
        value,
        init,
        every,
        per: 2.0,
        growth: 0.0,
        cap: init + 4.0,
        fire_cd: 0.0,
    }
}

fn point(place_: u8, init: f32) -> Arch {
    Arch { role: role::GOAL, behav: behav::STATIC, look: look::COLUMN, place: place_, hp: 999.0, radius: 0.5, init, cap: init.max(1.0), ..Default::default() }
}

/// capture the flag / heist / delivery: TOUCH item → CARRY, DELIVER item at `dest` → SCORE
fn delivery(g: &mut Genome, item: u8, dests: &[u8], n: f32) {
    g.push_rule(rule(when::TOUCH, item, then::CARRY, 0, 0.0, 0.0));
    for &d in dests {
        g.push_rule(rule(when::DELIVER, d, then::SCORE, 0, n, item as f32));
    }
}

/// territory: points you claim pay you every `every` seconds
fn territory(g: &mut Genome, pt: u8, hold: Option<f32>, every: f32) {
    match hold {
        Some(t) => g.push_rule(rule(when::HOLD, pt, then::CLAIM, 0, 0.0, t)),
        None => g.push_rule(rule(when::TOUCH, pt, then::CLAIM, 0, 0.0, 0.0)),
    };
    g.push_rule(rule(when::EVERY, pt, then::SCORE, 0, 1.0, every));
}

fn rule(when_: u8, a: u8, then_: u8, b: u8, n: f32, t: f32) -> Rule {
    Rule { when: when_, a, then: then_, b, n, t }
}

fn weighted<T: Copy>(r: &mut Rng, xs: &[(T, f32)]) -> T {
    let w: Vec<f32> = xs.iter().map(|x| x.1).collect();
    xs[r.pick_w(&w)].0
}

/// Draw one genome from the prior of `genre`.
pub fn sample(genre: u8, seed: u32, d: f32) -> Genome {
    sample_x(genre, seed, d, true)
}

fn sample_x(genre: u8, seed: u32, d: f32, cross: bool) -> Genome {
    let mut r = Rng::new(hash32(seed ^ (genre as u32 * 0x01000193)));
    let mut g = Genome { genre, difficulty: d, id: hash32(seed.wrapping_add(17)) & 0x7fff_ffff, ..Genome::default() };
    let f = 0.7 + 1.1 * d;
    g.look = r.below(4) as u8;
    match genre {
        G_FPS | G_TPS => {
            let fps = genre == G_FPS;
            g.camera = if fps { camera::FIRST } else { camera::THIRD };
            g.layout = weighted(&mut r, &[(layout::ARENA, 0.3), (layout::SCATTER, if fps { 0.4 } else { 0.7 }), (layout::ROOMS, 0.25)]);
            g.density = r.range(0.05, if fps { 0.1 } else { 0.16 });
            g.w = 16 + r.below(6) as u8;
            g.h = g.w + r.below(4) as u8;
            g.hp = r.range(90.0, 140.0).round();
            g.speed = r.range(3.0, 3.8);
            g.push_ab(ability(ab::SHOOT, trig::A1, r.range(0.16, 0.34), r.range(8.0, 15.0), r.range(8.0, 11.0), 0.0));
            let second = weighted(&mut r, &[(ab::DASH, if fps { 0.3 } else { 0.5 }), (ab::NOVA, 0.35), (ab::HEAL, 0.25)]);
            match second {
                ab::DASH => g.push_ab(ability(ab::DASH, trig::A2, r.range(1.5, 3.0), 0.0, 1.0, 0.0)),
                ab::NOVA => g.push_ab(ability(ab::NOVA, trig::A2, r.range(5.0, 9.0), r.range(25.0, 45.0) * f, 2.6, 0.0)),
                _ => g.push_ab(ability(ab::HEAL, trig::A2, r.range(7.0, 12.0), r.range(25.0, 40.0), 3.0, 0.0)),
            };
            let shooters = if fps { 0.4 } else { 0.7 };
            let a0 = foe(&mut r, d, 0, behav::CHASE);
            let f0 = g.push_arch(waves(a0, &mut r, d, 3.0)).unwrap();
            let tier = if r.chance(0.5) { 1 } else { 2 };
            let bh = if r.chance(shooters) { behav::SHOOTER } else { behav::CHASE };
            let a1 = foe(&mut r, d, tier, bh);
            let f1 = g.push_arch(waves(a1, &mut r, d, 2.0)).unwrap();
            g.mode = if r.chance(0.35) { mode::TEAMS } else { mode::COOP };
            g.respawn = if g.mode == mode::TEAMS { 3.0 } else if r.chance(0.5) { 6.0 } else { 0.0 };
            g.seats = if g.mode == mode::TEAMS { 4 + 2 * r.below(2) as u8 } else { 1 + r.below(3) as u8 };
            g.time = r.range(70.0, 100.0).round();
            let obj = weighted(&mut r, &[(0u8, 0.35), (1, 0.25), (2, 0.25), (3, 0.15)]);
            match (g.mode, obj) {
                (mode::TEAMS, _) | (_, 2) => match weighted(&mut r, &[(0u8, 0.35), (1, 0.35), (2, 0.3)]) {
                    0 => {
                        // domination: hold the point
                        let p = g.push_arch(point(place::CENTER, 1.0)).unwrap();
                        g.push_rule(rule(when::HOLD, p, then::SCORE, 0, 1.0, r.range(2.0, 3.5)));
                        g.win = win::SCORE;
                        g.win_n = (r.range(6.0, 10.0) + 4.0 * d).round();
                    }
                    1 => {
                        // capture the flag: a neutral flag in the middle, carried home
                        let flag = g.push_arch(pickup(look::CHEST, 1.0, 3.0, 1.0, 1.0, behav::STATIC)).unwrap();
                        g.archs[flag as usize].place = place::CENTER;
                        let home = g.push_arch(point(place::NEAR, 1.0)).unwrap();
                        let mut dests = vec![home];
                        if g.mode == mode::TEAMS {
                            dests.push(g.push_arch(point(place::FAR, 1.0)).unwrap());
                        }
                        delivery(&mut g, flag, &dests, 1.0);
                        g.win = win::SCORE;
                        g.win_n = (r.range(3.0, 4.0) + 2.0 * d).round();
                    }
                    _ => {
                        // territory: three points, each pays its owner
                        let p = g.push_arch(point(place::RANDOM, 3.0)).unwrap();
                        territory(&mut g, p, Some(r.range(1.2, 2.2)), r.range(2.0, 3.0));
                        g.win = win::SCORE;
                        g.win_n = (r.range(14.0, 20.0) + 8.0 * d).round();
                    }
                },
                (_, 1) => {
                    let b = g.push_arch(boss(&mut r, d, place::FAR)).unwrap();
                    g.win = win::DESTROY;
                    g.win_a = b;
                }
                (_, 3) => {
                    g.win = win::SURVIVE;
                    g.win_n = (g.time * 0.75).round();
                }
                _ => {
                    g.win = win::KILL;
                    g.win_a = f0;
                    g.win_n = (r.range(12.0, 20.0) + 10.0 * d).round();
                }
            }
            if r.chance(0.6) {
                let hp = g.push_arch(pickup(look::POTION, 1.0, r.range(10.0, 16.0), 1.0, 3.0, behav::STATIC)).unwrap();
                g.push_rule(rule(when::TOUCH, hp, then::HEAL, 0, r.range(25.0, 45.0), 0.0));
            }
            if r.chance(0.4) {
                g.push_rule(rule(when::KILL, f1, then::SCORE, 0, 1.0, 0.0));
            }
        }
        G_ARPG | G_DND | G_RPG => {
            let dnd = genre == G_DND;
            let rpg = genre == G_RPG;
            g.camera = if rpg && r.chance(0.4) { camera::THIRD } else { camera::TOPDOWN };
            g.layout = if dnd { layout::ROOMS } else { weighted(&mut r, &[(layout::ROOMS, 0.6), (layout::SCATTER, 0.25), (layout::ARENA, 0.15)]) };
            g.w = 20 + r.below(5) as u8;
            g.h = 22 + r.below(5) as u8;
            g.density = 0.06;
            g.mode = mode::COOP;
            g.seats = if dnd || rpg { 4 } else { 1 + r.below(3) as u8 };
            g.dice = if dnd { 1 } else { 0 };
            g.respawn = if dnd { 0.0 } else if rpg { 8.0 } else if r.chance(0.5) { 5.0 } else { 0.0 };
            g.hp = r.range(110.0, 170.0).round();
            g.speed = r.range(2.8, 3.4);
            g.time = if dnd || rpg { r.range(150.0, 210.0).round() } else { r.range(90.0, 130.0).round() };
            let melee_auto = !dnd && r.chance(0.4);
            g.push_ab(ability(ab::MELEE, if melee_auto { trig::AUTO } else { trig::A1 }, r.range(0.45, 0.8), r.range(14.0, 24.0), r.range(1.0, 1.5), 0.0));
            let sec = weighted(&mut r, &[(ab::NOVA, 0.4), (ab::HEAL, if dnd || rpg { 0.45 } else { 0.2 }), (ab::DASH, 0.25), (ab::SHOOT, 0.25)]);
            match sec {
                ab::NOVA => g.push_ab(ability(ab::NOVA, trig::A2, r.range(5.0, 9.0), r.range(26.0, 42.0) * f, r.range(2.2, 3.2), 0.0)),
                ab::HEAL => g.push_ab(ability(ab::HEAL, trig::A2, r.range(6.0, 10.0), r.range(25.0, 40.0), 3.5, 0.0)),
                ab::DASH => g.push_ab(ability(ab::DASH, trig::A2, r.range(1.5, 3.0), 0.0, 1.0, 0.0)),
                _ => g.push_ab(ability(ab::SHOOT, trig::A2, r.range(0.8, 1.5), r.range(14.0, 22.0), 7.0, 0.0)),
            };
            if dnd && r.chance(0.6) && g.abilities[1].kind != ab::HEAL {
                g.push_ab(ability(ab::HEAL, if melee_auto { trig::A1 } else { trig::AUTO }, 9.0, 22.0, 3.5, 0.0));
            }
            // packs sleeping in rooms (guards) + roaming patrols
            let bh = if r.chance(0.7) { behav::GUARD } else { behav::PATROL };
            let mut a0 = foe(&mut r, d, 0, bh);
            a0.place = place::RANDOM;
            a0.init = r.range(8.0, 14.0).round();
            let f0 = g.push_arch(a0).unwrap();
            let mut a1 = foe(&mut r, d, 2, behav::GUARD);
            a1.place = place::RANDOM;
            a1.init = r.range(2.0, 5.0).round();
            if r.chance(0.4) {
                a1.behav = behav::SHOOTER;
                a1.look = look::SKEL_MAGE;
                a1.fire_cd = 2.0;
            }
            g.push_arch(a1);
            if !dnd && r.chance(0.5) {
                let w0 = g.archs[f0 as usize];
                g.archs[f0 as usize] = Arch { every: r.range(12.0, 18.0), per: 3.0, ..w0 };
            }
            let b = g.push_arch(boss(&mut r, d, place::FAR)).unwrap();
            g.archs[b as usize].hp *= if dnd || rpg { 1.6 } else { 1.0 };
            g.archs[b as usize].behav = behav::GUARD;
            // loot
            let loot = g.push_arch(pickup(if dnd { look::CHEST } else { look::GEM }, r.range(4.0, 7.0).round(), 0.0, 0.0, 8.0, behav::STATIC)).unwrap();
            g.push_rule(rule(when::TOUCH, loot, then::SCORE, 0, 1.0, 0.0));
            if r.chance(0.7) {
                g.push_rule(rule(when::TOUCH, loot, then::HEAL, 0, r.range(15.0, 30.0), 0.0));
            }
            if dnd || r.chance(0.4) {
                // traps
                let trap = g
                    .push_arch(Arch { role: role::HAZARD, behav: behav::STATIC, look: look::BARREL, place: place::RANDOM, hp: 999.0, radius: 0.35, init: r.range(3.0, 6.0).round(), cap: 8.0, ..Default::default() })
                    .unwrap();
                g.push_rule(rule(when::TOUCH, trap, then::HURT, 0, (r.range(8.0, 14.0) * f).round(), 0.0));
            }
            g.push_rule(rule(when::KILL, b, then::SCORE, 0, 10.0, 0.0));
            if r.chance(0.75) {
                g.win = win::DESTROY;
                g.win_a = b;
            } else {
                g.win = win::KILL;
                g.win_a = f0;
                g.win_n = (g.archs[f0 as usize].init * r.range(0.6, 0.9)).round().max(4.0);
            }
        }
        G_ROGUE => {
            g.camera = camera::TOPDOWN;
            g.layout = weighted(&mut r, &[(layout::ARENA, 0.6), (layout::SCATTER, 0.3), (layout::ROOMS, 0.1)]);
            g.w = 16 + r.below(5) as u8;
            g.h = g.w + r.below(3) as u8;
            g.density = r.range(0.03, 0.08);
            g.mode = mode::COOP;
            g.seats = 1 + r.below(4) as u8;
            g.respawn = if g.seats > 1 { 8.0 } else { 0.0 };
            g.hp = r.range(90.0, 130.0).round();
            g.speed = r.range(3.2, 4.0);
            g.time = r.range(60.0, 90.0).round();
            let auto_kind = weighted(&mut r, &[(ab::SHOOT, 0.6), (ab::MELEE, 0.25), (ab::NOVA, 0.15)]);
            let (pw, rg, cd) = match auto_kind {
                ab::SHOOT => (r.range(8.0, 13.0), 7.0, r.range(0.3, 0.55)),
                ab::MELEE => (r.range(14.0, 20.0), 1.4, r.range(0.4, 0.6)),
                _ => (r.range(10.0, 16.0), 2.2, r.range(0.9, 1.4)),
            };
            g.push_ab(ability(auto_kind, trig::AUTO, cd, pw, rg, 0.0));
            g.push_ab(ability(ab::DASH, trig::A2, r.range(1.2, 2.4), 0.0, 1.0, 0.0));
            let f0 = g.push_arch({ let f_ = foe(&mut r, d, 0, behav::CHASE); waves(f_, &mut r, d, 3.0) }).unwrap();
            let t1 = r.below(2) as u8 + 1;
            let bh = if r.chance(0.3) { behav::SHOOTER } else { behav::CHASE };
            let a1f = foe(&mut r, d, t1, bh);
            let mut a1 = waves(a1f, &mut r, d, 0.0);
            a1.every *= 1.6;
            g.push_arch(a1);
            let gem = g.push_arch(pickup(look::GEM, 4.0, r.range(3.0, 6.0), 2.0, 10.0, if r.chance(0.3) { behav::FLEE } else { behav::STATIC })).unwrap();
            g.push_rule(rule(when::TOUCH, gem, then::SCORE, 0, 1.0, 0.0));
            if r.chance(0.5) {
                g.push_rule(rule(when::KILL, f0, then::SPAWN, gem, 1.0, 0.0));
            }
            match weighted(&mut r, &[(0u8, 0.3), (1, 0.25), (2, 0.2), (3, 0.25)]) {
                3 => {
                    // heist: grab the loot deep inside, carry it out one piece at a time
                    let mut loot = pickup(look::CHEST, 2.0, r.range(5.0, 8.0), 1.0, 3.0, behav::STATIC);
                    loot.place = place::FAR;
                    let lt = g.push_arch(loot).unwrap();
                    let exit = g.push_arch(point(place::NEAR, 1.0)).unwrap();
                    delivery(&mut g, lt, &[exit], 1.0);
                    g.win = win::SCORE;
                    g.win_n = (r.range(4.0, 6.0) + 3.0 * d).round();
                }
                0 => {
                    // survival must be lost by standing still: denser, faster-growing hordes
                    g.win = win::SURVIVE;
                    g.win_n = (g.time * r.range(0.7, 0.85)).round();
                    g.archs[f0 as usize].per = r.range(2.5, 4.0);
                    g.archs[f0 as usize].growth = r.range(0.1, 0.2);
                    g.archs[f0 as usize].cap = 30.0;
                }
                1 => {
                    g.win = win::SCORE;
                    g.win_n = (r.range(12.0, 18.0) + 10.0 * d).round();
                }
                _ => {
                    let mut b = boss(&mut r, d, place::EDGE);
                    b.init = 0.0;
                    b.every = r.range(25.0, 40.0);
                    b.per = 1.0;
                    let bi = g.push_arch(b).unwrap();
                    g.win = win::DESTROY;
                    g.win_a = bi;
                }
            }
        }
        G_RTS => {
            g.camera = if r.chance(0.5) { camera::OVERVIEW } else { camera::TOPDOWN };
            g.layout = weighted(&mut r, &[(layout::LANES, 0.5), (layout::FIELD, 0.5)]);
            g.w = 18 + r.below(5) as u8;
            g.h = 24 + r.below(4) as u8;
            g.density = 0.03;
            g.mode = mode::COOP;
            g.seats = 1 + r.below(2) as u8;
            g.respawn = 6.0;
            g.hp = 140.0;
            g.speed = 3.4;
            g.time = r.range(110.0, 150.0).round();
            g.n_res = 1;
            g.res_start = r.range(20.0, 40.0).round();
            g.push_ab(ability(ab::HARVEST, trig::AUTO, r.range(0.5, 0.9), 1.0, 1.3, 0.0));
            let cost = r.range(25.0, 45.0).round();
            g.push_ab(ability(ab::BUILD, trig::A1, 1.0, 0.0, 1.0, cost));
            g.push_ab(if r.chance(0.5) {
                ability(ab::SUMMON, trig::A2, 2.0, 0.0, 1.0, (cost * 0.35).round())
            } else {
                ability(ab::SHOOT, trig::A2, 0.6, 12.0, 6.0, 0.0)
            });
            g.push_arch(resource_node(look::GEM, r.range(7.0, 10.0).round(), r.range(8.0, 12.0), r.range(4.0, 7.0).round()));
            let barracks = g.push_arch(structure(look::BUILDING, 160.0, 0.0, 0.0, 6.0)).unwrap();
            let ally = g
                .push_arch(Arch { role: role::ALLY, behav: behav::CHASE, look: look::FIGHTER, place: place::NEAR, hp: 40.0, speed: 2.4, dmg: 7.0, radius: 0.3, cap: 14.0, ..Default::default() })
                .unwrap();
            g.push_rule(rule(when::EVERY, barracks, then::SPAWN, ally, 1.0, r.range(5.0, 8.0)));
            let lair = g
                .push_arch(Arch { role: role::LAIR, behav: behav::STATIC, look: look::BUILDING, place: place::FAR, hp: (r.range(500.0, 800.0) * f).round(), dmg: 9.0, radius: 0.7, init: 1.0, cap: 1.0, fire_cd: 2.0, ..Default::default() })
                .unwrap();
            let mut fo = { let f_ = foe(&mut r, d, 0, behav::CHASE); waves(f_, &mut r, d, 2.0) };
            fo.place = place::FAR;
            fo.every *= 1.4;
            g.push_arch(fo);
            g.win = win::DESTROY;
            g.win_a = lair;
            if r.chance(0.4) {
                g.push_rule(rule(when::EVERY, GLOBAL, then::RES, 0, 4.0, 5.0));
            }
        }
        G_TYCOON | G_SIM => {
            let sim = genre == G_SIM;
            g.camera = if r.chance(0.6) { camera::OVERVIEW } else { camera::TOPDOWN };
            g.layout = layout::FIELD;
            g.w = 16 + r.below(5) as u8;
            g.h = 20 + r.below(5) as u8;
            g.density = 0.03;
            g.mode = if !sim && r.chance(0.45) { mode::FFA } else { mode::COOP };
            g.seats = if g.mode == mode::FFA { 3 + r.below(2) as u8 } else { 1 + r.below(2) as u8 };
            g.respawn = 4.0;
            g.hp = 100.0;
            g.speed = r.range(3.4, 4.2);
            g.time = if sim { r.range(100.0, 140.0).round() } else { r.range(80.0, 110.0).round() };
            g.n_res = 1;
            g.res_start = r.range(25.0, 45.0).round();
            let cost = r.range(18.0, 35.0).round();
            g.push_ab(ability(ab::BUILD, trig::A1, 0.8, 0.0, 1.0, cost));
            let shop = g.push_arch(structure(look::BUILDING, 120.0, 0.0, 0.0, 10.0)).unwrap();
            g.push_rule(rule(when::EVERY, shop, then::RES, 0, r.range(2.0, 4.0).round(), r.range(2.5, 4.0)));
            if r.chance(0.6) {
                g.push_rule(rule(when::TOUCH, shop, then::UPGRADE, 0, (cost * 1.5).round(), 0.0));
            }
            // customers / deliveries that walk around and pay on contact
            if !sim && r.chance(0.5) {
                // orders: crates appear around the map and must be carried into a shop
                let crate_ = g.push_arch(pickup(look::CRATE, 3.0, r.range(2.5, 4.0), 1.0, 5.0, behav::STATIC)).unwrap();
                g.push_rule(rule(when::TOUCH, crate_, then::CARRY, 0, 0.0, 0.0));
                g.push_rule(rule(when::DELIVER, shop, then::RES, 0, r.range(10.0, 16.0).round(), crate_ as f32));
                g.res_start = g.res_start.max(cost + 5.0);
            } else {
                let cust = g.push_arch(pickup(look::CHEST, 3.0, r.range(2.5, 4.5), 1.0, 6.0, if r.chance(0.5) { behav::WANDER } else { behav::STATIC })).unwrap();
                g.push_rule(rule(when::TOUCH, cust, then::RES, 0, r.range(3.0, 7.0).round(), 0.0));
            }
            if r.chance(0.6) || sim {
                // thieves / pests
                let mut thief = foe(&mut r, d, 1, behav::WANDER);
                thief.role = role::HAZARD;
                thief.place = place::EDGE;
                thief.dmg = 0.0;
                thief.init = 1.0;
                thief.every = r.range(10.0, 16.0);
                thief.per = 1.0;
                thief.cap = 4.0;
                let t = g.push_arch(thief).unwrap();
                g.push_rule(rule(when::TOUCH, t, then::RES, 0, -(r.range(5.0, 10.0) * f).round(), 0.0));
            }
            if sim {
                // needs drain the colony; farms and harvesting keep it alive
                g.push_ab(ability(ab::HARVEST, trig::AUTO, 0.7, 1.0, 1.3, 0.0));
                g.push_arch(resource_node(look::BARREL, 8.0, 9.0, 3.0));
                g.push_rule(rule(when::EVERY, GLOBAL, then::RES, 0, -(r.range(2.0, 4.0) * f).round(), r.range(3.0, 4.5)));
                g.lose_on_debt = 1;
                if r.chance(0.6) {
                    g.win = win::BUILD;
                    g.win_n = (r.range(5.0, 8.0) + 3.0 * d).round();
                } else {
                    g.win = win::SURVIVE;
                    g.win_n = (g.time * 0.8).round();
                }
                if r.chance(0.5) {
                    // raids + towers
                    let mut raid = { let f_ = foe(&mut r, d, 0, behav::CHASE); waves(f_, &mut r, d, 0.0) };
                    raid.every *= 2.5;
                    g.push_arch(raid);
                    g.archs[shop as usize].dmg = 8.0;
                    g.archs[shop as usize].fire_cd = 1.2;
                }
            } else {
                g.win = win::RESOURCE;
                g.win_n = ((r.range(250.0, 450.0) + 300.0 * d) / 10.0).round() * 10.0;
            }
        }
        G_PUZZLE => {
            g.camera = if r.chance(0.5) { camera::OVERVIEW } else { camera::TOPDOWN };
            g.layout = weighted(&mut r, &[(layout::ROOMS, 0.5), (layout::SCATTER, 0.5)]);
            g.density = r.range(0.12, 0.2);
            g.w = 14 + r.below(4) as u8;
            g.h = 18 + r.below(4) as u8;
            g.mode = if r.chance(0.35) { mode::FFA } else { mode::COOP };
            g.seats = if g.mode == mode::FFA { 2 + r.below(2) as u8 } else { 1 };
            g.respawn = 2.0;
            g.hp = 60.0;
            g.speed = r.range(3.6, 4.4);
            g.time = r.range(45.0, 70.0).round();
            g.push_ab(ability(ab::DASH, trig::A2, r.range(1.0, 2.0), 0.0, 1.0, 0.0));
            let family = weighted(&mut r, &[(0u8, 0.22), (1, 0.13), (2, 0.18), (3, 0.17), (4, 0.3)]);
            let mut target = (r.range(14.0, 20.0) + 8.0 * d).round();
            match family {
                0 => {
                    // combo colours: same colour in a row multiplies
                    let window = r.range(2.0, 3.2);
                    for _ in 0..3 {
                        let gem = g.push_arch(pickup(look::GEM, r.range(4.0, 6.0).round(), r.range(3.0, 5.0), 1.0, 7.0, behav::STATIC)).unwrap();
                        g.push_rule(rule(when::TOUCH, gem, then::SCORE, 0, 1.0, 0.0));
                        g.push_rule(rule(when::CHAIN, gem, then::SCORE, 0, 1.0, window));
                    }
                    target = (target * 1.6).round();
                }
                2 => {
                    // switches: claim them; each one you own ticks points (rivals steal them back)
                    g.mode = mode::FFA;
                    g.seats = 2 + r.below(2) as u8;
                    let sw = g.push_arch(point(place::RANDOM, r.range(4.0, 6.0).round())).unwrap();
                    territory(&mut g, sw, None, r.range(1.5, 2.5));
                    target = (r.range(18.0, 26.0) + 8.0 * d).round();
                }
                4 => {
                    // push-the-crates on a grid: the level itself is generated (reverse play) and
                    // solved in Rust; the genome carries its size, crate count and difficulty
                    g.grid = 1;
                    g.camera = camera::OVERVIEW;
                    g.mode = mode::COOP;
                    g.seats = 1;
                    g.w = 8 + r.below(4) as u8;
                    g.h = 8 + r.below(4) as u8;
                    g.n_ab = 0;
                    g.push_ab(ability(ab::UNDO, trig::A2, 0.2, 0.0, 1.0, 0.0));
                    let n = (1.5 + 1.5 * d + r.f()).floor().clamp(1.0, crate::grid::MAX_CRATES as f32);
                    g.push_arch(Arch { role: role::CRATE, behav: behav::STATIC, look: look::CRATE, place: place::RANDOM, hp: 1.0, radius: 0.42, init: n, cap: n, ..Default::default() });
                    g.push_arch(Arch { role: role::TARGET, behav: behav::STATIC, look: look::GEM, place: place::RANDOM, hp: 1.0, radius: 0.3, init: n, cap: n, ..Default::default() });
                    g.time = r.range(70.0, 130.0).round();
                }
                3 => {
                    // keys to the vault
                    let key = g.push_arch(pickup(look::GEM, 3.0, r.range(4.0, 6.0), 1.0, 4.0, if r.chance(0.3) { behav::FLEE } else { behav::STATIC })).unwrap();
                    let vault = g.push_arch(point(place::CENTER, 1.0)).unwrap();
                    delivery(&mut g, key, &[vault], 1.0);
                    target = (r.range(5.0, 8.0) + 3.0 * d).round();
                }
                _ => {
                    let gem = g.push_arch(pickup(look::GEM, r.range(6.0, 10.0).round(), r.range(2.0, 4.0), 1.0, 10.0, if r.chance(0.35) { behav::FLEE } else { behav::STATIC })).unwrap();
                    g.push_rule(rule(when::TOUCH, gem, then::SCORE, 0, 1.0, 0.0));
                    let bonus = g.push_arch(pickup(look::POTION, 0.0, r.range(8.0, 14.0), 1.0, 1.0, behav::WANDER)).unwrap();
                    g.push_rule(rule(when::TOUCH, bonus, then::SCORE, 0, 3.0, 0.0));
                    g.push_rule(rule(when::TOUCH, bonus, then::HASTE, 0, 3.0, 0.0));
                }
            }
            if family == 4 {
                g.win = win::SOLVE;
                repair(&mut g);
                return g;
            }
            let mut pat = foe(&mut r, d, 1, behav::PATROL);
            pat.role = role::HAZARD;
            pat.place = place::RANDOM;
            pat.init = (r.range(2.0, 4.0) + 3.0 * d).round();
            pat.dmg = 0.0;
            let h = g.push_arch(pat).unwrap();
            if family != 2 {
                g.push_rule(rule(when::TOUCH, h, then::SCORE, 0, -2.0, 0.0));
            }
            g.push_rule(rule(when::TOUCH, h, then::HURT, 0, 20.0, 0.0));
            g.win = win::SCORE;
            g.win_n = target;
        }
        G_SANDBOX => {
            g.camera = if r.chance(0.5) { camera::TOPDOWN } else { camera::THIRD };
            g.layout = layout::FIELD;
            g.w = 18 + r.below(4) as u8;
            g.h = 20 + r.below(4) as u8;
            g.density = 0.06;
            g.mode = mode::COOP;
            g.seats = 1 + r.below(2) as u8;
            g.respawn = 3.0;
            g.hp = 100.0;
            g.speed = 3.6;
            g.time = r.range(80.0, 110.0).round();
            g.n_res = 1;
            g.res_start = 0.0;
            g.push_ab(ability(ab::HARVEST, if r.chance(0.5) { trig::AUTO } else { trig::A1 }, r.range(0.4, 0.7), 1.0, 1.3, 0.0));
            let cost = r.range(4.0, 9.0).round();
            g.push_ab(ability(ab::BUILD, trig::A2, 0.4, 0.0, 1.0, cost));
            g.push_arch(resource_node(look::BARREL, 9.0, 7.0, r.range(2.0, 4.0).round()));
            if r.chance(0.5) {
                g.push_arch(resource_node(look::GEM, 5.0, 10.0, r.range(4.0, 6.0).round()));
            }
            g.push_arch(structure(look::BLOCK, 60.0, 0.0, 0.0, 40.0));
            if r.chance(0.5) {
                let critter = g.push_arch(pickup(look::POTION, 2.0, 8.0, 1.0, 4.0, behav::FLEE)).unwrap();
                g.push_rule(rule(when::TOUCH, critter, then::RES, 0, r.range(4.0, 8.0).round(), 0.0));
            }
            g.win = win::BUILD;
            g.win_n = (r.range(8.0, 12.0) + 6.0 * d).round();
            if r.chance(0.35) {
                let mut night = { let f_ = foe(&mut r, d, 0, behav::CHASE); waves(f_, &mut r, d, 0.0) };
                night.every *= 2.5;
                g.push_arch(night);
                g.push_ab(ability(ab::MELEE, trig::AUTO, 0.6, 14.0, 1.3, 0.0));
            }
        }
        G_BR => {
            g.camera = weighted(&mut r, &[(camera::TOPDOWN, 0.5), (camera::THIRD, 0.5)]);
            g.layout = weighted(&mut r, &[(layout::FIELD, 0.4), (layout::SCATTER, 0.4), (layout::ARENA, 0.2)]);
            g.density = r.range(0.06, 0.12);
            g.w = 22 + r.below(5) as u8;
            g.h = 22 + r.below(5) as u8;
            g.mode = mode::FFA;
            g.seats = 6 + r.below(5) as u8;
            g.respawn = 0.0;
            g.hp = r.range(150.0, 220.0).round();
            g.speed = r.range(3.2, 3.8);
            g.time = r.range(80.0, 110.0).round();
            g.zone = g.time * r.range(0.65, 0.85);
            g.push_ab(ability(ab::SHOOT, trig::A1, r.range(0.25, 0.45), r.range(9.0, 14.0), r.range(7.0, 9.0), 0.0));
            g.push_ab(if r.chance(0.5) {
                ability(ab::DASH, trig::A2, 2.0, 0.0, 1.0, 0.0)
            } else {
                ability(ab::HEAL, trig::A2, 10.0, 30.0, 0.5, 0.0)
            });
            let crate_ = g.push_arch(pickup(look::CRATE, r.range(6.0, 10.0).round(), 9.0, 2.0, 10.0, behav::STATIC)).unwrap();
            g.push_rule(rule(when::TOUCH, crate_, then::HEAL, 0, r.range(25.0, 40.0), 0.0));
            if r.chance(0.5) {
                g.push_rule(rule(when::TOUCH, crate_, then::HASTE, 0, 3.0, 0.0));
            }
            if r.chance(0.4) {
                let mut m = foe(&mut r, d, 0, behav::GUARD);
                m.place = place::RANDOM;
                m.init = 5.0;
                g.push_arch(m);
            }
            g.win = win::LAST_STANDING;
        }
        G_SPORT => {
            g.camera = if r.chance(0.5) { camera::OVERVIEW } else { camera::TOPDOWN };
            g.layout = layout::FIELD;
            g.density = 0.0;
            g.w = 14 + r.below(4) as u8;
            g.h = 22 + r.below(4) as u8;
            g.mode = mode::TEAMS;
            g.seats = 2 + 2 * r.below(3) as u8;
            g.respawn = 2.0;
            g.hp = 100.0;
            g.speed = r.range(3.6, 4.4);
            g.time = r.range(80.0, 110.0).round();
            g.push_ab(ability(ab::KICK, trig::A1, 0.35, r.range(9.0, 13.0), r.range(0.6, 1.0), 0.0));
            g.push_ab(ability(ab::DASH, trig::A2, r.range(1.5, 3.0), 0.0, 1.0, 0.0));
            g.push_arch(Arch { role: role::BALL, behav: behav::STATIC, look: look::BALL, place: place::CENTER, hp: 999.0, radius: 0.25, init: 1.0, cap: 1.0, ..Default::default() });
            let mut goal = Arch { role: role::GOAL, behav: behav::STATIC, look: look::COLUMN, place: place::NEAR, hp: 999.0, radius: 0.6, init: 1.0, cap: 1.0, ..Default::default() };
            let g0 = g.push_arch(goal).unwrap();
            goal.place = place::FAR;
            let g1 = g.push_arch(goal).unwrap();
            g.push_rule(rule(when::BALL_IN, g0, then::SCORE, 0, 1.0, 0.0));
            g.push_rule(rule(when::BALL_IN, g1, then::SCORE, 0, 1.0, 0.0));
            if r.chance(0.35) {
                // a power-up on the pitch
                let p = g.push_arch(pickup(look::POTION, 0.0, 12.0, 1.0, 1.0, behav::WANDER)).unwrap();
                g.push_rule(rule(when::TOUCH, p, then::HASTE, 0, 4.0, 0.0));
            }
            g.win = win::SCORE;
            g.win_n = (r.range(3.0, 5.0)).round();
        }
        _ => return sample_x(G_ROGUE, seed, d, cross),
    }
    if cross && r.chance(MULTIVERSE) {
        let other = ((genre as u32 + 1 + r.below(GENRES as u32 - 1)) % GENRES as u32) as u8;
        borrow(&mut g, other, r.next_u32(), d);
    }
    repair(&mut g);
    g
}

/// multiverse crossover: graft one mechanic (ability, archetype + its rules) from another genre
pub fn borrow(g: &mut Genome, other: u8, seed: u32, d: f32) {
    let donor = sample_x(other, seed, d, false);
    let mut r = Rng::new(seed);
    if r.chance(0.5) && donor.n_ab > 0 {
        let a = donor.abilities[r.below(donor.n_ab as u32) as usize];
        if !g.has_ab(a.kind) && !matches!(a.kind, ab::BUILD | ab::SUMMON | ab::KICK) {
            if !g.push_ab(a) {
                let last = g.n_ab as usize - 1;
                g.abilities[last] = a;
            }
        }
        return;
    }
    // an archetype that is self-contained (pickup / hazard / foe) + the donor rules about it
    let pick: Vec<usize> = (0..donor.n_arch as usize)
        .filter(|&i| matches!(donor.archs[i].role, role::PICKUP | role::HAZARD | role::FOE))
        .collect();
    if pick.is_empty() {
        return;
    }
    let src = pick[r.below(pick.len() as u32) as usize];
    let mut a = donor.archs[src];
    if a.init == 0.0 && a.every == 0.0 {
        a.init = 2.0;
    }
    let Some(ni) = g.push_arch(a) else { return };
    for rl in donor.rules() {
        if rl.a as usize == src && matches!(rl.when, when::TOUCH | when::KILL) && rl.then != then::SPAWN {
            g.push_rule(Rule { a: ni, ..*rl });
        }
    }
}

/// Make a genome playable: every reference valid, every objective reachable.
pub fn repair(g: &mut Genome) {
    // drop rules that point at missing archetypes
    let mut i = 0;
    while i < g.n_rule as usize {
        let rl = g.rules[i];
        let bad_a = rl.when != when::EVERY && rl.a >= g.n_arch;
        let bad_b = rl.then == then::SPAWN && rl.b >= g.n_arch;
        if bad_a || bad_b {
            g.remove_rule(i);
        } else {
            i += 1;
        }
    }
    // deliveries need a carryable thing; a CARRY with no delivery anywhere is pointless
    let mut i = 0;
    while i < g.n_rule as usize {
        let rl = g.rules[i];
        let item = rl.t as i32;
        let ok = match (rl.when, rl.then) {
            (when::DELIVER, _) => {
                (item == 255 || (item >= 0 && item < g.n_arch as i32))
                    && g.rules().iter().any(|x| x.when == when::TOUCH && x.then == then::CARRY && (item == 255 || x.a as i32 == item))
            }
            (_, then::CARRY) => g.rules().iter().any(|x| x.when == when::DELIVER && (x.t as i32 == 255 || x.t as i32 == rl.a as i32)),
            (when::CHAIN, _) => {
                g.rules[i].t = rl.t.clamp(0.8, 6.0);
                true
            }
            _ => true,
        };
        if ok {
            i += 1;
        } else {
            g.remove_rule(i);
        }
    }
    // grid puzzles: crates + targets or no grid; one solver at a time; nothing that needs free movement
    if g.grid == 1 && (g.find_arch(role::CRATE).is_none() || g.find_arch(role::TARGET).is_none()) {
        g.grid = 0;
    }
    if g.grid == 1 {
        g.win = win::SOLVE;
        g.mode = mode::COOP;
        g.seats = 1;
        g.respawn = 0.0;
        g.zone = 0.0;
        if g.camera == camera::FIRST || g.camera == camera::THIRD {
            g.camera = camera::OVERVIEW;
        }
        g.w = g.w.clamp(7, 12);
        g.h = g.h.clamp(7, 12);
        let undo = Ability { kind: ab::UNDO, trig: trig::A2, cd: 0.2, power: 0.0, range: 1.0, cost: 0.0 };
        g.n_ab = 0;
        g.push_ab(undo);
        for a in g.archs.iter_mut().take(g.n_arch as usize) {
            match a.role {
                role::CRATE => {
                    a.init = a.init.round().clamp(1.0, crate::grid::MAX_CRATES as f32);
                    a.cap = a.init;
                }
                role::TARGET | role::PICKUP | role::GOAL => {}
                // everything else would need free movement or combat: dormant
                _ => {
                    a.init = 0.0;
                    a.every = 0.0;
                }
            }
        }
        g.time = g.time.clamp(45.0, 180.0);
        return;
    }
    if g.win == win::SOLVE {
        g.win = win::SCORE;
    }
    let fighter = g.abilities().iter().any(|a| matches!(a.kind, ab::SHOOT | ab::MELEE | ab::NOVA));
    let needs_fight = matches!(g.win, win::KILL | win::DESTROY | win::LAST_STANDING);
    if needs_fight && !fighter {
        let a = Ability { kind: ab::SHOOT, trig: trig::A1, cd: 0.35, power: 11.0, range: 7.0, cost: 0.0 };
        if !g.push_ab(a) {
            g.abilities[0] = a;
        }
    }
    match g.win {
        win::KILL => {
            let ok = (g.win_a as usize) < g.n_arch as usize && matches!(g.archs[g.win_a as usize].role, role::FOE | role::BOSS);
            if !ok {
                match g.archs().iter().position(|a| a.role == role::FOE) {
                    Some(i) => g.win_a = i as u8,
                    None => {
                        g.win = win::SURVIVE;
                        g.win_n = (g.time * 0.8).round();
                    }
                }
            }
            if g.win == win::KILL {
                let a = g.archs[g.win_a as usize];
                let supply = a.init + if a.every > 0.0 { (g.time / a.every) * a.per } else { 0.0 };
                if supply < g.win_n {
                    g.win_n = (supply * 0.7).floor().max(1.0);
                }
            }
        }
        win::DESTROY => {
            let ok = (g.win_a as usize) < g.n_arch as usize && matches!(g.archs[g.win_a as usize].role, role::BOSS | role::LAIR | role::FOE);
            if !ok {
                match g.archs().iter().position(|a| a.role == role::BOSS || a.role == role::LAIR) {
                    Some(i) => g.win_a = i as u8,
                    None => {
                        g.win = win::SURVIVE;
                        g.win_n = (g.time * 0.8).round();
                    }
                }
            }
            if g.win == win::DESTROY {
                let a = &mut g.archs[g.win_a as usize];
                if a.init < 1.0 && a.every <= 0.0 {
                    a.init = 1.0;
                }
                if a.every > 0.0 && a.every > g.time * 0.6 {
                    a.every = g.time * 0.4;
                }
            }
        }
        win::SCORE => {
            if !g.rules().iter().any(|r| r.then == then::SCORE && r.n > 0.0) {
                if let Some(i) = g.archs().iter().position(|a| a.role == role::PICKUP) {
                    g.push_rule(Rule { when: when::TOUCH, a: i as u8, then: then::SCORE, b: 0, n: 1.0, t: 0.0 });
                } else if let Some(i) = g.archs().iter().position(|a| a.role == role::FOE) {
                    g.push_rule(Rule { when: when::KILL, a: i as u8, then: then::SCORE, b: 0, n: 1.0, t: 0.0 });
                } else {
                    g.win = win::SURVIVE;
                    g.win_n = (g.time * 0.8).round();
                }
            }
        }
        win::RESOURCE => {
            let source = g.rules().iter().any(|r| r.then == then::RES && r.n > 0.0) || (g.has_ab(ab::HARVEST) && g.find_arch(role::RESOURCE).is_some());
            if !source {
                g.win = win::SURVIVE;
                g.win_n = (g.time * 0.8).round();
            }
            g.n_res = g.n_res.max(1);
        }
        win::BUILD => {
            if !g.has_ab(ab::BUILD) || g.find_arch(role::STRUCTURE).is_none() {
                g.win = win::SURVIVE;
                g.win_n = (g.time * 0.8).round();
            }
        }
        win::LAST_STANDING => {
            if g.mode == mode::COOP {
                g.mode = mode::FFA;
                g.seats = g.seats.max(4);
            }
            g.respawn = 0.0;
        }
        _ => {}
    }
    if g.has_ab(ab::BUILD) || g.has_ab(ab::SUMMON) || g.has_ab(ab::HARVEST) {
        g.n_res = g.n_res.max(1);
    }
    if g.mode == mode::TEAMS {
        g.seats = (g.seats.max(2) + 1) / 2 * 2;
    }
    if g.mode == mode::FFA {
        g.seats = g.seats.max(2);
    }
    g.seats = g.seats.clamp(1, 10);
    g.time = g.time.max(30.0);
    if g.win == win::SURVIVE {
        g.win_n = g.win_n.clamp(15.0, g.time);
        // surviving must be threatening
        if !g.archs().iter().any(|a| matches!(a.role, role::FOE | role::BOSS | role::HAZARD) && a.dmg > 0.0) && g.lose_on_debt == 0 {
            let mut r = Rng::new(g.id ^ 0xabcdef);
            let f = foe(&mut r, g.difficulty, 0, behav::CHASE);
            let f = waves(f, &mut r, g.difficulty, 2.0);
            if g.push_arch(f).is_none() {
                g.archs[g.n_arch as usize - 1] = f;
            }
        }
    }
}

/// One random edit (the evolutionary operator).
pub fn mutate(parent: &Genome, seed: u32) -> Genome {
    let mut r = Rng::new(hash32(seed));
    let mut g = parent.clone();
    g.parent = parent.id;
    g.id = hash32(seed ^ 0x5bd1_e995) & 0x7fff_ffff;
    let edits = 1 + r.below(3);
    for _ in 0..edits {
        let op = r.below(10);
        let j = |r: &mut Rng| r.range(0.75, 1.33);
        match op {
            0 | 1 if g.n_arch > 0 => {
                let i = r.below(g.n_arch as u32) as usize;
                let a = &mut g.archs[i];
                match r.below(6) {
                    0 => a.hp = (a.hp * j(&mut r)).round().max(1.0),
                    1 => a.speed = (a.speed * j(&mut r)).clamp(0.0, 6.0),
                    2 => a.dmg = (a.dmg * j(&mut r)).round(),
                    3 => {
                        if a.every > 0.0 {
                            a.every = (a.every * j(&mut r)).max(1.5)
                        }
                    }
                    4 => a.per = (a.per * j(&mut r)).max(0.0),
                    _ => a.init = (a.init * j(&mut r)).round(),
                }
            }
            2 if g.n_ab > 0 => {
                let i = r.below(g.n_ab as u32) as usize;
                let a = &mut g.abilities[i];
                if r.chance(0.5) {
                    a.cd = (a.cd * j(&mut r)).max(0.1);
                } else {
                    a.power *= j(&mut r);
                }
            }
            3 if g.n_arch > 0 => {
                let i = r.below(g.n_arch as u32) as usize;
                let a = &mut g.archs[i];
                if matches!(a.role, role::FOE | role::BOSS) {
                    a.behav = r.pick(&[behav::CHASE, behav::SHOOTER, behav::GUARD, behav::PATROL, behav::WANDER]);
                    if a.behav == behav::SHOOTER && a.fire_cd <= 0.0 {
                        a.fire_cd = 2.0;
                    }
                } else if a.role == role::PICKUP {
                    a.behav = r.pick(&[behav::STATIC, behav::WANDER, behav::FLEE]);
                }
            }
            4 => {
                // a new rule from the generic interaction vocabulary
                if g.n_arch > 0 {
                    let a = r.below(g.n_arch as u32) as u8;
                    let role_ = g.archs[a as usize].role;
                    let rl = match role_ {
                        role::PICKUP => match r.below(4) {
                            // a combo on it
                            0 => Rule { when: when::CHAIN, a, then: then::SCORE, b: 0, n: 1.0, t: r.range(2.0, 3.5) },
                            // make it something you carry somewhere
                            1 => match g.archs().iter().position(|x| matches!(x.role, role::GOAL | role::STRUCTURE)) {
                                Some(dst) => {
                                    g.push_rule(Rule { when: when::TOUCH, a, then: then::CARRY, b: 0, n: 0.0, t: 0.0 });
                                    Rule { when: when::DELIVER, a: dst as u8, then: then::SCORE, b: 0, n: 2.0, t: a as f32 }
                                }
                                None => Rule { when: when::TOUCH, a, then: then::SCORE, b: 0, n: 1.0, t: 0.0 },
                            },
                            _ => Rule { when: when::TOUCH, a, then: r.pick(&[then::SCORE, then::HEAL, then::HASTE, then::RES]), b: 0, n: r.range(1.0, 3.0).round(), t: 0.0 },
                        },
                        role::GOAL => {
                            g.push_rule(Rule { when: when::EVERY, a, then: then::SCORE, b: 0, n: 1.0, t: r.range(2.0, 3.5) });
                            Rule { when: r.pick(&[when::TOUCH, when::HOLD]), a, then: then::CLAIM, b: 0, n: 0.0, t: r.range(1.0, 2.5) }
                        }
                        role::FOE => {
                            let tgt = g.find_arch(role::PICKUP).unwrap_or(a);
                            if tgt != a {
                                Rule { when: when::KILL, a, then: then::SPAWN, b: tgt, n: 1.0, t: 0.0 }
                            } else {
                                Rule { when: when::KILL, a, then: then::SCORE, b: 0, n: 1.0, t: 0.0 }
                            }
                        }
                        role::HAZARD => Rule { when: when::TOUCH, a, then: then::HURT, b: 0, n: r.range(8.0, 16.0).round(), t: 0.0 },
                        role::STRUCTURE => Rule { when: when::EVERY, a, then: then::RES, b: 0, n: r.range(1.0, 3.0).round(), t: r.range(3.0, 6.0) },
                        _ => Rule { when: when::KILL, a, then: then::SCORE, b: 0, n: 1.0, t: 0.0 },
                    };
                    g.push_rule(rl);
                }
            }
            5 if g.n_rule > 1 => {
                let i = r.below(g.n_rule as u32) as usize;
                // never drop the rules the win condition depends on (repair re-adds a minimal one anyway)
                if g.rules[i].then != then::SCORE || r.chance(0.3) {
                    g.remove_rule(i);
                }
            }
            6 => g.win_n = (g.win_n * j(&mut r)).round().max(1.0),
            7 => {
                if !matches!(g.genre, G_DND | G_SPORT) {
                    g.layout = r.below(layout::N as u32) as u8;
                    if g.layout == layout::FIELD || g.layout == layout::LANES {
                        g.density = g.density.min(0.06);
                    }
                }
            }
            8 => {
                let other = r.below(GENRES as u32) as u8;
                if other != g.genre {
                    let s = r.next_u32();
                    let d = g.difficulty;
                    borrow(&mut g, other, s, d);
                }
            }
            _ => {
                g.time = (g.time * r.range(0.85, 1.2)).round().clamp(40.0, 240.0);
                g.hp = (g.hp * j(&mut r)).round().max(30.0);
            }
        }
    }
    repair(&mut g);
    g
}
