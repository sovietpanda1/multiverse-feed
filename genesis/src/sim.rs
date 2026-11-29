//! ============================================================================
//!  The Genesis VM — runs ANY genome. There is no per-genre game code here:
//!  entities, abilities, rules and win conditions all come from the genome.
//!
//!  • deterministic: all randomness from the state's own PRNG
//!  • fixed step (the caller picks dt; playtests use 1/15 s, live play 1/30 s)
//!  • continuous movement, circle-vs-grid collision with wall sliding
//!  • banks: who owns score/resources — coop: one shared bank; FFA: one per
//!    player; teams: one per team
//! ============================================================================
use crate::genome::*;
use crate::rng::Rng;

pub const WORLD: u8 = 9;
pub const MAX_ENTS: usize = 140;
pub const MAX_PLAYERS: usize = 10;

pub mod kind {
    pub const AVATAR: u8 = 0;
    pub const MOB: u8 = 1;
    pub const PROJ: u8 = 2;
    pub const PICKUP: u8 = 3;
    pub const PROP: u8 = 4;
    pub const UNIT: u8 = 5;
    pub const BUILDING: u8 = 6;
    pub const BALL: u8 = 7;
}

pub mod ev {
    pub const ANIM: f32 = 0.0;
    pub const FX: f32 = 1.0;
    pub const DMG: f32 = 2.0;
    pub const BANNER: f32 = 3.0;
    pub const LOG: f32 = 4.0;
    // anim codes
    pub const A_ATTACK: f32 = 0.0;
    pub const A_CAST: f32 = 1.0;
    pub const A_HIT: f32 = 2.0;
    pub const A_DEATH: f32 = 3.0;
    pub const A_CHEER: f32 = 4.0;
    pub const A_USE: f32 = 5.0;
    pub const A_DODGE: f32 = 6.0;
    // sounds
    pub const S_HIT: f32 = 0.0;
    pub const S_SHOOT: f32 = 1.0;
    pub const S_PICKUP: f32 = 2.0;
    pub const S_EXPLODE: f32 = 3.0;
    pub const S_BUILD: f32 = 4.0;
    pub const S_HEAL: f32 = 5.0;
    pub const S_GOAL: f32 = 6.0;
    pub const S_COIN: f32 = 7.0;
    // banners
    pub const B_WAVE: f32 = 0.0;
    pub const B_GOAL: f32 = 1.0;
    pub const B_BOSS: f32 = 2.0;
    pub const B_WIN: f32 = 3.0;
    pub const B_LOSE: f32 = 4.0;
    pub const B_ZONE: f32 = 5.0;
    // logs
    pub const L_FELL: f32 = 0.0;
    pub const L_BUILT: f32 = 1.0;
    pub const L_RULE: f32 = 2.0;
    pub const L_PICK: f32 = 3.0;
    pub const L_SLAIN: f32 = 4.0;
    pub const L_CLAIM: f32 = 5.0;
    pub const L_CARRY: f32 = 6.0;
    pub const L_DELIVER: f32 = 7.0;
}

pub mod bot {
    pub const HUMAN: u8 = 0;
    pub const SKILLED: u8 = 1;
    pub const NOVICE: u8 = 2;
    pub const IDLE: u8 = 3;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Input {
    pub mx: f32,
    pub my: f32,
    pub a1: bool,
    pub a2: bool,
    pub aim: f32,
    pub has_aim: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Mul {
    pub hp: f32,
    pub dmg: f32,
    pub speed: f32,
    pub rate: f32,
    pub crit: f32,
    pub armor: f32,
    pub res: f32,
    pub reach: f32,
}
impl Default for Mul {
    fn default() -> Self {
        Mul { hp: 1.0, dmg: 1.0, speed: 1.0, rate: 1.0, crit: 0.05, armor: 0.0, res: 1.0, reach: 1.0 }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Ent {
    pub id: u32,
    pub kind: u8,
    pub arch: i8,
    pub look: u8,
    pub team: u8,
    pub owner: i8,
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub yaw: f32,
    pub r: f32,
    pub hp: f32,
    pub maxhp: f32,
    pub speed: f32,
    pub dmg: f32,
    pub cd: f32,
    pub fire: f32,
    pub t: f32,
    pub inv: f32,
    pub dash: f32,
    pub touch: f32,
    pub hx: f32,
    pub hy: f32,
    pub wx: f32,
    pub wy: f32,
    pub think: f32,
    pub level: f32,
    pub scale: f32,
    pub alive: bool,
    pub gone: bool,
    pub awake: bool,
    pub killer: i8,
    /// carrying player index + 1 (0 = on the ground)
    pub carrier: i8,
}

#[derive(Clone, Debug)]
pub struct Player {
    pub ent: u32,
    pub team: u8,
    pub bank: usize,
    pub bot: u8,
    pub input: Input,
    pub prev_a2: bool,
    pub ab_t: [f32; MAX_AB],
    pub score: f32,
    pub haste: f32,
    pub dead_t: f32,
    pub out: bool,
    pub mul: Mul,
    pub think: f32,
    pub goal_x: f32,
    pub goal_y: f32,
    pub way_x: f32,
    pub way_y: f32,
    pub rng: Rng,
    pub min_hp: f32,
    pub kills: f32,
    /// entity id being carried (0 = hands free)
    pub carry: u32,
    pub last_touch: i8,
    pub last_touch_t: f32,
    pub chain: f32,
    /// grid mode: seconds until the next step; the current cell; the bot's solution plan
    pub step_t: f32,
    pub cell: u16,
    pub plan: Vec<u8>,
    pub plan_i: usize,
    pub plan_ok: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Bank {
    pub score: f32,
    pub res: [f32; MAX_RES],
    pub kills: [f32; MAX_ARCH],
    pub built: f32,
    pub lost: bool,
    pub hold: [f32; MAX_RULE],
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Metrics {
    pub hits: u32,
    pub kills: u32,
    pub picks: u32,
    pub builds: u32,
    pub rules: u32,
    pub deaths0: u32,
    pub min_hp0: f32,
    pub lead_changes: u32,
}

pub struct Game {
    pub g: Genome,
    pub rng: Rng,
    pub seed: u32,
    pub t: f32,
    pub w: usize,
    pub h: usize,
    pub map: Vec<u8>,
    pub spawn_a: (f32, f32),
    pub spawn_b: (f32, f32),
    pub ents: Vec<Ent>,
    pub next_id: u32,
    pub players: Vec<Player>,
    pub banks: Vec<Bank>,
    arch_t: [f32; MAX_ARCH],
    pub arch_wave: [f32; MAX_ARCH],
    pub arch_spawned: [f32; MAX_ARCH],
    rule_t: [f32; MAX_RULE],
    pub over: bool,
    pub winner: i8,
    pub events: Vec<[f32; 5]>,
    pub record: bool,
    pub m: Metrics,
    flow: Vec<u16>,
    flow_t: f32,
    q: Vec<u16>,
    dist: Vec<i16>,
    last_kicker: i8,
    pub zone_r: f32,
    leader: i32,
    /// multiplier on the next applied rule's n (combo chains)
    apply_scale: f32,
    /// grid puzzle: the generated level, live crate entities, target cells, undo stack
    pub level: Option<crate::grid::Level>,
    pub crate_ids: Vec<u32>,
    pub target_cells: Vec<u16>,
    undo: Vec<(usize, u16, i32, u16)>,
}

#[inline]
fn hyp(x: f32, y: f32) -> f32 {
    (x * x + y * y).sqrt()
}

impl Game {
    // ================================================================ construction
    pub fn new(g: &Genome, seed: u32, humans: &[Mul], bots: &[u8]) -> Game {
        // grid puzzles: the level is part of the generated game (same for playtests, play, replay)
        let level = if g.grid == 1 {
            let n = g.find_arch(role::CRATE).map(|a| g.archs[a as usize].init.round() as usize).unwrap_or(2);
            Some(crate::grid::level_for(g.id, g.w as usize, g.h as usize, n, g.difficulty))
        } else {
            None
        };
        let w = level.as_ref().map(|l| l.w).unwrap_or(g.w as usize);
        let h = level.as_ref().map(|l| l.h).unwrap_or(g.h as usize);
        let mut game = Game {
            g: g.clone(),
            rng: Rng::new(seed ^ 0x9e37_79b9),
            seed,
            t: 0.0,
            w,
            h,
            map: vec![0; w * h],
            spawn_a: (w as f32 / 2.0, h as f32 - 2.5),
            spawn_b: (w as f32 / 2.0, 2.5),
            ents: Vec::with_capacity(MAX_ENTS),
            next_id: 1,
            players: Vec::new(),
            banks: Vec::new(),
            arch_t: [0.0; MAX_ARCH],
            arch_wave: [0.0; MAX_ARCH],
            arch_spawned: [0.0; MAX_ARCH],
            rule_t: [0.0; MAX_RULE],
            over: false,
            winner: -1,
            events: Vec::new(),
            record: true,
            m: Metrics { min_hp0: 1.0, ..Default::default() },
            flow: vec![u16::MAX; w * h],
            flow_t: 0.0,
            q: vec![0; w * h],
            dist: vec![-1; w * h],
            last_kicker: -1,
            zone_r: 0.0,
            leader: -1,
            apply_scale: 1.0,
            level: None,
            crate_ids: Vec::new(),
            target_cells: Vec::new(),
            undo: Vec::new(),
        };
        // party scaling: hostile archetypes get tougher with every extra co-op hero
        if g.mode == mode::COOP && g.seats > 1 {
            let k = 1.0 + 0.45 * (g.seats as f32 - 1.0);
            for a in game.g.archs.iter_mut() {
                if matches!(a.role, role::FOE | role::BOSS | role::LAIR) {
                    a.hp = (a.hp * k).round();
                }
            }
        }
        if level.is_none() {
            game.gen_map();
        }
        if let Some(l) = &level {
            game.map = l.walls.clone();
            let c = |c: u16| ((c as usize % w) as f32 + 0.5, (c as usize / w) as f32 + 0.5);
            game.spawn_a = c(l.player);
            game.spawn_b = c(l.player);
            game.target_cells = l.targets.clone();
            game.level = level.clone();
        }
        let seats = (g.seats as usize).clamp(1, MAX_PLAYERS);
        let n_banks = match g.mode {
            mode::FFA => seats,
            mode::TEAMS => 2,
            _ => 1,
        };
        for _ in 0..n_banks {
            game.banks.push(Bank { res: [g.res_start, 0.0, 0.0], ..Default::default() });
        }
        for i in 0..seats {
            let (bot_kind, mul) = if i < humans.len() {
                (bot::HUMAN, humans[i])
            } else {
                (*bots.get(i - humans.len()).unwrap_or(&bot::SKILLED), Mul::default())
            };
            game.add_player(i, bot_kind, mul);
        }
        // archetype initial populations (crates and targets come from the level)
        for a in 0..g.n_arch as usize {
            let arch = g.archs[a];
            if game.level.is_some() && matches!(arch.role, role::CRATE | role::TARGET) {
                continue;
            }
            for _ in 0..arch.init.round() as usize {
                game.spawn_arch(a, None);
            }
            game.arch_t[a] = if arch.every > 0.0 { arch.every * 0.6 } else { 0.0 };
        }
        for r in 0..g.n_rule as usize {
            game.rule_t[r] = g.rules[r].t;
        }
        if g.zone > 0.0 {
            game.zone_r = hyp(w as f32, h as f32) / 2.0;
        }
        game.place_puzzle();
        game.refresh_flow();
        game
    }

    // ================================================================ grid puzzles
    fn cell_center(&self, c: u16) -> (f32, f32) {
        ((c as usize % self.w) as f32 + 0.5, (c as usize / self.w) as f32 + 0.5)
    }

    fn place_puzzle(&mut self) {
        let Some(l) = self.level.clone() else { return };
        let ta = self.g.find_arch(role::TARGET);
        let ca = self.g.find_arch(role::CRATE);
        for &t in &l.targets {
            let (x, y) = self.cell_center(t);
            let look_ = ta.map(|a| self.g.archs[a as usize].look).unwrap_or(look::GEM);
            self.spawn(Ent { kind: kind::PROP, arch: ta.map(|a| a as i8).unwrap_or(-1), look: look_, team: WORLD, owner: -2, x, y, wx: x, wy: y, r: 0.3, hp: 1.0, scale: 0.8, level: 0.0, killer: -1, ..Default::default() });
        }
        for &c in &l.crates {
            let (x, y) = self.cell_center(c);
            let look_ = ca.map(|a| self.g.archs[a as usize].look).unwrap_or(look::CRATE);
            let id = self.spawn(Ent { kind: kind::PROP, arch: ca.map(|a| a as i8).unwrap_or(-1), look: look_, team: WORLD, owner: -2, x, y, wx: x, wy: y, r: 0.42, hp: 1.0, scale: 1.0, killer: -1, ..Default::default() });
            self.crate_ids.push(id);
            self.map[c as usize] = 3;
        }
        for p in 0..self.players.len() {
            self.players[p].cell = l.player;
            self.players[p].plan = l.plan.clone();
            self.players[p].plan_i = 0;
            self.players[p].plan_ok = true;
            if let Some(i) = self.idx(self.players[p].ent) {
                let (x, y) = self.cell_center(l.player);
                let e = &mut self.ents[i];
                e.x = x;
                e.y = y;
                e.wx = x;
                e.wy = y;
            }
        }
    }

    /// crate cells in entity order
    pub fn crate_cells(&self) -> Vec<u16> {
        self.crate_ids
            .iter()
            .filter_map(|&id| self.idx(id))
            .map(|i| (self.ents[i].wy as usize * self.w + self.ents[i].wx as usize) as u16)
            .collect()
    }

    pub fn covered(&self) -> usize {
        let cs = self.crate_cells();
        self.target_cells.iter().filter(|t| cs.contains(t)).count()
    }

    /// one grid step for player p in direction d; returns true if they moved
    fn grid_move(&mut self, p: usize, i: usize, d: u8) -> bool {
        let w = self.w;
        let (dx, dy) = crate::grid::DIRS[d as usize];
        let from = self.players[p].cell;
        let to = (from as i32 + dx + dy * w as i32) as u16;
        if self.map[to as usize] == 1 || self.map[to as usize] == 2 {
            return false;
        }
        let mut pushed: i32 = -1;
        let mut crate_from = 0u16;
        if self.map[to as usize] == 3 {
            let beyond = (to as i32 + dx + dy * w as i32) as u16;
            if self.map[beyond as usize] != 0 {
                return false; // wall or another crate behind it
            }
            let Some(k) = self.crate_ids.iter().position(|&id| self.idx(id).map(|j| (self.ents[j].wy as usize * w + self.ents[j].wx as usize) as u16 == to).unwrap_or(false)) else { return false };
            let j = self.idx(self.crate_ids[k]).unwrap();
            let (bx, by) = self.cell_center(beyond);
            self.ents[j].wx = bx;
            self.ents[j].wy = by;
            self.map[to as usize] = 0;
            self.map[beyond as usize] = 3;
            pushed = k as i32;
            crate_from = to;
            let on = self.target_cells.contains(&beyond);
            self.emit([ev::FX, if on { 1.0 } else { 0.0 }, bx, by, if on { ev::S_COIN } else { ev::S_BUILD }]);
            self.m.picks += 1;
        }
        let (x, y) = self.cell_center(to);
        self.ents[i].wx = x;
        self.ents[i].wy = y;
        self.ents[i].yaw = (dx as f32).atan2(dy as f32);
        self.players[p].cell = to;
        self.undo.push((p, from, pushed, crate_from));
        if self.undo.len() > 400 {
            self.undo.remove(0);
        }
        true
    }

    fn grid_undo(&mut self, p: usize) -> bool {
        let Some(pos) = self.undo.iter().rposition(|u| u.0 == p) else { return false };
        let (_, from, pushed, crate_from) = self.undo.remove(pos);
        if pushed >= 0 {
            if let Some(j) = self.idx(self.crate_ids[pushed as usize]) {
                let now = (self.ents[j].wy as usize * self.w + self.ents[j].wx as usize) as u16;
                self.map[now as usize] = 0;
                self.map[crate_from as usize] = 3;
                let (x, y) = self.cell_center(crate_from);
                self.ents[j].wx = x;
                self.ents[j].wy = y;
            }
        }
        if let Some(i) = self.idx(self.players[p].ent) {
            let (x, y) = self.cell_center(from);
            self.ents[i].wx = x;
            self.ents[i].wy = y;
        }
        self.players[p].cell = from;
        self.players[p].plan_ok = false;
        true
    }

    /// grid movement: a step every 0.15 s along the dominant stick axis; entities glide to their cell
    fn grid_player(&mut self, p: usize, i: usize, dt: f32) {
        let inp = self.players[p].input;
        self.players[p].step_t -= dt;
        if self.players[p].step_t <= 0.0 {
            let (ax, ay) = (inp.mx.abs(), inp.my.abs());
            let d = if ax.max(ay) < 0.45 {
                None
            } else if ax > ay {
                Some(if inp.mx > 0.0 { 1u8 } else { 3 })
            } else {
                Some(if inp.my > 0.0 { 2u8 } else { 0 })
            };
            if let Some(d) = d {
                let moved = self.grid_move(p, i, d);
                self.players[p].step_t = if moved { 0.15 } else { 0.08 };
                // the bot's plan advances only when the planned step actually happened
                let pl = &mut self.players[p];
                if pl.plan_ok && pl.plan_i < pl.plan.len() {
                    if moved && pl.plan[pl.plan_i] == d {
                        pl.plan_i += 1;
                    } else {
                        pl.plan_ok = false;
                    }
                }
            }
        }
    }

    fn grid_glide(&mut self, dt: f32) {
        let k = (dt / 0.15).min(1.0);
        for e in self.ents.iter_mut() {
            if !e.alive || !(e.kind == kind::AVATAR || (e.kind == kind::PROP && e.r > 0.4)) {
                continue;
            }
            e.x += (e.wx - e.x) * (k * 1.6).min(1.0);
            e.y += (e.wy - e.y) * (k * 1.6).min(1.0);
            if (e.wx - e.x).abs() < 0.02 {
                e.x = e.wx;
            }
            if (e.wy - e.y).abs() < 0.02 {
                e.y = e.wy;
            }
        }
    }

    /// the bot re-plans from the current position (after an undo, a block or a novice detour)
    pub fn grid_replan(&mut self, p: usize) {
        let Some(l) = &self.level else { return };
        let (w, h) = (l.w, l.h);
        let walls = l.walls.clone();
        let targets = l.targets.clone();
        let crates = self.crate_cells();
        let cell = self.players[p].cell;
        let plan = crate::grid::solve(w, h, &walls, &targets, &crates, cell, 30_000).map(|x| x.0).unwrap_or_default();
        let pl = &mut self.players[p];
        pl.plan = plan;
        pl.plan_i = 0;
        pl.plan_ok = true;
    }

    fn add_player(&mut self, i: usize, bot_kind: u8, mul: Mul) {
        let g = self.g.clone();
        let (team, bank) = match g.mode {
            mode::FFA => (i as u8, i),
            mode::TEAMS => ((i % 2) as u8, i % 2),
            _ => (0u8, 0usize),
        };
        let spot = self.player_spawn(team, i);
        let hp = g.hp * mul.hp;
        let id = self.spawn(Ent {
            kind: kind::AVATAR,
            arch: -1,
            look: (g.look + i as u8) % 4,
            team,
            owner: i as i8,
            x: spot.0,
            y: spot.1,
            r: 0.34,
            hp,
            maxhp: hp,
            speed: g.speed * mul.speed,
            scale: 1.0,
            ..Default::default()
        });
        self.players.push(Player {
            ent: id,
            team,
            bank,
            bot: bot_kind,
            input: Input::default(),
            prev_a2: false,
            ab_t: [0.0; MAX_AB],
            score: 0.0,
            haste: 0.0,
            dead_t: 0.0,
            out: false,
            mul,
            think: 0.0,
            goal_x: spot.0,
            goal_y: spot.1,
            way_x: spot.0,
            way_y: spot.1,
            rng: Rng::new(self.seed.wrapping_mul(31).wrapping_add(i as u32 * 7919)),
            min_hp: 1.0,
            kills: 0.0,
            carry: 0,
            last_touch: -1,
            last_touch_t: -99.0,
            chain: 0.0,
            step_t: 0.0,
            cell: 0,
            plan: Vec::new(),
            plan_i: 0,
            plan_ok: false,
        });
    }

    fn player_spawn(&mut self, team: u8, i: usize) -> (f32, f32) {
        match self.g.mode {
            mode::FFA => {
                // spread around the map
                let a = i as f32 * 2.399;
                let c = (self.w as f32 / 2.0, self.h as f32 / 2.0);
                let rr = (self.w.min(self.h) as f32) * 0.36;
                self.free_spot(c.0 + a.cos() * rr, c.1 + a.sin() * rr, 3.0)
            }
            mode::TEAMS => {
                let s = if team == 0 { self.spawn_a } else { self.spawn_b };
                self.free_spot(s.0 + (i as f32 - 1.5) * 0.9, s.1, 2.0)
            }
            _ => {
                let s = self.spawn_a;
                self.free_spot(s.0 + (i as f32 - 1.5) * 0.9, s.1, 2.0)
            }
        }
    }

    // ================================================================ map
    fn gen_map(&mut self) {
        let (w, h) = (self.w, self.h);
        let mut r = Rng::new(self.seed ^ 0x51ed_270b);
        let g = self.g.clone();
        let set = |m: &mut Vec<u8>, x: usize, y: usize, v: u8| {
            if x < w && y < h {
                m[y * w + x] = v
            }
        };
        match g.layout {
            layout::ROOMS => {
                self.map.iter_mut().for_each(|c| *c = 1);
                // rooms on a jittered 2×3 grid, chained by L-corridors
                let cols = 2;
                let rows = 3;
                let mut centers: Vec<(usize, usize)> = Vec::new();
                for ry in 0..rows {
                    for cx in 0..cols {
                        let cw = (w - 2) / cols;
                        let ch = (h - 2) / rows;
                        let rw = 3 + r.below(cw.saturating_sub(3).max(1) as u32) as usize;
                        let rh = 3 + r.below(ch.saturating_sub(3).max(1) as u32) as usize;
                        let x0 = 1 + cx * cw + r.below(cw.saturating_sub(rw).max(1) as u32) as usize;
                        let y0 = 1 + ry * ch + r.below(ch.saturating_sub(rh).max(1) as u32) as usize;
                        for y in y0..(y0 + rh).min(h - 1) {
                            for x in x0..(x0 + rw).min(w - 1) {
                                set(&mut self.map, x, y, 0);
                            }
                        }
                        centers.push((x0 + rw / 2, y0 + rh / 2));
                    }
                }
                // snake order so the path runs bottom→top
                let order = [4usize, 5, 3, 2, 0, 1];
                for k in 0..order.len() - 1 {
                    let (ax, ay) = centers[order[k]];
                    let (bx, by) = centers[order[k + 1]];
                    let (mut x, mut y) = (ax, ay);
                    while x != bx {
                        set(&mut self.map, x, y, 0);
                        set(&mut self.map, x, y + 1, 0);
                        x = if bx > x { x + 1 } else { x - 1 };
                    }
                    while y != by {
                        set(&mut self.map, x, y, 0);
                        set(&mut self.map, x + 1, y, 0);
                        y = if by > y { y + 1 } else { y - 1 };
                    }
                }
                let a = centers[4];
                let b = centers[1];
                self.spawn_a = (a.0 as f32 + 0.5, a.1 as f32 + 0.5);
                self.spawn_b = (b.0 as f32 + 0.5, b.1 as f32 + 0.5);
            }
            layout::LANES => {
                self.border();
                // two horizontal walls with gaps → three lanes
                for k in 1..3 {
                    let y = h * k / 3;
                    for x in 1..w - 1 {
                        set(&mut self.map, x, y, 1);
                    }
                    for _ in 0..2 {
                        let gx = 2 + r.below((w - 4) as u32) as usize;
                        set(&mut self.map, gx, y, 0);
                        set(&mut self.map, gx + 1, y, 0);
                    }
                    set(&mut self.map, 1, y, 0);
                    set(&mut self.map, w - 2, y, 0);
                }
            }
            _ => {
                self.border();
                let n = ((w * h) as f32 * g.density) as usize;
                let cluster = g.layout == layout::SCATTER;
                for _ in 0..n {
                    let x = 2 + r.below((w - 4) as u32) as usize;
                    let y = 2 + r.below((h - 4) as u32) as usize;
                    set(&mut self.map, x, y, 1);
                    if cluster && r.chance(0.6) {
                        let (dx, dy) = if r.chance(0.5) { (1, 0) } else { (0, 1) };
                        set(&mut self.map, x + dx, y + dy, 1);
                    }
                }
            }
        }
        // keep spawns and the centre open
        for &(sx, sy) in &[self.spawn_a, self.spawn_b, (w as f32 / 2.0, h as f32 / 2.0)] {
            let (cx, cy) = (sx as i32, sy as i32);
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (x, y) = (cx + dx, cy + dy);
                    if x > 0 && y > 0 && (x as usize) < w - 1 && (y as usize) < h - 1 {
                        self.map[y as usize * w + x as usize] = 0;
                    }
                }
            }
        }
        self.connect();
    }

    fn border(&mut self) {
        let (w, h) = (self.w, self.h);
        for x in 0..w {
            self.map[x] = 1;
            self.map[(h - 1) * w + x] = 1;
        }
        for y in 0..h {
            self.map[y * w] = 1;
            self.map[y * w + w - 1] = 1;
        }
    }

    /// every open cell must be reachable from spawn A: carve isolated pockets toward it
    fn connect(&mut self) {
        let (w, h) = (self.w, self.h);
        for _ in 0..8 {
            let start = (self.spawn_a.1 as usize) * w + self.spawn_a.0 as usize;
            let mut seen = vec![false; w * h];
            let mut q = vec![start];
            seen[start] = true;
            let mut i = 0;
            while i < q.len() {
                let c = q[i];
                i += 1;
                let (x, y) = (c % w, c / w);
                for (dx, dy) in [(1i32, 0i32), (-1, 0), (0, 1), (0, -1)] {
                    let nx = x as i32 + dx;
                    let ny = y as i32 + dy;
                    if nx < 0 || ny < 0 || nx as usize >= w || ny as usize >= h {
                        continue;
                    }
                    let j = ny as usize * w + nx as usize;
                    if !seen[j] && self.map[j] == 0 {
                        seen[j] = true;
                        q.push(j);
                    }
                }
            }
            let lone = (0..w * h).find(|&c| self.map[c] == 0 && !seen[c]);
            let Some(c) = lone else { return };
            // straight carve from the pocket to spawn A
            let (mut x, mut y) = (c % w, c / w);
            let (tx, ty) = (self.spawn_a.0 as usize, self.spawn_a.1 as usize);
            while x != tx || y != ty {
                if x != tx {
                    x = if tx > x { x + 1 } else { x - 1 };
                } else {
                    y = if ty > y { y + 1 } else { y - 1 };
                }
                if x > 0 && y > 0 && x < w - 1 && y < h - 1 {
                    self.map[y * w + x] = 0;
                }
            }
        }
    }

    #[inline]
    pub fn solid(&self, x: f32, y: f32) -> bool {
        if x < 0.0 || y < 0.0 {
            return true;
        }
        let (cx, cy) = (x as usize, y as usize);
        cx >= self.w || cy >= self.h || self.map[cy * self.w + cx] != 0
    }

    #[inline]
    fn overlaps(&self, x: f32, y: f32, r: f32) -> bool {
        self.solid(x - r, y - r) || self.solid(x + r, y - r) || self.solid(x - r, y + r) || self.solid(x + r, y + r)
    }

    pub fn free_spot(&mut self, x: f32, y: f32, spread: f32) -> (f32, f32) {
        for i in 0..120 {
            let s = (spread + i as f32 * 0.08).min(12.0);
            let px = x + (self.rng.f() - 0.5) * s;
            let py = y + (self.rng.f() - 0.5) * s;
            if self.overlaps(px, py, 0.36) {
                continue;
            }
            return (px, py);
        }
        for i in 0..self.w * self.h {
            if self.map[i] == 0 {
                return ((i % self.w) as f32 + 0.5, (i / self.w) as f32 + 0.5);
            }
        }
        (self.w as f32 / 2.0, self.h as f32 / 2.0)
    }

    pub fn los(&self, ax: f32, ay: f32, bx: f32, by: f32) -> bool {
        let d = hyp(bx - ax, by - ay);
        let steps = (d * 2.5).ceil() as i32;
        for i in 1..steps {
            let t = i as f32 / steps as f32;
            if self.solid(ax + (bx - ax) * t, ay + (by - ay) * t) {
                return false;
            }
        }
        true
    }

    // ================================================================ entities
    pub fn spawn(&mut self, mut e: Ent) -> u32 {
        if self.ents.len() >= MAX_ENTS {
            // reuse a finished slot
            if let Some(i) = self.ents.iter().position(|x| x.gone) {
                self.ents.swap_remove(i);
            } else {
                return 0;
            }
        }
        e.id = self.next_id;
        self.next_id += 1;
        e.alive = true;
        if e.maxhp <= 0.0 {
            e.maxhp = e.hp;
        }
        if e.scale == 0.0 {
            e.scale = 1.0;
        }
        self.ents.push(e);
        self.next_id - 1
    }

    #[inline]
    pub fn idx(&self, id: u32) -> Option<usize> {
        self.ents.iter().position(|e| e.id == id)
    }

    pub fn count_arch(&self, a: usize) -> usize {
        self.ents.iter().filter(|e| e.alive && e.arch == a as i8).count()
    }

    fn arch_kind(r: u8) -> u8 {
        match r {
            role::FOE | role::BOSS | role::HAZARD => kind::MOB,
            role::PICKUP => kind::PICKUP,
            role::RESOURCE => kind::PROP,
            role::STRUCTURE | role::GOAL | role::LAIR => kind::BUILDING,
            role::ALLY => kind::UNIT,
            role::BALL => kind::BALL,
            _ => kind::PROP,
        }
    }

    fn arch_place(&mut self, a: usize) -> (f32, f32) {
        let arch = self.g.archs[a];
        let (w, h) = (self.w as f32, self.h as f32);
        if arch.role == role::GOAL && (arch.place == place::FAR || arch.place == place::NEAR) {
            // goals sit on the end lines, behind each team
            let y = if arch.place == place::FAR { 1.5 } else { h - 1.5 };
            return (w / 2.0, y);
        }
        match arch.place {
            place::EDGE => {
                let e = self.rng.below(4);
                let t = 1.5 + self.rng.f() * (w.min(h) - 3.0);
                let p = match e {
                    0 => (t, 1.5),
                    1 => (w - 1.5, t),
                    2 => (t, h - 1.5),
                    _ => (1.5, t),
                };
                self.free_spot(p.0, p.1, 2.0)
            }
            place::CENTER => self.free_spot(w / 2.0, h / 2.0, 3.0),
            place::FAR => {
                let s = self.spawn_b;
                self.free_spot(s.0, s.1, 3.0)
            }
            place::NEAR => {
                let s = self.spawn_a;
                self.free_spot(s.0, s.1 - 1.5, 3.0)
            }
            _ => {
                // random, but not on top of the players
                for _ in 0..40 {
                    let rx = 1.5 + self.rng.f() * (w - 3.0);
                    let ry = 1.5 + self.rng.f() * (h - 3.0);
                    let p = self.free_spot(rx, ry, 1.0);
                    let near = self.players.iter().any(|pl| {
                        self.idx(pl.ent).map(|i| hyp(self.ents[i].x - p.0, self.ents[i].y - p.1) < 3.5).unwrap_or(false)
                    });
                    if !near {
                        return p;
                    }
                }
                self.free_spot(w / 2.0, h / 2.0, w)
            }
        }
    }

    /// spawn one entity of archetype `a` (at its placement rule, or near `at`)
    pub fn spawn_arch(&mut self, a: usize, at: Option<(f32, f32)>) -> u32 {
        let arch = self.g.archs[a];
        if arch.cap > 0.0 && self.count_arch(a) as f32 >= arch.cap {
            return 0;
        }
        let p = match at {
            Some((x, y)) => self.free_spot(x, y, 1.6),
            None => self.arch_place(a),
        };
        let k = Self::arch_kind(arch.role);
        let mut team = WORLD;
        let mut owner = -1i8;
        if arch.role == role::ALLY || arch.role == role::STRUCTURE {
            team = 0;
        }
        if arch.role == role::GOAL {
            // the goal a team defends: NEAR = team 0's, FAR = team 1's
            team = if self.g.mode == mode::COOP { WORLD } else if arch.place == place::NEAR { 0 } else { 1 };
        }
        if arch.role == role::PICKUP || arch.role == role::RESOURCE || arch.role == role::BALL {
            team = WORLD;
            owner = -2;
        }
        let scale = match arch.role {
            role::BOSS => 1.7,
            role::LAIR => 1.5,
            _ => (arch.radius / 0.34).clamp(0.7, 1.4),
        };
        let fire0 = arch.fire_cd * self.rng.f();
        let yaw0 = self.rng.f() * 6.283;
        let id = self.spawn(Ent {
            kind: k,
            arch: a as i8,
            look: arch.look,
            team,
            owner,
            x: p.0,
            y: p.1,
            hx: p.0,
            hy: p.1,
            wx: p.0,
            wy: p.1,
            r: arch.radius,
            hp: arch.hp,
            maxhp: arch.hp,
            speed: arch.speed,
            dmg: arch.dmg,
            fire: fire0,
            level: 1.0,
            scale,
            yaw: yaw0,
            awake: arch.behav != behav::GUARD,
            killer: -1,
            ..Default::default()
        });
        if id != 0 {
            self.arch_spawned[a] += 1.0;
            if arch.role == role::BOSS && self.t > 0.5 {
                self.emit([ev::BANNER, ev::B_BOSS, a as f32, 0.0, 0.0]);
            }
            if arch.role == role::STRUCTURE || arch.role == role::LAIR || arch.role == role::GOAL {
                self.block_cell(p.0, p.1, true);
            }
        }
        id
    }

    fn block_cell(&mut self, x: f32, y: f32, on: bool) {
        let (cx, cy) = (x as usize, y as usize);
        if cx == 0 || cy == 0 || cx >= self.w - 1 || cy >= self.h - 1 {
            return;
        }
        let c = cy * self.w + cx;
        if on && self.map[c] == 0 {
            self.map[c] = 2;
        } else if !on && self.map[c] == 2 {
            self.map[c] = 0;
        }
    }

    #[inline]
    pub fn emit(&mut self, e: [f32; 5]) {
        if self.record && self.events.len() < 600 {
            self.events.push(e);
        }
    }

    // ================================================================ tick
    pub fn tick(&mut self, dt: f32) {
        if self.over {
            return;
        }
        self.t += dt;
        self.flow_t -= dt;
        if self.flow_t <= 0.0 {
            self.flow_t = 0.3;
            self.refresh_flow();
        }
        self.spawner(dt);
        crate::bots::think(self, dt);
        self.players_step(dt);
        if self.level.is_some() {
            self.grid_glide(dt);
        }
        self.mobs_step(dt);
        self.projectiles(dt);
        self.ball_step(dt);
        self.separate();
        self.touch_rules(dt);
        self.timed_rules(dt);
        self.zone(dt);
        self.cleanup(dt);
        self.check_end();
        // metrics
        if let Some(i) = self.players.first().and_then(|p| self.idx(p.ent)) {
            let e = &self.ents[i];
            if e.alive {
                let r = e.hp / e.maxhp.max(1.0);
                if r < self.m.min_hp0 {
                    self.m.min_hp0 = r;
                }
            }
        }
        if self.banks.len() > 1 {
            let lead = self
                .banks
                .iter()
                .enumerate()
                .max_by(|a, b| a.1.score.partial_cmp(&b.1.score).unwrap())
                .map(|x| x.0 as i32)
                .unwrap_or(-1);
            if lead != self.leader && self.banks[lead as usize].score > 0.0 {
                if self.leader >= 0 {
                    self.m.lead_changes += 1;
                }
                self.leader = lead;
            }
        }
    }

    fn spawner(&mut self, dt: f32) {
        for a in 0..self.g.n_arch as usize {
            let arch = self.g.archs[a];
            if arch.every <= 0.0 || arch.per <= 0.0 {
                continue;
            }
            self.arch_t[a] -= dt;
            if self.arch_t[a] > 0.0 {
                continue;
            }
            self.arch_t[a] = arch.every;
            self.arch_wave[a] += 1.0;
            let n = (arch.per * (1.0 + arch.growth).powf(self.arch_wave[a] - 1.0)).round().min(12.0) as usize;
            for _ in 0..n {
                self.spawn_arch(a, None);
            }
            if (arch.role == role::FOE) && n > 0 && self.arch_wave[a] > 1.0 && a == self.g.find_arch(role::FOE).unwrap_or(0) as usize {
                let w = self.arch_wave[a];
                self.emit([ev::BANNER, ev::B_WAVE, w, 0.0, 0.0]);
            }
        }
    }

    // ---------------------------------------------------------------- players
    fn players_step(&mut self, dt: f32) {
        for p in 0..self.players.len() {
            let Some(i) = self.idx(self.players[p].ent) else { continue };
            if !self.ents[i].alive {
                if self.players[p].out {
                    continue;
                }
                // co-op: the fallen only return while a teammate still stands
                let team_up = self.g.mode != mode::COOP
                    || self.players.iter().enumerate().any(|(q, pl)| {
                        q != p && self.idx(pl.ent).map(|j| self.ents[j].alive).unwrap_or(false)
                    });
                if self.g.respawn > 0.0 && team_up {
                    self.players[p].dead_t += dt;
                    if self.players[p].dead_t >= self.g.respawn {
                        let team = self.players[p].team;
                        let s = self.player_spawn(team, p);
                        let e = &mut self.ents[i];
                        e.alive = true;
                        e.gone = false;
                        e.hp = e.maxhp;
                        e.x = s.0;
                        e.y = s.1;
                        e.inv = 1.5;
                        self.players[p].dead_t = 0.0;
                    }
                } else {
                    self.players[p].out = true;
                }
                continue;
            }
            let inp = self.players[p].input;
            let mul = self.players[p].mul;
            let haste = if self.players[p].haste > 0.0 { 1.45 } else { 1.0 } * if self.players[p].carry != 0 { 0.85 } else { 1.0 };
            self.players[p].haste -= dt;
            if self.level.is_some() {
                self.grid_player(p, i, dt);
            } else {
            // steer (radial deadzone + short acceleration ramp)
            let (mut mx, mut my) = (inp.mx, inp.my);
            let l = hyp(mx, my);
            if l < 0.12 {
                mx = 0.0;
                my = 0.0;
            } else if l > 1.0 {
                mx /= l;
                my /= l;
            }
            {
                let e = &mut self.ents[i];
                e.inv -= dt;
                let sp = e.speed * haste;
                if e.dash > 0.0 {
                    e.dash -= dt;
                } else {
                    let k = (dt * 14.0).min(1.0);
                    e.vx += (mx * sp - e.vx) * k;
                    e.vy += (my * sp - e.vy) * k;
                }
            }
            self.move_ent(i, dt);
            if inp.has_aim {
                self.ents[i].yaw = inp.aim;
            }
            let cid = self.players[p].carry;
            if cid != 0 {
                let (x, y, yaw) = (self.ents[i].x, self.ents[i].y, self.ents[i].yaw);
                match self.idx(cid) {
                    Some(c) if self.ents[c].alive => {
                        self.ents[c].x = x - yaw.sin() * 0.3;
                        self.ents[c].y = y - yaw.cos() * 0.3;
                    }
                    _ => self.players[p].carry = 0,
                }
            }
            }
            // abilities
            let a2_edge = inp.a2 && !self.players[p].prev_a2;
            self.players[p].prev_a2 = inp.a2;
            for k in 0..self.g.n_ab as usize {
                let ab = self.g.abilities[k];
                self.players[p].ab_t[k] -= dt;
                if self.players[p].ab_t[k] > 0.0 {
                    continue;
                }
                let want = match ab.trig {
                    trig::AUTO => true,
                    trig::A1 => inp.a1,
                    _ => a2_edge,
                };
                if !want {
                    continue;
                }
                if self.use_ability(p, i, k, ab, mul) {
                    self.players[p].ab_t[k] = ab.cd / mul.rate.max(0.2);
                }
            }
            if !self.ents[i].alive {
                continue;
            }
            let r = self.ents[i].hp / self.ents[i].maxhp.max(1.0);
            if r < self.players[p].min_hp {
                self.players[p].min_hp = r;
            }
        }
    }

    pub fn hostile_body(&self, me_team: u8, e: &Ent) -> bool {
        e.alive
            && e.team != me_team
            && e.owner != -2
            && match e.kind {
                kind::AVATAR | kind::MOB | kind::UNIT => true,
                kind::BUILDING => {
                    let r = if e.arch >= 0 { self.g.archs[e.arch as usize].role } else { role::STRUCTURE };
                    r == role::LAIR || r == role::STRUCTURE
                }
                _ => false,
            }
    }

    pub fn nearest_hostile(&self, i: usize, range: f32, need_los: bool) -> Option<usize> {
        let me = &self.ents[i];
        let mut best = None;
        let mut bd = range;
        for (j, e) in self.ents.iter().enumerate() {
            if j == i || !self.hostile_body(me.team, e) {
                continue;
            }
            // hazards are terrain, not targets
            if e.arch >= 0 && self.g.archs[e.arch as usize].role == role::HAZARD {
                continue;
            }
            let d = hyp(e.x - me.x, e.y - me.y) - e.r;
            if d < bd && (!need_los || self.los(me.x, me.y, e.x, e.y)) {
                bd = d;
                best = Some(j);
            }
        }
        best
    }

    fn aim_dir(&self, p: usize, i: usize) -> (f32, f32) {
        let e = &self.ents[i];
        let inp = &self.players[p].input;
        let yaw = if inp.has_aim { inp.aim } else { e.yaw };
        (yaw.sin(), yaw.cos())
    }

    /// d20 attack (when the genome asks for dice): returns the damage multiplier (0 = miss)
    fn roll(&mut self, crit: f32) -> (f32, bool) {
        if self.g.dice == 1 {
            let d = 1 + self.rng.below(20);
            if d == 20 {
                return (2.0, true);
            }
            if d + 5 < 12 {
                return (0.0, false);
            }
            return (1.0, false);
        }
        if self.rng.chance(crit) {
            (2.0, true)
        } else {
            (1.0, false)
        }
    }

    fn use_ability(&mut self, p: usize, i: usize, _k: usize, ab: Ability, mul: Mul) -> bool {
        let team = self.ents[i].team;
        let (ex, ey) = (self.ents[i].x, self.ents[i].y);
        let id = self.ents[i].id;
        let range = ab.range * mul.reach;
        match ab.kind {
            ab::SHOOT => {
                let auto = ab.trig == trig::AUTO;
                let tgt = self.nearest_hostile(i, range, true);
                if auto && tgt.is_none() {
                    return false;
                }
                let (mut dx, mut dy) = self.aim_dir(p, i);
                if let Some(j) = tgt {
                    let (tx, ty) = (self.ents[j].x - ex, self.ents[j].y - ey);
                    let d = hyp(tx, ty).max(0.01);
                    // aim assist: snap only toward targets roughly where we aim (first/third person)
                    let fp = self.g.camera == camera::FIRST || self.g.camera == camera::THIRD;
                    let human = self.players[p].bot == bot::HUMAN;
                    if !(fp && human) || (dx * tx + dy * ty) / d > 0.88 {
                        dx = tx / d;
                        dy = ty / d;
                    }
                }
                let (m, crit) = self.roll(mul.crit);
                self.ents[i].yaw = dx.atan2(dy);
                let speed = 12.0;
                self.spawn(Ent {
                    kind: kind::PROJ,
                    arch: -1,
                    look: if self.g.camera == camera::TOPDOWN { look::BOLT } else { look::ARROW },
                    team,
                    owner: p as i8,
                    x: ex + dx * 0.45,
                    y: ey + dy * 0.45,
                    vx: dx * speed,
                    vy: dy * speed,
                    r: 0.12,
                    hp: 1.0,
                    dmg: ab.power * mul.dmg * m,
                    t: range / speed + 0.05,
                    level: if crit { 1.0 } else { 0.0 },
                    scale: 1.0,
                    ..Default::default()
                });
                self.emit([ev::ANIM, id as f32, ev::A_CAST, 0.0, 0.0]);
                self.emit([ev::FX, 0.0, ex, ey, ev::S_SHOOT]);
                true
            }
            ab::MELEE | ab::NOVA => {
                let nova = ab.kind == ab::NOVA;
                let (fx, fy) = self.aim_dir(p, i);
                let mut hit = 0;
                let mut targets: Vec<usize> = Vec::new();
                for (j, e) in self.ents.iter().enumerate() {
                    if j == i || !self.hostile_body(team, e) {
                        continue;
                    }
                    if e.arch >= 0 && self.g.archs[e.arch as usize].role == role::HAZARD {
                        continue;
                    }
                    let (dx, dy) = (e.x - ex, e.y - ey);
                    let d = hyp(dx, dy);
                    if d > range + e.r {
                        continue;
                    }
                    if !nova && d > 0.6 && (dx * fx + dy * fy) / d < -0.1 && targets.len() > 0 {
                        continue;
                    }
                    targets.push(j);
                }
                if targets.is_empty() {
                    return false;
                }
                targets.sort_by(|&a, &b| {
                    let da = hyp(self.ents[a].x - ex, self.ents[a].y - ey);
                    let db = hyp(self.ents[b].x - ex, self.ents[b].y - ey);
                    da.partial_cmp(&db).unwrap()
                });
                let max = if nova { 8 } else { 3 };
                for &j in targets.iter().take(max) {
                    let (m, crit) = self.roll(mul.crit);
                    let (tx, ty) = (self.ents[j].x, self.ents[j].y);
                    if hit == 0 && !nova {
                        self.ents[i].yaw = (tx - ex).atan2(ty - ey);
                    }
                    let tid = self.ents[j].id;
                    if m == 0.0 {
                        self.emit([ev::DMG, tid as f32, 0.0, 0.0, 0.0]);
                    } else {
                        self.hurt(j, ab.power * mul.dmg * m, p as i8, crit);
                    }
                    hit += 1;
                }
                self.emit([ev::ANIM, id as f32, if nova { ev::A_CAST } else { ev::A_ATTACK }, 0.0, 0.0]);
                self.emit([ev::FX, if nova { 2.0 } else { 1.0 }, ex, ey, if nova { ev::S_EXPLODE } else { ev::S_HIT }]);
                hit > 0
            }
            ab::DASH => {
                let (mut dx, mut dy) = (self.players[p].input.mx, self.players[p].input.my);
                let l = hyp(dx, dy);
                if l < 0.2 {
                    let d = self.aim_dir(p, i);
                    dx = d.0;
                    dy = d.1;
                } else {
                    dx /= l;
                    dy /= l;
                }
                let e = &mut self.ents[i];
                e.vx = dx * e.speed * 3.2;
                e.vy = dy * e.speed * 3.2;
                e.dash = 0.2;
                e.inv = 0.3;
                self.emit([ev::ANIM, id as f32, ev::A_DODGE, 0.0, 0.0]);
                self.emit([ev::FX, 0.0, ex, ey, ev::S_HIT]);
                true
            }
            ab::HEAL => {
                let mut healed = false;
                for j in 0..self.ents.len() {
                    let e = &self.ents[j];
                    if !e.alive || e.team != team || !(e.kind == kind::AVATAR || e.kind == kind::UNIT) {
                        continue;
                    }
                    if hyp(e.x - ex, e.y - ey) > range || e.hp >= e.maxhp {
                        continue;
                    }
                    let amt = (ab.power * mul.dmg).min(e.maxhp - e.hp);
                    let tid = e.id;
                    self.ents[j].hp += amt;
                    self.emit([ev::DMG, tid as f32, -amt, 0.0, 0.0]);
                    healed = true;
                }
                if healed {
                    self.emit([ev::ANIM, id as f32, ev::A_CAST, 0.0, 0.0]);
                    self.emit([ev::FX, 1.0, ex, ey, ev::S_HEAL]);
                }
                healed
            }
            ab::BUILD => {
                let Some(sa) = self.g.find_arch(role::STRUCTURE) else { return false };
                let bank = self.players[p].bank;
                if self.banks[bank].res[0] < ab.cost {
                    return false;
                }
                let (fx, fy) = self.aim_dir(p, i);
                let (bx, by) = ((ex + fx * 1.3).floor() + 0.5, (ey + fy * 1.3).floor() + 0.5);
                if self.solid(bx, by) {
                    return false;
                }
                let occupied = self.ents.iter().any(|e| {
                    e.alive && e.kind != kind::PROJ && (e.x - bx).abs() < 0.5 + e.r && (e.y - by).abs() < 0.5 + e.r
                });
                if occupied {
                    return false;
                }
                let arch = self.g.archs[sa as usize];
                if arch.cap > 0.0 && self.count_arch(sa as usize) as f32 >= arch.cap {
                    return false;
                }
                let bid = self.spawn(Ent {
                    kind: kind::BUILDING,
                    arch: sa as i8,
                    look: arch.look,
                    team,
                    owner: p as i8,
                    x: bx,
                    y: by,
                    r: 0.45,
                    hp: arch.hp,
                    maxhp: arch.hp,
                    dmg: arch.dmg,
                    level: 1.0,
                    scale: 1.0,
                    awake: true,
                    killer: -1,
                    ..Default::default()
                });
                if bid == 0 {
                    return false;
                }
                self.block_cell(bx, by, true);
                self.banks[bank].res[0] -= ab.cost;
                self.banks[bank].built += 1.0;
                self.m.builds += 1;
                self.emit([ev::ANIM, id as f32, ev::A_USE, 0.0, 0.0]);
                self.emit([ev::FX, 1.0, bx, by, ev::S_BUILD]);
                self.emit([ev::LOG, ev::L_BUILT, p as f32, sa as f32, 0.0]);
                true
            }
            ab::KICK => {
                let Some(b) = self.ents.iter().position(|e| e.alive && e.kind == kind::BALL) else { return false };
                let (bx, by) = (self.ents[b].x, self.ents[b].y);
                if hyp(bx - ex, by - ey) > range + self.ents[b].r + 0.34 {
                    return false;
                }
                let (fx, fy) = self.aim_dir(p, i);
                let pw = ab.power * mul.dmg.sqrt();
                self.ents[b].vx = fx * pw;
                self.ents[b].vy = fy * pw;
                self.last_kicker = p as i8;
                self.emit([ev::ANIM, id as f32, ev::A_ATTACK, 0.0, 0.0]);
                self.emit([ev::FX, 1.0, bx, by, ev::S_HIT]);
                true
            }
            ab::SUMMON => {
                let Some(aa) = self.g.find_arch(role::ALLY) else { return false };
                let bank = self.players[p].bank;
                if self.banks[bank].res[0] < ab.cost {
                    return false;
                }
                let uid = self.spawn_arch(aa as usize, Some((ex, ey)));
                if uid == 0 {
                    return false;
                }
                if let Some(u) = self.idx(uid) {
                    self.ents[u].team = team;
                    self.ents[u].owner = p as i8;
                }
                self.banks[bank].res[0] -= ab.cost;
                self.emit([ev::ANIM, id as f32, ev::A_CAST, 0.0, 0.0]);
                self.emit([ev::FX, 1.0, ex, ey, ev::S_BUILD]);
                true
            }
            ab::UNDO => {
                let ok = self.grid_undo(p);
                if ok {
                    self.emit([ev::ANIM, id as f32, ev::A_USE, 0.0, 0.0]);
                }
                ok
            }
            ab::HARVEST => {
                let mut best = None;
                let mut bd = range + 0.4;
                for (j, e) in self.ents.iter().enumerate() {
                    if !e.alive || e.arch < 0 || self.g.archs[e.arch as usize].role != role::RESOURCE {
                        continue;
                    }
                    let d = hyp(e.x - ex, e.y - ey) - e.r;
                    if d < bd {
                        bd = d;
                        best = Some(j);
                    }
                }
                let Some(j) = best else { return false };
                let a = self.ents[j].arch as usize;
                let slot = self.res_slot(a);
                let bank = self.players[p].bank;
                let yield_ = self.g.archs[a].value.max(1.0) * ab.power.max(1.0) * mul.res;
                self.banks[bank].res[slot] += yield_;
                self.ents[i].yaw = (self.ents[j].x - ex).atan2(self.ents[j].y - ey);
                self.ents[j].hp -= 1.0;
                let (jx, jy) = (self.ents[j].x, self.ents[j].y);
                if self.ents[j].hp <= 0.0 {
                    self.ents[j].alive = false;
                    self.ents[j].gone = true;
                }
                self.m.picks += 1;
                self.emit([ev::ANIM, id as f32, ev::A_USE, 0.0, 0.0]);
                self.emit([ev::FX, 0.0, jx, jy, ev::S_COIN]);
                true
            }
            _ => false,
        }
    }

    /// which bank resource a resource archetype feeds (in order of appearance)
    pub fn res_slot(&self, a: usize) -> usize {
        let n = self.g.archs[..a].iter().filter(|x| x.role == role::RESOURCE).count();
        n % (self.g.n_res.max(1) as usize)
    }

    // ---------------------------------------------------------------- damage
    pub fn hurt(&mut self, j: usize, amount: f32, by: i8, crit: bool) {
        if !self.ents[j].alive || self.ents[j].inv > 0.0 {
            return;
        }
        let mut amt = amount;
        if self.ents[j].kind == kind::AVATAR {
            if let Some(p) = self.players.iter().position(|pl| pl.ent == self.ents[j].id) {
                amt *= 1.0 - self.players[p].mul.armor.clamp(0.0, 0.8);
            }
        }
        self.ents[j].hp -= amt;
        let id = self.ents[j].id;
        self.m.hits += 1;
        self.emit([ev::DMG, id as f32, amt.round(), if crit { 1.0 } else { 0.0 }, 0.0]);
        if self.ents[j].hp > 0.0 {
            self.emit([ev::ANIM, id as f32, ev::A_HIT, 0.0, 0.0]);
            if self.ents[j].arch >= 0 {
                self.ents[j].awake = true;
            }
            return;
        }
        // death
        let e = &mut self.ents[j];
        e.hp = 0.0;
        e.alive = false;
        e.vx = 0.0;
        e.vy = 0.0;
        e.killer = by;
        e.t = 0.0;
        let (x, y, k, arch) = (e.x, e.y, e.kind, e.arch);
        self.emit([ev::ANIM, id as f32, ev::A_DEATH, 0.0, 0.0]);
        self.emit([ev::FX, 1.0, x, y, ev::S_EXPLODE]);
        if k == kind::BUILDING {
            self.block_cell(x, y, false);
        }
        if k == kind::AVATAR {
            if let Some(p) = self.players.iter().position(|pl| pl.ent == id) {
                let cid = self.players[p].carry;
                if cid != 0 {
                    self.players[p].carry = 0;
                    if let Some(c) = self.idx(cid) {
                        self.ents[c].carrier = 0;
                        self.ents[c].x = x;
                        self.ents[c].y = y;
                        self.ents[c].touch = 1.0;
                    }
                }
                if p == 0 {
                    self.m.deaths0 += 1;
                }
                self.emit([ev::LOG, ev::L_FELL, p as f32, 0.0, 0.0]);
            }
            if by >= 0 {
                let bank = self.players[by as usize].bank;
                self.banks[bank].score += 0.0; // pvp kills feed scores via rules only
                self.players[by as usize].kills += 1.0;
            }
            return;
        }
        if arch < 0 {
            return;
        }
        let a = arch as usize;
        if by >= 0 {
            let p = by as usize;
            let bank = self.players[p].bank;
            self.banks[bank].kills[a] += 1.0;
            self.players[p].kills += 1.0;
            self.m.kills += 1;
            if self.g.archs[a].role == role::BOSS || self.g.archs[a].role == role::LAIR {
                self.emit([ev::LOG, ev::L_SLAIN, a as f32, p as f32, 0.0]);
            }
            for r in 0..self.g.n_rule as usize {
                let rule = self.g.rules[r];
                if rule.when == when::KILL && rule.a as usize == a {
                    self.apply(r, bank, Some(p), Some((x, y)), None);
                }
            }
        } else {
            let bank = 0;
            for r in 0..self.g.n_rule as usize {
                let rule = self.g.rules[r];
                if rule.when == when::LOST && rule.a as usize == a {
                    self.apply(r, bank, None, Some((x, y)), None);
                }
            }
        }
    }

    // ---------------------------------------------------------------- rules
    /// apply the effect of rule `r` for `bank` (optionally a specific player / position / entity)
    pub fn apply(&mut self, r: usize, bank: usize, p: Option<usize>, at: Option<(f32, f32)>, ent: Option<usize>) {
        let mut rule = self.g.rules[r];
        rule.n *= self.apply_scale;
        self.m.rules += 1;
        let resm = p.map(|p| self.players[p].mul.res).unwrap_or(1.0);
        match rule.then {
            then::SCORE => {
                self.banks[bank].score += rule.n;
                if let Some(p) = p {
                    self.players[p].score += rule.n;
                }
            }
            then::RES => {
                let s = (rule.b as usize) % MAX_RES;
                self.banks[bank].res[s] += rule.n * if rule.n > 0.0 { resm } else { 1.0 };
                if let Some((x, y)) = at {
                    if rule.n > 0.0 {
                        self.emit([ev::FX, 0.0, x, y, ev::S_COIN]);
                    }
                }
            }
            then::HURT => {
                let targets: Vec<u32> = match p {
                    Some(p) => vec![self.players[p].ent],
                    None => self.players.iter().filter(|pl| pl.bank == bank).map(|pl| pl.ent).collect(),
                };
                for id in targets {
                    if let Some(j) = self.idx(id) {
                        self.hurt(j, rule.n.abs(), -1, false);
                    }
                }
            }
            then::HEAL => {
                if let Some(j) = p.and_then(|p| self.idx(self.players[p].ent)) {
                    let e = &mut self.ents[j];
                    if e.alive {
                        let amt = rule.n.abs().min(e.maxhp - e.hp);
                        e.hp += amt;
                        let id = e.id;
                        self.emit([ev::DMG, id as f32, -amt, 0.0, 0.0]);
                    }
                }
            }
            then::SPAWN => {
                let b = rule.b as usize;
                if b < self.g.n_arch as usize {
                    for _ in 0..(rule.n.round().clamp(1.0, 8.0) as usize) {
                        let id = self.spawn_arch(b, at);
                        // a structure's spawn (barracks) fights for its owner
                        if let (Some(u), Some(e)) = (self.idx(id), ent) {
                            if self.g.archs[b].role == role::ALLY {
                                let (tm, ow) = (self.ents[e].team, self.ents[e].owner);
                                self.ents[u].team = tm;
                                self.ents[u].owner = ow;
                            }
                        }
                    }
                }
            }
            then::HASTE => {
                if let Some(p) = p {
                    self.players[p].haste = rule.n.abs().clamp(1.0, 8.0);
                }
            }
            then::WIN => self.finish(bank as i8),
            then::LOSE => {
                if self.g.mode == mode::COOP {
                    self.finish(-1);
                } else {
                    self.banks[bank].lost = true;
                    for pl in 0..self.players.len() {
                        if self.players[pl].bank == bank {
                            self.players[pl].out = true;
                            if let Some(j) = self.idx(self.players[pl].ent) {
                                self.ents[j].alive = false;
                            }
                        }
                    }
                }
            }
            then::CLAIM => {
                if let (Some(e), Some(p)) = (ent, p) {
                    if self.ents[e].owner != p as i8 {
                        self.ents[e].owner = p as i8;
                        self.ents[e].team = self.players[p].team;
                        let (x, y, a) = (self.ents[e].x, self.ents[e].y, self.ents[e].arch);
                        self.emit([ev::FX, 1.0, x, y, ev::S_BUILD]);
                        self.emit([ev::LOG, ev::L_CLAIM, a as f32, p as f32, 0.0]);
                    }
                }
            }
            then::CARRY => {
                if let (Some(e), Some(p)) = (ent, p) {
                    if self.players[p].carry == 0 && self.ents[e].carrier == 0 {
                        self.ents[e].carrier = p as i8 + 1;
                        self.players[p].carry = self.ents[e].id;
                        let (x, y, a) = (self.ents[e].x, self.ents[e].y, self.ents[e].arch);
                        self.emit([ev::FX, 0.0, x, y, ev::S_PICKUP]);
                        self.emit([ev::LOG, ev::L_CARRY, a as f32, p as f32, 0.0]);
                    }
                }
            }
            then::UPGRADE => {
                if let Some(e) = ent {
                    if self.banks[bank].res[0] >= rule.n && self.ents[e].level < 5.0 {
                        self.banks[bank].res[0] -= rule.n;
                        self.ents[e].level += 1.0;
                        self.ents[e].scale = 1.0 + 0.12 * (self.ents[e].level - 1.0);
                        let (x, y) = (self.ents[e].x, self.ents[e].y);
                        self.emit([ev::FX, 1.0, x, y, ev::S_BUILD]);
                    }
                }
            }
            _ => {}
        }
        if let Some(p) = p {
            if rule.then != then::CONSUME {
                self.emit([ev::LOG, ev::L_RULE, r as f32, p as f32, 0.0]);
            }
        }
    }

    fn touch_rules(&mut self, dt: f32) {
        for e in self.ents.iter_mut() {
            e.touch -= dt;
        }
        let n_rule = self.g.n_rule as usize;
        let has_touch = (0..n_rule).any(|r| matches!(self.g.rules[r].when, when::TOUCH | when::HOLD | when::DELIVER | when::CHAIN));
        if !has_touch {
            return;
        }
        for p in 0..self.players.len() {
            let Some(i) = self.idx(self.players[p].ent) else { continue };
            if !self.ents[i].alive {
                continue;
            }
            let (ax, ay, ar) = (self.ents[i].x, self.ents[i].y, self.ents[i].r);
            let bank = self.players[p].bank;
            for j in 0..self.ents.len() {
                let e = &self.ents[j];
                if j == i || !e.alive || e.arch < 0 || e.touch > 0.0 || e.carrier != 0 {
                    continue;
                }
                let a = e.arch as u8;
                let d = hyp(e.x - ax, e.y - ay);
                // things standing on a blocked cell (buildings, points) can only be reached up to the
                // cell edge — diagonally that is 1.19 away, so their touch reach covers the whole cell
                let reach = if e.kind == kind::BUILDING { e.r.max(0.85) } else { e.r };
                if d > reach + ar + 0.12 {
                    continue;
                }
                let role_ = self.g.archs[a as usize].role;
                let mut fired = false;
                let carryable = (0..n_rule).any(|r| self.g.rules[r].when == when::TOUCH && self.g.rules[r].a == a && self.g.rules[r].then == then::CARRY);
                if carryable && self.players[p].carry != 0 {
                    continue; // hands full: walk over it
                }
                let mut consume = role_ == role::PICKUP && !carryable;
                // combo chain: the same archetype again within the window
                let window = (0..n_rule)
                    .filter(|&r| self.g.rules[r].when == when::CHAIN && self.g.rules[r].a == a)
                    .map(|r| self.g.rules[r].t)
                    .fold(0.0f32, f32::max);
                if window > 0.0 {
                    let pl = &mut self.players[p];
                    pl.chain = if pl.last_touch == a as i8 && self.t - pl.last_touch_t <= window { pl.chain + 1.0 } else { 1.0 };
                    pl.last_touch = a as i8;
                    pl.last_touch_t = self.t;
                    let chain = pl.chain;
                    fired = true;
                    if chain >= 2.0 {
                        for r in 0..n_rule {
                            let rule = self.g.rules[r];
                            if rule.when == when::CHAIN && rule.a == a {
                                let (ex, ey) = (self.ents[j].x, self.ents[j].y);
                                self.apply_scale = (chain - 1.0).min(5.0);
                                self.apply(r, bank, Some(p), Some((ex, ey)), Some(j));
                                self.apply_scale = 1.0;
                            }
                        }
                    }
                } else {
                    self.players[p].last_touch = a as i8;
                    self.players[p].last_touch_t = self.t;
                }
                for r in 0..n_rule {
                    let rule = self.g.rules[r];
                    if rule.when != when::TOUCH || rule.a != a {
                        continue;
                    }
                    fired = true;
                    if rule.then == then::CONSUME {
                        consume = true;
                    }
                    let (ex, ey) = (self.ents[j].x, self.ents[j].y);
                    self.apply(r, bank, Some(p), Some((ex, ey)), Some(j));
                }
                if !fired {
                    continue;
                }
                if consume {
                    let (ex, ey, eid) = (self.ents[j].x, self.ents[j].y, self.ents[j].id);
                    self.ents[j].alive = false;
                    self.ents[j].gone = true;
                    self.m.picks += 1;
                    self.emit([ev::FX, 0.0, ex, ey, ev::S_PICKUP]);
                    self.emit([ev::LOG, ev::L_PICK, a as f32, p as f32, eid as f32]);
                } else {
                    self.ents[j].touch = 0.8;
                }
            }
        }
        // deliveries: carry X to Y
        if (0..n_rule).any(|r| self.g.rules[r].when == when::DELIVER) {
            for p in 0..self.players.len() {
                let cid = self.players[p].carry;
                if cid == 0 {
                    continue;
                }
                let (Some(i), Some(c)) = (self.idx(self.players[p].ent), self.idx(cid)) else { continue };
                if !self.ents[i].alive {
                    continue;
                }
                let carried = self.ents[c].arch;
                let (ax, ay, ar, team) = (self.ents[i].x, self.ents[i].y, self.ents[i].r, self.players[p].team);
                let bank = self.players[p].bank;
                let mut done = false;
                for j in 0..self.ents.len() {
                    let e = &self.ents[j];
                    if done || j == i || j == c || !e.alive || e.arch < 0 || hyp(e.x - ax, e.y - ay) > (if e.kind == kind::BUILDING { e.r.max(0.85) } else { e.r }) + ar + 0.3 {
                        continue;
                    }
                    // competitive modes: deliver only to your own (or a neutral) destination
                    if self.g.mode != mode::COOP && e.team != team && e.team != WORLD {
                        continue;
                    }
                    let a = e.arch as u8;
                    for r in 0..n_rule {
                        let rule = self.g.rules[r];
                        let want = rule.t as i32;
                        if rule.when != when::DELIVER || rule.a != a || (want != 255 && want != carried as i32) {
                            continue;
                        }
                        let (ex, ey) = (self.ents[j].x, self.ents[j].y);
                        self.apply(r, bank, Some(p), Some((ex, ey)), Some(j));
                        done = true;
                    }
                }
                if done {
                    let (cx, cy) = (self.ents[c].x, self.ents[c].y);
                    self.ents[c].alive = false;
                    self.ents[c].gone = true;
                    self.ents[c].carrier = 0;
                    self.players[p].carry = 0;
                    self.m.picks += 2;
                    self.emit([ev::FX, 1.0, cx, cy, ev::S_COIN]);
                    self.emit([ev::LOG, ev::L_DELIVER, carried as f32, p as f32, 0.0]);
                }
            }
        }
        // hold / capture
        for r in 0..n_rule {
            let rule = self.g.rules[r];
            if rule.when != when::HOLD {
                continue;
            }
            for b in 0..self.banks.len() {
                let mut near = false;
                let mut held: Option<usize> = None;
                for p in 0..self.players.len() {
                    if self.players[p].bank != b {
                        continue;
                    }
                    let Some(i) = self.idx(self.players[p].ent) else { continue };
                    if !self.ents[i].alive {
                        continue;
                    }
                    let (x, y) = (self.ents[i].x, self.ents[i].y);
                    if let Some(j) = self.ents.iter().position(|e| e.alive && e.arch == rule.a as i8 && hyp(e.x - x, e.y - y) < 1.8 + e.r) {
                        // a point you already own needs no capturing
                        let own = rule.then == then::CLAIM && self.ents[j].owner >= 0 && self.players[self.ents[j].owner as usize].bank == b;
                        if !own {
                            near = true;
                            held = Some(j);
                            break;
                        }
                    }
                }
                if near {
                    self.banks[b].hold[r] += dt;
                    if self.banks[b].hold[r] >= rule.t.max(0.5) {
                        self.banks[b].hold[r] = 0.0;
                        let who = self.players.iter().position(|pl| pl.bank == b);
                        let who = match held {
                            Some(j) => self.players.iter().position(|pl| pl.bank == b && self.idx(pl.ent).map(|i| hyp(self.ents[i].x - self.ents[j].x, self.ents[i].y - self.ents[j].y) < 2.5).unwrap_or(false)).or(who),
                            None => who,
                        };
                        self.apply(r, b, who, None, held);
                    }
                } else {
                    self.banks[b].hold[r] = (self.banks[b].hold[r] - dt * 0.5).max(0.0);
                }
            }
        }
    }

    fn timed_rules(&mut self, dt: f32) {
        for r in 0..self.g.n_rule as usize {
            let rule = self.g.rules[r];
            if rule.when != when::EVERY {
                continue;
            }
            self.rule_t[r] -= dt;
            if self.rule_t[r] > 0.0 {
                continue;
            }
            self.rule_t[r] = rule.t.max(0.5);
            let a = rule.a as usize;
            let per_structure = a < self.g.n_arch as usize && matches!(self.g.archs[a].role, role::STRUCTURE | role::GOAL);
            let claimable = per_structure && self.g.archs[a].role == role::GOAL;
            if per_structure {
                // production: each owned structure pays its owner's bank, scaled by level
                let list: Vec<usize> = (0..self.ents.len()).filter(|&j| self.ents[j].alive && self.ents[j].arch == a as i8).collect();
                for j in list {
                    let owner = self.ents[j].owner;
                    if claimable && owner < 0 {
                        continue; // an unclaimed point pays nobody
                    }
                    let (bank, p) = if owner >= 0 { (self.players[owner as usize].bank, Some(owner as usize)) } else { (0, None) };
                    let lvl = self.ents[j].level;
                    let (x, y) = (self.ents[j].x, self.ents[j].y);
                    for _ in 0..(lvl.round() as usize).clamp(1, 5) {
                        self.apply(r, bank, p, Some((x, y)), Some(j));
                    }
                }
            } else {
                for b in 0..self.banks.len() {
                    if self.banks[b].lost {
                        continue;
                    }
                    let center = Some((self.w as f32 / 2.0, self.h as f32 / 2.0));
                    let at = if rule.then == then::SPAWN { None } else { center };
                    self.apply(r, b, None, at, None);
                    if rule.then == then::SPAWN {
                        break; // world spawns once, not per bank
                    }
                }
            }
        }
    }

    // ---------------------------------------------------------------- world AI
    fn refresh_flow(&mut self) {
        // multi-source BFS from every living avatar (mobs walk down the gradient)
        let (w, h) = (self.w, self.h);
        self.flow.iter_mut().for_each(|c| *c = u16::MAX);
        let mut n = 0;
        for p in &self.players {
            if let Some(i) = self.ents.iter().position(|e| e.id == p.ent) {
                let e = &self.ents[i];
                if !e.alive {
                    continue;
                }
                let c = (e.y as usize).min(h - 1) * w + (e.x as usize).min(w - 1);
                if self.flow[c] != 0 {
                    self.flow[c] = 0;
                    self.q[n] = c as u16;
                    n += 1;
                }
            }
        }
        let mut head = 0;
        while head < n {
            let c = self.q[head] as usize;
            head += 1;
            let (x, y) = (c % w, c / w);
            let d = self.flow[c] + 1;
            let mut push = |j: usize, flow: &mut Vec<u16>, q: &mut Vec<u16>| {
                if self.map[j] == 0 && flow[j] > d {
                    flow[j] = d;
                    q[n] = j as u16;
                    n += 1;
                }
            };
            if x + 1 < w {
                push(c + 1, &mut self.flow, &mut self.q);
            }
            if x > 0 {
                push(c - 1, &mut self.flow, &mut self.q);
            }
            if y + 1 < h {
                push(c + w, &mut self.flow, &mut self.q);
            }
            if y > 0 {
                push(c - w, &mut self.flow, &mut self.q);
            }
        }
    }

    /// next waypoint toward the nearest avatar along the flow field
    fn flow_step(&self, x: f32, y: f32) -> Option<(f32, f32)> {
        let w = self.w;
        let (cx, cy) = (x as usize, y as usize);
        if cx >= w || cy >= self.h {
            return None;
        }
        let c = cy * w + cx;
        let mut best = self.flow[c];
        let mut bc = None;
        for (dx, dy) in [(1i32, 0i32), (-1, 0), (0, 1), (0, -1)] {
            let nx = cx as i32 + dx;
            let ny = cy as i32 + dy;
            if nx < 0 || ny < 0 || nx as usize >= w || ny as usize >= self.h {
                continue;
            }
            let j = ny as usize * w + nx as usize;
            if self.flow[j] < best {
                best = self.flow[j];
                bc = Some(j);
            }
        }
        bc.map(|j| ((j % w) as f32 + 0.5, (j / w) as f32 + 0.5))
    }

    /// BFS path step from (fx,fy) toward (tx,ty) (bots + allied units)
    pub fn path_step(&mut self, fx: f32, fy: f32, tx: f32, ty: f32) -> (f32, f32) {
        let (w, h) = (self.w, self.h);
        let (sx, sy) = ((fx as usize).min(w - 1), (fy as usize).min(h - 1));
        let (gx, gy) = ((tx.max(0.0) as usize).min(w - 1), (ty.max(0.0) as usize).min(h - 1));
        if sx == gx && sy == gy {
            return (tx, ty);
        }
        self.dist.iter_mut().for_each(|d| *d = -1);
        let goal = gy * w + gx;
        let start = sy * w + sx;
        self.dist[goal] = 0;
        self.q[0] = goal as u16;
        let mut n = 1;
        let mut head = 0;
        while head < n {
            let c = self.q[head] as usize;
            head += 1;
            if c == start {
                break;
            }
            let (x, y) = (c % w, c / w);
            for (dx, dy) in [(1i32, 0i32), (-1, 0), (0, 1), (0, -1)] {
                let nx = x as i32 + dx;
                let ny = y as i32 + dy;
                if nx < 0 || ny < 0 || nx as usize >= w || ny as usize >= h {
                    continue;
                }
                let j = ny as usize * w + nx as usize;
                if self.dist[j] >= 0 || (self.map[j] != 0 && j != start) {
                    continue;
                }
                self.dist[j] = self.dist[c] + 1;
                self.q[n] = j as u16;
                n += 1;
            }
        }
        let mut best = if self.dist[start] < 0 { i16::MAX } else { self.dist[start] };
        let mut bc = None;
        for (dx, dy) in [(1i32, 0i32), (-1, 0), (0, 1), (0, -1)] {
            let nx = sx as i32 + dx;
            let ny = sy as i32 + dy;
            if nx < 0 || ny < 0 || nx as usize >= w || ny as usize >= h {
                continue;
            }
            let j = ny as usize * w + nx as usize;
            let v = self.dist[j];
            if v >= 0 && v < best {
                best = v;
                bc = Some(j);
            }
        }
        match bc {
            Some(j) => ((j % w) as f32 + 0.5, (j / w) as f32 + 0.5),
            None => (tx, ty),
        }
    }

    fn mobs_step(&mut self, dt: f32) {
        let n = self.ents.len();
        for i in 0..n {
            let k = self.ents[i].kind;
            if !self.ents[i].alive || self.ents[i].arch < 0 {
                continue;
            }
            let arch = self.g.archs[self.ents[i].arch as usize];
            match k {
                kind::MOB | kind::UNIT => self.mob(i, arch, dt),
                kind::PICKUP if arch.behav == behav::FLEE || arch.behav == behav::WANDER => self.mob(i, arch, dt),
                kind::BUILDING if arch.dmg > 0.0 && arch.fire_cd > 0.0 => {
                    // towers / turrets
                    self.ents[i].fire -= dt;
                    if self.ents[i].fire <= 0.0 {
                        if let Some(j) = self.nearest_hostile(i, 5.5, true) {
                            self.ents[i].fire = arch.fire_cd;
                            self.shoot_at(i, j, arch.dmg);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn shoot_at(&mut self, i: usize, j: usize, dmg: f32) {
        let (x, y, team, id) = (self.ents[i].x, self.ents[i].y, self.ents[i].team, self.ents[i].id);
        let (tx, ty) = (self.ents[j].x, self.ents[j].y);
        let d = hyp(tx - x, ty - y).max(0.01);
        let (dx, dy) = ((tx - x) / d, (ty - y) / d);
        self.ents[i].yaw = dx.atan2(dy);
        let owner = if self.ents[i].owner >= 0 && self.ents[i].kind != kind::MOB { self.ents[i].owner } else { -1 };
        self.spawn(Ent {
            kind: kind::PROJ,
            arch: -1,
            look: look::ARROW,
            team,
            owner,
            x: x + dx * 0.5,
            y: y + dy * 0.5,
            vx: dx * 7.5,
            vy: dy * 7.5,
            r: 0.12,
            hp: 1.0,
            dmg,
            t: 1.6,
            scale: 1.0,
            ..Default::default()
        });
        self.emit([ev::ANIM, id as f32, ev::A_CAST, 0.0, 0.0]);
    }

    fn mob(&mut self, i: usize, arch: Arch, dt: f32) {
        let (x, y, team, speed) = (self.ents[i].x, self.ents[i].y, self.ents[i].team, self.ents[i].speed);
        let target = self.nearest_hostile(i, 30.0, false);
        let (tx, ty, td) = match target {
            Some(j) => (self.ents[j].x, self.ents[j].y, hyp(self.ents[j].x - x, self.ents[j].y - y)),
            None => (x, y, 99.0),
        };
        let mut want = (0.0f32, 0.0f32);
        let b = arch.behav;
        if b == behav::GUARD && !self.ents[i].awake {
            if td < 4.0 && self.los(x, y, tx, ty) {
                self.ents[i].awake = true;
                let id = self.ents[i].id;
                self.emit([ev::ANIM, id as f32, ev::A_CHEER, 0.0, 0.0]);
            }
        } else if b == behav::STATIC {
        } else if b == behav::WANDER || (b == behav::PATROL) || (b == behav::FLEE && td > 4.0) {
            self.ents[i].think -= dt;
            let (wx, wy) = (self.ents[i].wx, self.ents[i].wy);
            if self.ents[i].think <= 0.0 || hyp(wx - x, wy - y) < 0.4 {
                self.ents[i].think = 1.5 + self.rng.f() * 2.0;
                let (hx, hy) = (self.ents[i].hx, self.ents[i].hy);
                let rad = if b == behav::PATROL { 3.5 } else { 6.0 };
                let (nx, ny) = (hx + (self.rng.f() - 0.5) * rad * 2.0, hy + (self.rng.f() - 0.5) * rad * 2.0);
                let p = if b == behav::PATROL { (nx, hy + (self.rng.f() - 0.5)) } else { (nx, ny) };
                self.ents[i].wx = p.0.clamp(1.2, self.w as f32 - 1.2);
                self.ents[i].wy = p.1.clamp(1.2, self.h as f32 - 1.2);
            }
            let (wx, wy) = (self.ents[i].wx, self.ents[i].wy);
            let d = hyp(wx - x, wy - y).max(0.01);
            want = ((wx - x) / d * 0.6, (wy - y) / d * 0.6);
        } else if b == behav::FLEE {
            // run from the nearest avatar
            let d = td.max(0.01);
            want = ((x - tx) / d, (y - ty) / d);
        } else if target.is_some() {
            let shooter = b == behav::SHOOTER;
            let keep = if shooter { 4.5 } else { 0.0 };
            let j = target.unwrap();
            let reach = self.ents[i].r + self.ents[j].r + 0.2;
            if td > reach.max(keep) {
                // walk: line of sight → straight; else follow the flow field (players) or a BFS path (units)
                let direct = td < 2.0 || self.los(x, y, tx, ty);
                let (gx, gy) = if direct {
                    (tx, ty)
                } else if team == WORLD {
                    self.flow_step(x, y).unwrap_or((tx, ty))
                } else {
                    self.ents[i].think -= dt;
                    if self.ents[i].think <= 0.0 {
                        self.ents[i].think = 0.5;
                        let s = self.path_step(x, y, tx, ty);
                        self.ents[i].wx = s.0;
                        self.ents[i].wy = s.1;
                    }
                    (self.ents[i].wx, self.ents[i].wy)
                };
                let d = hyp(gx - x, gy - y).max(0.01);
                want = ((gx - x) / d, (gy - y) / d);
            } else if shooter && td < keep * 0.6 {
                let d = td.max(0.01);
                want = ((x - tx) / d * 0.7, (y - ty) / d * 0.7);
            }
            // attacks
            self.ents[i].cd -= dt;
            if shooter || (arch.fire_cd > 0.0 && arch.role == role::BOSS) {
                self.ents[i].fire -= dt;
                if self.ents[i].fire <= 0.0 && td < 7.0 && self.los(x, y, tx, ty) {
                    self.ents[i].fire = arch.fire_cd.max(0.6);
                    let dmg = self.ents[i].dmg * if shooter { 1.0 } else { 0.6 };
                    self.shoot_at(i, j, dmg);
                }
            }
            if !shooter && td <= reach + 0.05 && self.ents[i].cd <= 0.0 && self.ents[i].dmg > 0.0 {
                self.ents[i].cd = 1.0;
                self.ents[i].yaw = (tx - x).atan2(ty - y);
                let id = self.ents[i].id;
                self.emit([ev::ANIM, id as f32, ev::A_ATTACK, 0.0, 0.0]);
                let dmg = self.ents[i].dmg;
                let by = if team != WORLD { self.ents[i].owner } else { -1 };
                let crit = false;
                if self.g.dice == 1 && self.rng.chance(0.3) {
                    let tid = self.ents[j].id;
                    self.emit([ev::DMG, tid as f32, 0.0, 0.0, 0.0]);
                } else {
                    self.hurt(j, dmg, by, crit);
                }
            }
        }
        let sp = speed * if b == behav::WANDER || b == behav::PATROL { 0.6 } else { 1.0 };
        let k = (dt * 10.0).min(1.0);
        let e = &mut self.ents[i];
        e.vx += (want.0 * sp - e.vx) * k;
        e.vy += (want.1 * sp - e.vy) * k;
        self.move_ent(i, dt);
        if b == behav::STATIC || (b == behav::GUARD && !self.ents[i].awake) {
            self.ents[i].vx = 0.0;
            self.ents[i].vy = 0.0;
        }
    }

    pub fn move_ent(&mut self, i: usize, dt: f32) {
        let (x, y, r, vx, vy) = (self.ents[i].x, self.ents[i].y, self.ents[i].r.min(0.42), self.ents[i].vx, self.ents[i].vy);
        if self.overlaps(x, y, r) && !self.solid(x, y) {
            let (cx, cy) = (x.floor() + 0.5, y.floor() + 0.5);
            self.ents[i].x += (cx - x) * (dt * 8.0).min(1.0);
            self.ents[i].y += (cy - y) * (dt * 8.0).min(1.0);
        }
        let (x, y) = (self.ents[i].x, self.ents[i].y);
        let nx = x + vx * dt;
        if !self.overlaps(nx, y, r) {
            self.ents[i].x = nx;
        } else {
            self.ents[i].vx = 0.0;
        }
        let x = self.ents[i].x;
        let ny = y + vy * dt;
        if !self.overlaps(x, ny, r) {
            self.ents[i].y = ny;
        } else {
            self.ents[i].vy = 0.0;
        }
        let e = &mut self.ents[i];
        if hyp(e.vx, e.vy) > 0.05 {
            e.yaw = e.vx.atan2(e.vy);
        }
    }

    fn projectiles(&mut self, dt: f32) {
        for i in 0..self.ents.len() {
            if self.ents[i].kind != kind::PROJ || !self.ents[i].alive {
                continue;
            }
            let e = &mut self.ents[i];
            e.t -= dt;
            e.x += e.vx * dt;
            e.y += e.vy * dt;
            let (x, y, team, owner, dmg, crit) = (e.x, e.y, e.team, e.owner, e.dmg, e.level > 0.5);
            if e.t <= 0.0 || self.solid(x, y) {
                self.ents[i].alive = false;
                self.ents[i].gone = true;
                continue;
            }
            let mut hit = None;
            for j in 0..self.ents.len() {
                let o = &self.ents[j];
                if j == i || !self.hostile_body(team, o) {
                    continue;
                }
                if o.arch >= 0 && self.g.archs[o.arch as usize].role == role::HAZARD {
                    continue;
                }
                if hyp(o.x - x, o.y - y) <= o.r + 0.14 {
                    hit = Some(j);
                    break;
                }
            }
            if let Some(j) = hit {
                self.ents[i].alive = false;
                self.ents[i].gone = true;
                let by = if owner >= 0 { owner } else { -1 };
                self.hurt(j, dmg, by, crit);
                self.emit([ev::FX, 0.0, x, y, ev::S_HIT]);
            }
        }
    }

    fn ball_step(&mut self, dt: f32) {
        let Some(b) = self.ents.iter().position(|e| e.alive && e.kind == kind::BALL) else { return };
        // dribble: bodies push the ball
        let (bx, by, br) = (self.ents[b].x, self.ents[b].y, self.ents[b].r);
        for j in 0..self.ents.len() {
            let o = &self.ents[j];
            if !o.alive || !(o.kind == kind::AVATAR || o.kind == kind::MOB || o.kind == kind::UNIT) {
                continue;
            }
            let (dx, dy) = (bx - o.x, by - o.y);
            let d = hyp(dx, dy);
            if d < br + o.r && d > 1e-3 {
                let (ovx, ovy) = (o.vx, o.vy);
                let e = &mut self.ents[b];
                e.vx += dx / d * 2.0 + ovx * 0.3;
                e.vy += dy / d * 2.0 + ovy * 0.3;
                if let Some(p) = self.players.iter().position(|pl| pl.ent == self.ents[j].id) {
                    self.last_kicker = p as i8;
                }
            }
        }
        // bounce on walls
        let (x, y, vx, vy) = (self.ents[b].x, self.ents[b].y, self.ents[b].vx, self.ents[b].vy);
        let nx = x + vx * dt;
        if self.overlaps(nx, y, br) {
            self.ents[b].vx = -vx * 0.7;
        } else {
            self.ents[b].x = nx;
        }
        let ny = y + vy * dt;
        let x = self.ents[b].x;
        if self.overlaps(x, ny, br) {
            self.ents[b].vy = -vy * 0.7;
        } else {
            self.ents[b].y = ny;
        }
        let damp = (1.0 - dt * 1.2).max(0.0);
        self.ents[b].vx *= damp;
        self.ents[b].vy *= damp;
        let sp = hyp(self.ents[b].vx, self.ents[b].vy);
        if sp > 14.0 {
            self.ents[b].vx *= 14.0 / sp;
            self.ents[b].vy *= 14.0 / sp;
        }
        // goals
        let (x, y) = (self.ents[b].x, self.ents[b].y);
        for r in 0..self.g.n_rule as usize {
            let rule = self.g.rules[r];
            if rule.when != when::BALL_IN {
                continue;
            }
            let goal = self.ents.iter().position(|e| e.alive && e.arch == rule.a as i8 && hyp(e.x - x, e.y - y) < e.r + br + 0.35);
            let Some(gi) = goal else { continue };
            let gteam = self.ents[gi].team;
            let bank = if self.g.mode == mode::TEAMS {
                if gteam == 0 { 1 } else { 0 }
            } else if self.last_kicker >= 0 {
                self.players[self.last_kicker as usize].bank
            } else {
                0
            };
            let scorer = if self.last_kicker >= 0 && self.players[self.last_kicker as usize].bank == bank {
                Some(self.last_kicker as usize)
            } else {
                self.players.iter().position(|p| p.bank == bank)
            };
            self.apply(r, bank, scorer, Some((x, y)), None);
            self.emit([ev::BANNER, ev::B_GOAL, bank as f32, 0.0, 0.0]);
            self.emit([ev::FX, 2.0, x, y, ev::S_GOAL]);
            let c = (self.w as f32 / 2.0, self.h as f32 / 2.0);
            let e = &mut self.ents[b];
            e.x = c.0;
            e.y = c.1;
            e.vx = 0.0;
            e.vy = 0.0;
            self.last_kicker = -1;
            break;
        }
    }

    fn separate(&mut self) {
        let n = self.ents.len();
        for i in 0..n {
            let a = &self.ents[i];
            if !a.alive || !(a.kind == kind::AVATAR || a.kind == kind::MOB || a.kind == kind::UNIT) {
                continue;
            }
            for j in i + 1..n {
                let b = &self.ents[j];
                if !b.alive || !(b.kind == kind::AVATAR || b.kind == kind::MOB || b.kind == kind::UNIT) {
                    continue;
                }
                let (dx, dy) = (b.x - self.ents[i].x, b.y - self.ents[i].y);
                if dx.abs() > 1.0 || dy.abs() > 1.0 {
                    continue;
                }
                let d = hyp(dx, dy);
                let min = self.ents[i].r + b.r;
                if d >= min || d < 1e-4 {
                    continue;
                }
                let push = (min - d) / 2.0;
                let (ux, uy) = (dx / d * push, dy / d * push);
                let (ax, ay, ar) = (self.ents[i].x - ux, self.ents[i].y - uy, self.ents[i].r);
                let (bx, by, br) = (self.ents[j].x + ux, self.ents[j].y + uy, self.ents[j].r);
                if !self.overlaps(ax, ay, ar.min(0.42)) {
                    self.ents[i].x = ax;
                    self.ents[i].y = ay;
                }
                if !self.overlaps(bx, by, br.min(0.42)) {
                    self.ents[j].x = bx;
                    self.ents[j].y = by;
                }
            }
        }
    }

    fn zone(&mut self, dt: f32) {
        if self.g.zone <= 0.0 {
            return;
        }
        let r0 = hyp(self.w as f32, self.h as f32) / 2.0;
        let prev = self.zone_r;
        self.zone_r = (r0 * (1.0 - self.t / self.g.zone)).max(2.2);
        if prev > r0 * 0.66 && self.zone_r <= r0 * 0.66 {
            self.emit([ev::BANNER, ev::B_ZONE, 0.0, 0.0, 0.0]);
        }
        let (cx, cy) = (self.w as f32 / 2.0, self.h as f32 / 2.0);
        for p in 0..self.players.len() {
            let Some(i) = self.idx(self.players[p].ent) else { continue };
            let e = &self.ents[i];
            if e.alive && hyp(e.x - cx, e.y - cy) > self.zone_r {
                let dmg = 6.0 * dt * (1.0 - self.players[p].mul.armor * 0.5);
                self.ents[i].hp -= dmg;
                if self.ents[i].hp <= 0.0 {
                    self.ents[i].hp = 1.0;
                    self.ents[i].inv = 0.0;
                    self.hurt(i, 5.0, -1, false);
                }
            }
        }
    }

    fn cleanup(&mut self, dt: f32) {
        for e in self.ents.iter_mut() {
            if !e.alive && !e.gone && e.kind != kind::AVATAR {
                e.t += dt;
                if e.t > 2.2 {
                    e.gone = true;
                }
            }
        }
        if self.ents.len() > MAX_ENTS - 20 {
            self.ents.retain(|e| !e.gone);
        } else {
            self.ents.retain(|e| !(e.gone && (e.kind == kind::PROJ || e.kind == kind::PICKUP)));
        }
    }

    // ---------------------------------------------------------------- end
    pub fn finish(&mut self, bank: i8) {
        if self.over {
            return;
        }
        self.over = true;
        self.winner = bank;
        let human_bank = self.players.first().map(|p| p.bank as i8).unwrap_or(0);
        self.emit([ev::BANNER, if bank == human_bank { ev::B_WIN } else { ev::B_LOSE }, bank as f32, 0.0, 0.0]);
    }

    pub fn bank_alive(&self, b: usize) -> bool {
        !self.banks[b].lost
            && self.players.iter().any(|p| {
                p.bank == b && !p.out && (self.g.respawn > 0.0 || self.idx(p.ent).map(|i| self.ents[i].alive).unwrap_or(false))
            })
    }

    /// objective progress of bank b in [0, 1]
    pub fn progress(&self, b: usize) -> f32 {
        let g = &self.g;
        let bk = &self.banks[b];
        let p = match g.win {
            win::SCORE => bk.score / g.win_n,
            win::KILL => bk.kills[g.win_a as usize] / g.win_n,
            win::SURVIVE => self.t / g.win_n.min(g.time),
            win::RESOURCE => bk.res[0] / g.win_n,
            win::DESTROY => {
                // nothing spawned yet (a boss that arrives later) → nothing destroyed yet
                let total = self.arch_spawned[g.win_a as usize];
                if total < 1.0 {
                    0.0
                } else {
                    1.0 - self.count_arch(g.win_a as usize) as f32 / total
                }
            }
            win::LAST_STANDING => {
                let alive = (0..self.banks.len()).filter(|&x| self.bank_alive(x)).count() as f32;
                let n = self.banks.len().max(2) as f32;
                (n - alive) / (n - 1.0)
            }
            win::BUILD => bk.built / g.win_n,
            win::SOLVE => self.covered() as f32 / self.target_cells.len().max(1) as f32,
            _ => 0.0,
        };
        p.clamp(0.0, 1.0)
    }

    fn check_end(&mut self) {
        if self.over {
            return;
        }
        let g = &self.g;
        // debt (needs / colony)
        if g.lose_on_debt == 1 {
            for b in 0..self.banks.len() {
                if self.banks[b].res[0] < 0.0 && !self.banks[b].lost {
                    if g.mode == mode::COOP {
                        return self.finish(-1);
                    }
                    self.banks[b].lost = true;
                }
            }
        }
        let alive: Vec<usize> = (0..self.banks.len()).filter(|&b| self.bank_alive(b)).collect();
        if g.mode == mode::COOP && alive.is_empty() {
            return self.finish(-1);
        }
        if g.win == win::LAST_STANDING || g.mode != mode::COOP {
            if alive.len() == 1 && self.banks.len() > 1 && (g.win == win::LAST_STANDING || g.respawn == 0.0) {
                return self.finish(alive[0] as i8);
            }
            if alive.is_empty() {
                return self.finish(-1);
            }
        }
        if g.win != win::SURVIVE && g.win != win::LAST_STANDING {
            for &b in &alive {
                if self.progress(b) >= 1.0 {
                    return self.finish(b as i8);
                }
            }
        }
        if g.win == win::SURVIVE && self.t >= g.win_n.min(g.time) {
            return self.finish(*alive.first().unwrap_or(&0) as i8);
        }
        if self.t >= g.time {
            if g.mode == mode::COOP {
                return self.finish(-1);
            }
            // competitive: best progress, then score; a tie is a draw
            let key = |b: usize| self.progress(b) * 1000.0 + self.banks[b].score;
            let mut ranked: Vec<usize> = alive.clone();
            ranked.sort_by(|&a, &b| key(b).partial_cmp(&key(a)).unwrap());
            let w = match ranked.as_slice() {
                [] => -1,
                [a] => *a as i8,
                [a, b, ..] => {
                    if (key(*a) - key(*b)).abs() < 1e-3 {
                        -1
                    } else {
                        *a as i8
                    }
                }
            };
            return self.finish(w);
        }
    }
}
