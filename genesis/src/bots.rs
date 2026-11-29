//! ============================================================================
//!  Generic game-playing agents. They know nothing about genres: they read the
//!  genome (win condition, rules, abilities) and pick goals by utility.
//!   SKILLED  — re-plans often, uses every ability well, avoids harmful touches
//!   NOVICE   — slow to react, noisy, often wanders, ignores secondary abilities
//!   IDLE     — does nothing (a game an idle player can win is a broken game)
//!  The same agents fill empty seats in real play.
//! ============================================================================
use crate::genome::*;
use crate::sim::{bot, kind, Game, Input};

#[inline]
fn hyp(x: f32, y: f32) -> f32 {
    (x * x + y * y).sqrt()
}

/// rules make some archetypes attractive (+score/+res/heal) or dangerous (hurt / lose)
fn touch_value(g: &Genome, a: u8, hp_ratio: f32) -> f32 {
    let mut v = 0.0;
    for r in g.rules() {
        if r.when != when::TOUCH || r.a != a {
            continue;
        }
        v += match r.then {
            then::SCORE => 2.0 + r.n.max(0.0) * 0.2,
            then::RES => {
                if r.n > 0.0 {
                    1.5
                } else {
                    -1.5
                }
            }
            then::HEAL => (1.0 - hp_ratio) * 4.0,
            then::HASTE => 0.4,
            then::WIN => 6.0,
            then::HURT => -4.0,
            then::LOSE => -20.0,
            then::UPGRADE => 0.6,
            _ => 0.0,
        };
    }
    v
}

pub fn think(game: &mut Game, dt: f32) {
    for p in 0..game.players.len() {
        let kind_ = game.players[p].bot;
        if kind_ == bot::HUMAN {
            continue;
        }
        if kind_ == bot::IDLE {
            game.players[p].input = Input::default();
            continue;
        }
        let Some(i) = game.idx(game.players[p].ent) else { continue };
        if !game.ents[i].alive {
            game.players[p].input = Input::default();
            continue;
        }
        let novice = kind_ == bot::NOVICE;
        if game.level.is_some() {
            grid_think(game, p, novice, dt);
            continue;
        }
        game.players[p].think -= dt;
        if game.players[p].think <= 0.0 {
            game.players[p].think = if novice { 0.7 } else { 0.25 };
            plan(game, p, i, novice);
        }
        act(game, p, i, novice);
    }
}

/// choose a goal position
fn plan(game: &mut Game, p: usize, i: usize, novice: bool) {
    let g = game.g.clone();
    let (x, y) = (game.ents[i].x, game.ents[i].y);
    let hp_ratio = game.ents[i].hp / game.ents[i].maxhp.max(1.0);
    let bank = game.players[p].bank;
    let team = game.ents[i].team;
    if novice && game.players[p].rng.chance(0.3) {
        let r = &mut game.players[p].rng;
        let gx = 1.5 + r.f() * (game.w as f32 - 3.0);
        let gy = 1.5 + r.f() * (game.h as f32 - 3.0);
        set_goal(game, p, x, y, gx, gy);
        return;
    }
    let mut best: Option<(f32, f32, f32)> = None; // (utility, gx, gy)
    let consider = |u: f32, gx: f32, gy: f32, best: &mut Option<(f32, f32, f32)>| {
        let d = hyp(gx - x, gy - y);
        let s = u / (1.0 + d * 0.15);
        if best.map(|b| s > b.0).unwrap_or(true) {
            *best = Some((s, gx, gy));
        }
    };
    let res0 = game.banks[bank].res[0];
    let build = g.abilities().iter().find(|a| a.kind == ab::BUILD).copied();
    let summon = g.abilities().iter().find(|a| a.kind == ab::SUMMON).copied();
    let wants_res = g.win == win::RESOURCE
        || build.map(|b| res0 < b.cost * 1.2).unwrap_or(false)
        || summon.map(|b| res0 < b.cost).unwrap_or(false)
        || g.lose_on_debt == 1;
    let fighter = g.abilities().iter().any(|a| matches!(a.kind, ab::SHOOT | ab::MELEE | ab::NOVA));
    let ranged = g.has_ab(ab::SHOOT);

    // the ball: get behind it, facing the goal we attack
    if let Some(bi) = game.ents.iter().position(|e| e.alive && e.kind == kind::BALL) {
        let (bx, by) = (game.ents[bi].x, game.ents[bi].y);
        let goal = game
            .ents
            .iter()
            .filter(|e| e.alive && e.arch >= 0 && g.archs[e.arch as usize].role == role::GOAL && e.team != team)
            .map(|e| (e.x, e.y))
            .next();
        if let Some((gx, gy)) = goal {
            let d = hyp(gx - bx, gy - by).max(0.01);
            let (ux, uy) = ((gx - bx) / d, (gy - by) / d);
            consider(9.0, bx - ux * 0.7, by - uy * 0.7, &mut best);
        }
    }
    // carrying something: bring it where a DELIVER rule pays for it
    let carry = game.players[p].carry;
    let carried = if carry != 0 { game.idx(carry).map(|c| game.ents[c].arch as i32).unwrap_or(-1) } else { -1 };
    if carried >= 0 {
        for e in game.ents.iter() {
            if !e.alive || e.arch < 0 || (g.mode != mode::COOP && e.team != team && e.team != crate::sim::WORLD) {
                continue;
            }
            let pays = g.rules().iter().any(|r| r.when == when::DELIVER && r.a == e.arch as u8 && (r.t as i32 == 255 || r.t as i32 == carried));
            if pays {
                consider(14.0, e.x, e.y, &mut best);
            }
        }
    }
    let last = game.players[p].last_touch;
    for e in game.ents.iter() {
        if !e.alive || e.arch < 0 || e.carrier != 0 {
            continue;
        }
        let a = e.arch as u8;
        let arch = &g.archs[a as usize];
        // something worth carrying (a delivery rule pays for it) while the hands are free
        if carry == 0 && g.rules().iter().any(|r| r.when == when::TOUCH && r.a == a && r.then == then::CARRY)
            && g.rules().iter().any(|r| r.when == when::DELIVER && (r.t as i32 == 255 || r.t as i32 == a as i32))
        {
            consider(6.0, e.x, e.y, &mut best);
        }
        // a point to claim that is not ours yet
        if g.rules().iter().any(|r| (r.when == when::TOUCH || r.when == when::HOLD) && r.a == a && r.then == then::CLAIM) {
            let mine = e.owner >= 0 && game.players.get(e.owner as usize).map(|o| o.bank == bank).unwrap_or(false);
            if !mine {
                consider(6.0, e.x, e.y, &mut best);
            } else {
                // defend: a rival closing in on our point is the most urgent thing on the map
                let threat = game.players.iter().any(|o| {
                    o.bank != bank && game.ents.iter().any(|a| a.id == o.ent && a.alive && (a.x - e.x).abs() + (a.y - e.y).abs() < 3.5)
                });
                // role split: only the teammate nearest to a threatened point defends it — the
                // others keep capturing (two defenders on one point lose the other points)
                let my_d = (e.x - x).abs() + (e.y - y).abs();
                let nearest = !game.players.iter().any(|o| {
                    o.bank == bank && o.ent != game.ents[i].id
                        && game.ents.iter().any(|a| a.id == o.ent && a.alive && (a.x - e.x).abs() + (a.y - e.y).abs() < my_d)
                });
                if threat && nearest {
                    consider(9.0, e.x, e.y, &mut best);
                }
            }
        }
        let mut tv = touch_value(&g, a, hp_ratio);
        // keep a combo going: the same kind again
        if tv > 0.0 && last == a as i8 && g.rules().iter().any(|r| r.when == when::CHAIN && r.a == a) {
            tv *= 1.8;
        } else if tv <= 0.0 && g.rules().iter().any(|r| r.when == when::CHAIN && r.a == a) {
            tv = 1.5;
        }
        if tv > 0.0 && e.kind != kind::BALL && e.team != team {
            consider(tv * 3.0, e.x, e.y, &mut best);
        }
        // capture points
        if g.rules().iter().any(|r| r.when == when::HOLD && r.a == a) {
            consider(6.0, e.x, e.y, &mut best);
        }
        if arch.role == role::RESOURCE && wants_res && g.has_ab(ab::HARVEST) {
            consider(5.0, e.x, e.y, &mut best);
        }
        if fighter && game.hostile_body(team, e) && arch.role != role::HAZARD {
            let mut u = 2.5;
            if g.win == win::KILL && g.win_a == a {
                u = 6.0;
            }
            if g.win == win::DESTROY && g.win_a == a {
                u = 5.0;
            }
            if arch.role == role::BOSS {
                u *= if hp_ratio > 0.5 { 1.2 } else { 0.5 };
            }
            if g.win == win::SURVIVE {
                u = 0.0;
            }
            // ranged fighters approach to a comfortable distance
            if ranged {
                let d = hyp(e.x - x, e.y - y).max(0.01);
                let keep = 3.5;
                consider(u, e.x - (e.x - x) / d * keep, e.y - (e.y - y) / d * keep, &mut best);
            } else {
                consider(u, e.x, e.y, &mut best);
            }
        }
    }
    // PvP: other avatars
    if g.mode != mode::COOP && fighter {
        for pl in game.players.iter() {
            if pl.team == team {
                continue;
            }
            if let Some(j) = game.ents.iter().position(|e| e.id == pl.ent && e.alive) {
                let e = &game.ents[j];
                consider(if g.win == win::LAST_STANDING { 4.0 } else { 1.5 }, e.x, e.y, &mut best);
            }
        }
    }
    // battle royale: stay in the zone
    if g.zone > 0.0 {
        let (cx, cy) = (game.w as f32 / 2.0, game.h as f32 / 2.0);
        if hyp(x - cx, y - cy) > game.zone_r * 0.8 {
            consider(30.0, cx, cy, &mut best);
        }
    }
    // builders build near home when they can afford it
    if let Some(b) = build {
        if res0 >= b.cost {
            let (sx, sy) = game.spawn_a;
            let r = &mut game.players[p].rng;
            consider(4.0 + (g.win == win::BUILD) as u8 as f32 * 4.0, sx + (r.f() - 0.5) * 8.0, sy - 2.0 - r.f() * 5.0, &mut best);
        }
    }
    let (gx, gy) = match best {
        Some((_, gx, gy)) => (gx, gy),
        None => {
            if g.win == win::SURVIVE {
                (game.w as f32 / 2.0, game.h as f32 / 2.0)
            } else {
                let r = &mut game.players[p].rng;
                (1.5 + r.f() * (game.w as f32 - 3.0), 1.5 + r.f() * (game.h as f32 - 3.0))
            }
        }
    };
    set_goal(game, p, x, y, gx, gy);
}

fn set_goal(game: &mut Game, p: usize, x: f32, y: f32, gx: f32, gy: f32) {
    let gx = gx.clamp(1.2, game.w as f32 - 1.2);
    let gy = gy.clamp(1.2, game.h as f32 - 1.2);
    game.players[p].goal_x = gx;
    game.players[p].goal_y = gy;
    let (wx, wy) = if game.los(x, y, gx, gy) { (gx, gy) } else { game.path_step(x, y, gx, gy) };
    game.players[p].way_x = wx;
    game.players[p].way_y = wy;
}

/// steer toward the waypoint, dodge danger, press abilities
fn act(game: &mut Game, p: usize, i: usize, novice: bool) {
    let g = game.g.clone();
    let g = &g;
    let (x, y) = (game.ents[i].x, game.ents[i].y);
    let team = game.ents[i].team;
    let hp_ratio = game.ents[i].hp / game.ents[i].maxhp.max(1.0);
    let (mut wx, mut wy) = (game.players[p].way_x, game.players[p].way_y);
    if hyp(wx - x, wy - y) < 0.3 {
        let (gx, gy) = (game.players[p].goal_x, game.players[p].goal_y);
        let s = if game.los(x, y, gx, gy) { (gx, gy) } else { game.path_step(x, y, gx, gy) };
        game.players[p].way_x = s.0;
        game.players[p].way_y = s.1;
        wx = s.0;
        wy = s.1;
    }
    let d = hyp(wx - x, wy - y);
    let (mut mx, mut my) = if d > 0.15 { ((wx - x) / d, (wy - y) / d) } else { (0.0, 0.0) };
    // repulsion from harmful things (skilled only) and from melee mobs when kiting
    let mut nearest_foe = 99.0f32;
    let mut foe_dir = (0.0f32, 0.0f32);
    for e in game.ents.iter() {
        if !e.alive || e.arch < 0 {
            continue;
        }
        let dx = x - e.x;
        let dy = y - e.y;
        let dd = hyp(dx, dy);
        let arch = &g.archs[e.arch as usize];
        let harmful = touch_value(g, e.arch as u8, hp_ratio) < 0.0 || arch.role == role::HAZARD;
        if harmful && dd < 2.2 && !novice {
            mx += dx / dd.max(0.1) * 1.4 / dd.max(0.4);
            my += dy / dd.max(0.1) * 1.4 / dd.max(0.4);
        }
        if game.hostile_body(team, e) && e.kind == kind::MOB && arch.role != role::HAZARD && dd < nearest_foe {
            nearest_foe = dd;
            foe_dir = (dx / dd.max(0.01), dy / dd.max(0.01));
        }
    }
    let ranged = g.has_ab(ab::SHOOT);
    if !novice && (g.win == win::SURVIVE || ranged) && nearest_foe < 2.0 {
        mx += foe_dir.0 * 1.2;
        my += foe_dir.1 * 1.2;
    }
    let l = hyp(mx, my);
    if l > 1.0 {
        mx /= l;
        my /= l;
    }
    // aim: the nearest hostile, or the attacked goal when near the ball
    let mut aim = game.ents[i].yaw;
    if let Some(j) = game.nearest_hostile(i, 9.0, true) {
        aim = (game.ents[j].x - x).atan2(game.ents[j].y - y);
    }
    let ball = game.ents.iter().position(|e| e.alive && e.kind == kind::BALL);
    let mut near_ball = false;
    if let Some(b) = ball {
        let (bx, by) = (game.ents[b].x, game.ents[b].y);
        if hyp(bx - x, by - y) < 1.4 {
            near_ball = true;
            if let Some(goal) = game
                .ents
                .iter()
                .find(|e| e.alive && e.arch >= 0 && g.archs[e.arch as usize].role == role::GOAL && e.team != team)
            {
                aim = (goal.x - x).atan2(goal.y - y);
            }
        }
    }
    if novice {
        let r = &mut game.players[p].rng;
        aim += (r.f() - 0.5) * 0.9;
        mx += (r.f() - 0.5) * 0.6;
        my += (r.f() - 0.5) * 0.6;
    }
    // abilities
    let mut a1 = false;
    let mut a2 = false;
    let bank = game.players[p].bank;
    for (k, ab_) in g.abilities().iter().enumerate() {
        if ab_.trig == trig::AUTO || game.players[p].ab_t[k] > 0.0 {
            continue;
        }
        let range = ab_.range;
        let want = match ab_.kind {
            ab::SHOOT => game.nearest_hostile(i, range, true).is_some(),
            ab::MELEE | ab::NOVA => game.nearest_hostile(i, range + 0.3, false).is_some(),
            ab::DASH => !novice && (nearest_foe < 1.2 && hp_ratio < 0.7 || d > 5.0),
            ab::HEAL => hp_ratio < 0.5 || game.players.iter().any(|pl| {
                pl.team == team
                    && game.ents.iter().any(|e| e.id == pl.ent && e.alive && e.hp < e.maxhp * 0.5 && hyp(e.x - x, e.y - y) < range)
            }),
            ab::BUILD => {
                // never bankrupt the colony: keep a reserve when debt loses the game
                game.banks[bank].res[0] >= ab_.cost + if g.lose_on_debt == 1 { 12.0 } else { 0.0 } && hyp(game.players[p].goal_x - x, game.players[p].goal_y - y) < 1.5
            }
            ab::KICK => near_ball,
            ab::SUMMON => game.banks[bank].res[0] >= ab_.cost * 1.1,
            ab::HARVEST => true,
            _ => false,
        };
        if !want {
            continue;
        }
        if novice && (ab_.trig == trig::A2 || game.players[p].rng.chance(0.5)) {
            continue;
        }
        if ab_.trig == trig::A1 {
            a1 = true;
        } else {
            a2 = true;
        }
    }
    // A2 is edge-triggered: release on alternate ticks so the bot can press again
    let prev = game.players[p].prev_a2;
    game.players[p].input = Input { mx, my, a1, a2: a2 && !prev, aim, has_aim: true };
}

/// grid puzzles: the skilled bot executes the solver's plan (re-planning when it diverges);
/// the novice mostly wanders and only sometimes takes the right step
fn grid_think(game: &mut Game, p: usize, novice: bool, dt: f32) {
    let dir_input = |d: u8| {
        let (dx, dy) = crate::grid::DIRS[d as usize];
        Input { mx: dx as f32, my: dy as f32, a1: false, a2: false, aim: 0.0, has_aim: false }
    };
    game.players[p].think -= dt;
    if novice {
        if game.players[p].think > 0.0 {
            return;
        }
        game.players[p].think = 0.5;
        // a novice follows the obvious line until the first mistake, then wanders (no solver)
        let follow = game.players[p].rng.chance(0.25);
        if follow && game.players[p].plan_ok {
            let pl = &game.players[p];
            if pl.plan_i < pl.plan.len() {
                let d = pl.plan[pl.plan_i];
                game.players[p].input = dir_input(d);
                return;
            }
        }
        let d = game.players[p].rng.below(4) as u8;
        game.players[p].plan_ok = false;
        game.players[p].input = dir_input(d);
        return;
    }
    let need = !game.players[p].plan_ok || game.players[p].plan_i >= game.players[p].plan.len();
    if need && game.covered() < game.target_cells.len() {
        if game.players[p].think > 0.0 {
            game.players[p].input = Input::default();
            return;
        }
        game.players[p].think = 0.25;
        game.grid_replan(p);
    }
    let pl = &game.players[p];
    game.players[p].input = if pl.plan_i < pl.plan.len() { dir_input(pl.plan[pl.plan_i]) } else { Input::default() };
}
