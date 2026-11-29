//! ============================================================================
//!  Game genome — a complete micro-game as DATA (no hand-written game code).
//!
//!  Inspired by VGDL (Schaul 2013; Perez-Liebana et al., GVGAI): a game is a set of
//!  sprite archetypes, the avatar's abilities, interaction rules ("when X then Y")
//!  and termination conditions. The generator (gen.rs) samples genomes from
//!  per-genre priors, the playtester (eval.rs) plays them with bots, and the VM
//!  (sim.rs) runs the winner. Every genome is a fixed-size f32 array so it can
//!  travel through the ring slot / network / JS without a serializer.
//! ============================================================================

pub const MAX_AB: usize = 3;
pub const MAX_ARCH: usize = 6;
pub const MAX_RULE: usize = 10;
pub const MAX_RES: usize = 3;

// ---------------------------------------------------------------- enums (u8 codes, shared with TS)
pub mod layout {
    pub const ARENA: u8 = 0;
    pub const SCATTER: u8 = 1;
    pub const ROOMS: u8 = 2;
    pub const FIELD: u8 = 3;
    pub const LANES: u8 = 4;
    pub const N: u8 = 5;
}
pub mod camera {
    pub const TOPDOWN: u8 = 0;
    pub const THIRD: u8 = 1;
    pub const FIRST: u8 = 2;
    pub const OVERVIEW: u8 = 3;
}
pub mod mode {
    /// every player on team 0 against the world
    pub const COOP: u8 = 0;
    /// every player for themself
    pub const FFA: u8 = 1;
    /// two teams (0 vs 1)
    pub const TEAMS: u8 = 2;
}
pub mod role {
    pub const FOE: u8 = 0;
    pub const BOSS: u8 = 1;
    pub const PICKUP: u8 = 2;
    pub const RESOURCE: u8 = 3;
    pub const STRUCTURE: u8 = 4;
    pub const ALLY: u8 = 5;
    pub const HAZARD: u8 = 6;
    pub const BALL: u8 = 7;
    pub const GOAL: u8 = 8;
    /// a hostile structure of the world team (enemy HQ / nest)
    pub const LAIR: u8 = 9;
    /// pushable block (grid puzzles)
    pub const CRATE: u8 = 10;
    /// where crates must end up (grid puzzles; walkable)
    pub const TARGET: u8 = 11;
    pub const N: u8 = 12;
}
pub mod behav {
    pub const CHASE: u8 = 0;
    pub const WANDER: u8 = 1;
    pub const FLEE: u8 = 2;
    pub const STATIC: u8 = 3;
    pub const SHOOTER: u8 = 4;
    pub const PATROL: u8 = 5;
    /// sleeps until an enemy comes close, then chases
    pub const GUARD: u8 = 6;
    pub const N: u8 = 7;
}
pub mod place {
    pub const EDGE: u8 = 0;
    pub const RANDOM: u8 = 1;
    pub const CENTER: u8 = 2;
    /// far side (team 1 / enemy side)
    pub const FAR: u8 = 3;
    /// near the players' spawn (team 0 side)
    pub const NEAR: u8 = 4;
    pub const N: u8 = 5;
}
pub mod ab {
    pub const SHOOT: u8 = 0;
    pub const MELEE: u8 = 1;
    pub const NOVA: u8 = 2;
    pub const DASH: u8 = 3;
    pub const HEAL: u8 = 4;
    pub const BUILD: u8 = 5;
    pub const KICK: u8 = 6;
    pub const SUMMON: u8 = 7;
    pub const HARVEST: u8 = 8;
    /// take back your last grid move
    pub const UNDO: u8 = 9;
    pub const N: u8 = 10;
}
pub mod trig {
    pub const AUTO: u8 = 0;
    pub const A1: u8 = 1;
    pub const A2: u8 = 2;
}
pub mod when {
    /// an avatar touches an entity of archetype `a`
    pub const TOUCH: u8 = 0;
    /// a player kills an entity of archetype `a`
    pub const KILL: u8 = 1;
    /// every `t` seconds (per owned structure of `a` when `a` is a structure)
    pub const EVERY: u8 = 2;
    /// an avatar stays near `a` for `t` seconds (capture)
    pub const HOLD: u8 = 3;
    /// the ball enters a goal of archetype `a`
    pub const BALL_IN: u8 = 4;
    /// an entity of archetype `a` is destroyed by the world (not by a player)
    pub const LOST: u8 = 5;
    /// an avatar carrying archetype `t` (255 = anything) reaches an entity of archetype `a`
    pub const DELIVER: u8 = 6;
    /// an avatar touches `a` again within `t` seconds of the previous `a` (combo; n scales with the chain)
    pub const CHAIN: u8 = 7;
    pub const N: u8 = 8;
}
pub mod then {
    pub const SCORE: u8 = 0;
    /// resource `b` += n
    pub const RES: u8 = 1;
    pub const HURT: u8 = 2;
    pub const HEAL: u8 = 3;
    /// spawn n of archetype `b`
    pub const SPAWN: u8 = 4;
    pub const HASTE: u8 = 5;
    pub const WIN: u8 = 6;
    pub const LOSE: u8 = 7;
    /// remove the touched entity
    pub const CONSUME: u8 = 8;
    /// level up the touched structure for n of resource 0
    pub const UPGRADE: u8 = 9;
    /// the touched / held entity now belongs to the player (and pays them via EVERY rules)
    pub const CLAIM: u8 = 10;
    /// pick the touched entity up (one at a time; dropped when the carrier falls)
    pub const CARRY: u8 = 11;
    pub const N: u8 = 12;
}
pub mod win {
    pub const SCORE: u8 = 0;
    /// kill `n` of archetype `a`
    pub const KILL: u8 = 1;
    pub const SURVIVE: u8 = 2;
    /// resource 0 ≥ n
    pub const RESOURCE: u8 = 3;
    /// destroy every entity of archetype `a` (lair / boss)
    pub const DESTROY: u8 = 4;
    pub const LAST_STANDING: u8 = 5;
    /// build `n` structures
    pub const BUILD: u8 = 6;
    /// every target covered by a crate (grid puzzles)
    pub const SOLVE: u8 = 7;
    pub const N: u8 = 8;
}

/// Looks = the 3D asset catalogue on the client (src/three/assets.ts). Index = code.
pub mod look {
    pub const FIGHTER: u8 = 0;
    pub const ROGUE: u8 = 1;
    pub const WIZARD: u8 = 2;
    pub const CLERIC: u8 = 3;
    pub const SKEL_MINION: u8 = 4;
    pub const SKEL_WARRIOR: u8 = 5;
    pub const SKEL_ROGUE: u8 = 6;
    pub const SKEL_MAGE: u8 = 7;
    pub const BOLT: u8 = 8;
    pub const ARROW: u8 = 9;
    pub const POTION: u8 = 10;
    pub const CRATE: u8 = 11;
    pub const CHEST: u8 = 12;
    pub const BALL: u8 = 13;
    pub const BARREL: u8 = 14;
    pub const COLUMN: u8 = 15;
    pub const BLOCK: u8 = 16;
    pub const BUILDING: u8 = 17;
    pub const GEM: u8 = 18;
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ability {
    pub kind: u8,
    pub trig: u8,
    pub cd: f32,
    pub power: f32,
    pub range: f32,
    /// cost in resource 0 (build / summon)
    pub cost: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Arch {
    pub role: u8,
    pub behav: u8,
    pub look: u8,
    pub place: u8,
    pub hp: f32,
    pub speed: f32,
    pub dmg: f32,
    pub radius: f32,
    /// score / resource yield / production per tick of a rule
    pub value: f32,
    /// spawned at start
    pub init: f32,
    /// seconds between spawn waves (0 = never)
    pub every: f32,
    /// entities per wave
    pub per: f32,
    /// wave growth per wave (multiplier − 1)
    pub growth: f32,
    /// max alive at once
    pub cap: f32,
    /// ranged attack interval (shooters, towers)
    pub fire_cd: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rule {
    pub when: u8,
    pub a: u8,
    pub then: u8,
    pub b: u8,
    pub n: f32,
    pub t: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Genome {
    pub genre: u8,
    pub layout: u8,
    pub w: u8,
    pub h: u8,
    pub density: f32,
    pub camera: u8,
    pub mode: u8,
    pub seats: u8,
    pub hp: f32,
    pub speed: f32,
    pub look: u8,
    pub n_ab: u8,
    pub abilities: [Ability; MAX_AB],
    pub n_arch: u8,
    pub archs: [Arch; MAX_ARCH],
    pub n_rule: u8,
    pub rules: [Rule; MAX_RULE],
    pub n_res: u8,
    pub res_start: f32,
    pub win: u8,
    pub win_a: u8,
    pub win_n: f32,
    pub time: f32,
    /// seconds to respawn (0 = a fallen avatar is out)
    pub respawn: f32,
    pub difficulty: f32,
    /// battle-royale zone: seconds for the safe circle to close (0 = no zone)
    pub zone: f32,
    /// d20 resolution for attacks (hit vs AC, natural 20 crits)
    pub dice: u8,
    /// losing when resource 0 drops below zero (colony / needs)
    pub lose_on_debt: u8,
    /// grid mode: one cell per step, crates are pushed (the level is generated from the genome)
    pub grid: u8,
    /// generation lineage (for the lab UI)
    pub id: u32,
    pub parent: u32,
}

impl Default for Genome {
    fn default() -> Self {
        Genome {
            genre: 0,
            layout: layout::ARENA,
            w: 18,
            h: 18,
            density: 0.05,
            camera: camera::TOPDOWN,
            mode: mode::COOP,
            seats: 1,
            hp: 100.0,
            speed: 3.2,
            look: look::FIGHTER,
            n_ab: 0,
            abilities: [Ability::default(); MAX_AB],
            n_arch: 0,
            archs: [Arch::default(); MAX_ARCH],
            n_rule: 0,
            rules: [Rule::default(); MAX_RULE],
            n_res: 0,
            res_start: 0.0,
            win: win::SCORE,
            win_a: 0,
            win_n: 10.0,
            time: 75.0,
            respawn: 0.0,
            difficulty: 0.4,
            zone: 0.0,
            dice: 0,
            lose_on_debt: 0,
            grid: 0,
            id: 0,
            parent: 0,
        }
    }
}

// ---------------------------------------------------------------- flat f32 encoding
pub const HDR: usize = 32;
pub const AB_F: usize = 6;
pub const ARCH_F: usize = 15;
pub const RULE_F: usize = 6;
pub const AB_OFF: usize = HDR;
pub const ARCH_OFF: usize = AB_OFF + MAX_AB * AB_F; // 50
pub const RULE_OFF: usize = ARCH_OFF + MAX_ARCH * ARCH_F; // 140
pub const GENOME_FLOATS: usize = RULE_OFF + MAX_RULE * RULE_F; // 200
pub const GENOME_MAGIC: f32 = 4242.0;
pub const GENOME_VERSION: f32 = 1.0;

impl Genome {
    pub fn abilities(&self) -> &[Ability] {
        &self.abilities[..self.n_ab as usize]
    }
    pub fn archs(&self) -> &[Arch] {
        &self.archs[..self.n_arch as usize]
    }
    pub fn rules(&self) -> &[Rule] {
        &self.rules[..self.n_rule as usize]
    }
    pub fn push_ab(&mut self, a: Ability) -> bool {
        if (self.n_ab as usize) < MAX_AB {
            self.abilities[self.n_ab as usize] = a;
            self.n_ab += 1;
            true
        } else {
            false
        }
    }
    pub fn push_arch(&mut self, a: Arch) -> Option<u8> {
        if (self.n_arch as usize) < MAX_ARCH {
            self.archs[self.n_arch as usize] = a;
            self.n_arch += 1;
            Some(self.n_arch - 1)
        } else {
            None
        }
    }
    pub fn push_rule(&mut self, r: Rule) -> bool {
        if (self.n_rule as usize) < MAX_RULE {
            self.rules[self.n_rule as usize] = r;
            self.n_rule += 1;
            true
        } else {
            false
        }
    }
    pub fn remove_rule(&mut self, i: usize) {
        let n = self.n_rule as usize;
        if i >= n {
            return;
        }
        for k in i..n - 1 {
            self.rules[k] = self.rules[k + 1];
        }
        self.rules[n - 1] = Rule::default();
        self.n_rule -= 1;
    }
    pub fn find_arch(&self, r: u8) -> Option<u8> {
        self.archs().iter().position(|a| a.role == r).map(|i| i as u8)
    }
    pub fn has_ab(&self, k: u8) -> bool {
        self.abilities().iter().any(|a| a.kind == k)
    }

    pub fn write(&self, out: &mut [f32]) {
        for v in out.iter_mut().take(GENOME_FLOATS) {
            *v = 0.0;
        }
        let h = [
            GENOME_MAGIC,
            GENOME_VERSION,
            self.genre as f32,
            self.layout as f32,
            self.w as f32,
            self.h as f32,
            self.density,
            self.camera as f32,
            self.mode as f32,
            self.seats as f32,
            self.hp,
            self.speed,
            self.look as f32,
            self.n_ab as f32,
            self.n_arch as f32,
            self.n_rule as f32,
            self.n_res as f32,
            self.res_start,
            self.win as f32,
            self.win_a as f32,
            self.win_n,
            self.time,
            self.respawn,
            self.difficulty,
            self.zone,
            self.dice as f32,
            self.lose_on_debt as f32,
            (self.id & 0xffff) as f32,
            (self.id >> 16) as f32,
            (self.parent & 0xffff) as f32,
            (self.parent >> 16) as f32,
            self.grid as f32,
        ];
        out[..HDR].copy_from_slice(&h);
        for (i, a) in self.abilities.iter().enumerate() {
            let o = AB_OFF + i * AB_F;
            out[o..o + AB_F].copy_from_slice(&[a.kind as f32, a.trig as f32, a.cd, a.power, a.range, a.cost]);
        }
        for (i, a) in self.archs.iter().enumerate() {
            let o = ARCH_OFF + i * ARCH_F;
            out[o..o + ARCH_F].copy_from_slice(&[
                a.role as f32,
                a.behav as f32,
                a.look as f32,
                a.place as f32,
                a.hp,
                a.speed,
                a.dmg,
                a.radius,
                a.value,
                a.init,
                a.every,
                a.per,
                a.growth,
                a.cap,
                a.fire_cd,
            ]);
        }
        for (i, r) in self.rules.iter().enumerate() {
            let o = RULE_OFF + i * RULE_F;
            out[o..o + RULE_F].copy_from_slice(&[r.when as f32, r.a as f32, r.then as f32, r.b as f32, r.n, r.t]);
        }
    }

    /// Decode + sanitize (genomes also arrive from the network: clamp everything).
    pub fn read(v: &[f32]) -> Option<Genome> {
        if v.len() < GENOME_FLOATS || v[0] != GENOME_MAGIC || v[1] != GENOME_VERSION {
            return None;
        }
        let u = |x: f32, max: u8| -> u8 {
            if x.is_finite() && x >= 0.0 {
                (x as u32).min(max as u32) as u8
            } else {
                0
            }
        };
        let f = |x: f32, lo: f32, hi: f32| -> f32 {
            if x.is_finite() {
                x.clamp(lo, hi)
            } else {
                lo
            }
        };
        let mut g = Genome {
            genre: u(v[2], 12),
            layout: u(v[3], layout::N - 1),
            // ≥ 7: grid puzzles are small — the decoded genome must equal the generated one exactly
            w: u(v[4], 28).max(7),
            h: u(v[5], 28).max(7),
            density: f(v[6], 0.0, 0.3),
            camera: u(v[7], 3),
            mode: u(v[8], 2),
            seats: u(v[9], 10).max(1),
            hp: f(v[10], 10.0, 2000.0),
            speed: f(v[11], 1.0, 8.0),
            look: u(v[12], 3),
            n_ab: u(v[13], MAX_AB as u8),
            n_arch: u(v[14], MAX_ARCH as u8),
            n_rule: u(v[15], MAX_RULE as u8),
            n_res: u(v[16], MAX_RES as u8),
            res_start: f(v[17], 0.0, 1e5),
            win: u(v[18], win::N - 1),
            win_a: u(v[19], MAX_ARCH as u8 - 1),
            win_n: f(v[20], 1.0, 1e6),
            time: f(v[21], 15.0, 600.0),
            respawn: f(v[22], 0.0, 60.0),
            difficulty: f(v[23], 0.0, 1.0),
            zone: f(v[24], 0.0, 600.0),
            dice: u(v[25], 1),
            lose_on_debt: u(v[26], 1),
            grid: u(v[31], 1),
            id: (v[27] as u32 & 0xffff) | ((v[28] as u32 & 0xffff) << 16),
            parent: (v[29] as u32 & 0xffff) | ((v[30] as u32 & 0xffff) << 16),
            ..Genome::default()
        };
        for i in 0..g.n_ab as usize {
            let o = AB_OFF + i * AB_F;
            g.abilities[i] = Ability {
                kind: u(v[o], ab::N - 1),
                trig: u(v[o + 1], 2),
                cd: f(v[o + 2], 0.05, 30.0),
                power: f(v[o + 3], 0.0, 1000.0),
                range: f(v[o + 4], 0.3, 20.0),
                cost: f(v[o + 5], 0.0, 1e4),
            };
        }
        for i in 0..g.n_arch as usize {
            let o = ARCH_OFF + i * ARCH_F;
            g.archs[i] = Arch {
                role: u(v[o], role::N - 1),
                behav: u(v[o + 1], behav::N - 1),
                look: u(v[o + 2], 18),
                place: u(v[o + 3], place::N - 1),
                hp: f(v[o + 4], 1.0, 1e5),
                speed: f(v[o + 5], 0.0, 9.0),
                dmg: f(v[o + 6], 0.0, 1000.0),
                radius: f(v[o + 7], 0.15, 1.5),
                value: f(v[o + 8], -1e4, 1e4),
                init: f(v[o + 9], 0.0, 40.0),
                every: f(v[o + 10], 0.0, 120.0),
                per: f(v[o + 11], 0.0, 20.0),
                growth: f(v[o + 12], 0.0, 2.0),
                cap: f(v[o + 13], 0.0, 60.0),
                fire_cd: f(v[o + 14], 0.0, 30.0),
            };
        }
        for i in 0..g.n_rule as usize {
            let o = RULE_OFF + i * RULE_F;
            g.rules[i] = Rule {
                when: u(v[o], when::N - 1),
                a: { let a = u(v[o + 1], 255); if a == 255 { 255 } else { a.min(MAX_ARCH as u8 - 1) } },
                then: u(v[o + 2], then::N - 1),
                b: u(v[o + 3], MAX_ARCH as u8 - 1),
                n: f(v[o + 4], -1e4, 1e4),
                t: f(v[o + 5], 0.0, 600.0),
            };
        }
        Some(g)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip() {
        let mut g = Genome::default();
        g.push_ab(Ability { kind: ab::SHOOT, trig: trig::A1, cd: 0.3, power: 12.0, range: 7.0, cost: 0.0 });
        g.push_arch(Arch { role: role::FOE, hp: 30.0, speed: 2.0, radius: 0.35, init: 3.0, ..Default::default() });
        g.push_rule(Rule { when: when::KILL, a: 0, then: then::SCORE, b: 0, n: 1.0, t: 0.0 });
        g.id = 123456;
        g.parent = 99;
        let mut buf = [0f32; GENOME_FLOATS];
        g.write(&mut buf);
        assert_eq!(Genome::read(&buf).unwrap(), g);
    }
}

#[cfg(test)]
mod roundtrip_all {
    /// every genome the generator can produce must survive encode → decode unchanged
    /// (the client, the playtests and the server replay all work from the decoded form)
    #[test]
    fn generated_genomes_roundtrip_exactly() {
        use super::*;
        for genre in 0..13u8 {
            for seed in 0..40u32 {
                let g = crate::gen::sample(genre, seed * 977 + 3, 0.1 + (seed % 9) as f32 * 0.1);
                let mut buf = [0f32; GENOME_FLOATS];
                g.write(&mut buf);
                let back = Genome::read(&buf).expect("decodes");
                assert_eq!(back, g, "genre {genre} seed {seed}");
            }
        }
    }
}
