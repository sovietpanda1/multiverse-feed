//! ============================================================================
//!  Player preference model — what real people actually play.
//!
//!  Bots can tell whether a game WORKS (eval.rs). Only players can tell whether
//!  it is FUN. Every genome is described by which mechanics it uses (a binary
//!  feature vector); every session gives a reward (skip fast = −1 … finish and
//!  win = +1). A per-feature model learns E[reward | mechanic]:
//!
//! ```text
//!     pred(g) = tanh(b + Σ_{f ∈ g} w_f)                              linear + smooth squash, with a bias
//!     NLMS:  e = reward − pred;  w_f += η_f·e / (k+1);  b += η_b·e / (k+1)
//!            k = mechanics in g,  η_f = 1.6 / (1 + 0.05·n_f)  (decays as a feature is seen)
//! ```
//!  The bias absorbs "this player likes games in general"; the weights only carry
//!  what DISTINGUISHES the games they keep from the games they skip — so one
//!  mechanic they love moves a game's score by its full weight, not by 1/k of it.
//!
//!  The search (eval.rs) adds PREF_GAIN · pred to the selection score, so among
//!  the playable candidates it prefers the mechanics this player (and everyone,
//!  via the server's global model) keeps playing. Unseen mechanics stay at 0 —
//!  neutral, so the prior keeps exploring them.
//! ============================================================================
use crate::genome::*;

pub const NF: usize = 73;
/// weights [0..NF), counts [NF..2NF), bias, sessions
pub const PREF_FLOATS: usize = 2 * NF + 2;
pub const BIAS: usize = 2 * NF;
pub const SESSIONS: usize = 2 * NF + 1;
pub const PREF_GAIN: f32 = 0.25;

const AB0: usize = 0; // 9 ability kinds
const ROLE0: usize = AB0 + ab::N as usize; // 10 roles
const BEH0: usize = ROLE0 + role::N as usize; // 7 behaviours
const WHEN0: usize = BEH0 + behav::N as usize; // 8 triggers
const THEN0: usize = WHEN0 + when::N as usize; // 12 effects
const WIN0: usize = THEN0 + then::N as usize; // 7 win conditions
const MODE0: usize = WIN0 + win::N as usize; // 3 modes
const CAM0: usize = MODE0 + 3; // 4 cameras
const LAY0: usize = CAM0 + 4; // 5 layouts
const MISC0: usize = LAY0 + layout::N as usize; // dice, zone, debt, grid
const _: () = assert!(MISC0 + 4 == NF);

pub fn features(g: &Genome) -> [f32; NF] {
    let mut x = [0f32; NF];
    for a in g.abilities() {
        x[AB0 + a.kind as usize] = 1.0;
    }
    for a in g.archs() {
        x[ROLE0 + a.role as usize] = 1.0;
        if matches!(a.role, role::FOE | role::BOSS | role::HAZARD | role::PICKUP | role::ALLY) {
            x[BEH0 + a.behav as usize] = 1.0;
        }
    }
    for r in g.rules() {
        x[WHEN0 + r.when as usize] = 1.0;
        x[THEN0 + r.then as usize] = 1.0;
    }
    x[WIN0 + g.win as usize] = 1.0;
    x[MODE0 + (g.mode as usize).min(2)] = 1.0;
    x[CAM0 + (g.camera as usize).min(3)] = 1.0;
    x[LAY0 + (g.layout as usize).min(4)] = 1.0;
    x[MISC0] = g.dice as f32;
    x[MISC0 + 1] = (g.zone > 0.0) as u8 as f32;
    x[MISC0 + 2] = g.lose_on_debt as f32;
    x[MISC0 + 3] = g.grid as f32;
    x
}

/// true when the model has seen any feedback at all
pub fn trained(p: &[f32]) -> bool {
    p.len() >= PREF_FLOATS && p[SESSIONS] > 0.0
}

pub fn predict(p: &[f32], x: &[f32; NF]) -> f32 {
    let mut s = p[BIAS];
    for f in 0..NF {
        if x[f] > 0.0 {
            s += p[f];
        }
    }
    // tanh, not clamp: a clamp saturates games with many liked mechanics into a tie at +1,
    // and ties cannot be ranked — tanh keeps every difference visible to the search
    s.tanh()
}

/// online NLMS update; returns the prediction made before learning
pub fn update(p: &mut [f32], x: &[f32; NF], reward: f32) -> f32 {
    let r = if reward.is_finite() { reward.clamp(-1.0, 1.0) } else { 0.0 };
    let pred = predict(p, x);
    let err = r - pred;
    let k = x.iter().filter(|&&v| v > 0.0).count() as f32 + 1.0;
    for f in 0..NF {
        if x[f] > 0.0 {
            let n = p[NF + f];
            let eta = 1.6 / (1.0 + 0.05 * n);
            p[f] = (p[f] + eta * err / k).clamp(-1.0, 1.0);
            p[NF + f] = n + 1.0;
        }
    }
    let nb = p[SESSIONS];
    p[BIAS] = (p[BIAS] + 1.6 / (1.0 + 0.05 * nb) * err / k).clamp(-1.0, 1.0);
    p[SESSIONS] = nb + 1.0;
    pred
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gen::sample;

    #[test]
    fn learns_which_mechanics_a_player_keeps_playing() {
        // a player who always finishes games with a ball and skips games with a boss
        let mut p = vec![0f32; PREF_FLOATS];
        let sport = sample(11, 1, 0.4); // ball + goals
        let boss = sample(2, 1, 0.4); // ARPG boss hunt
        for _ in 0..12 {
            update(&mut p, &features(&sport), 1.0);
            update(&mut p, &features(&boss), -1.0);
        }
        assert!(predict(&p, &features(&sport)) > 0.5);
        assert!(predict(&p, &features(&boss)) < -0.2);
        assert!(p[ROLE0 + role::BALL as usize] > p[ROLE0 + role::BOSS as usize]);
    }

    #[test]
    fn untrained_model_is_neutral() {
        let p = vec![0f32; PREF_FLOATS];
        assert!(!trained(&p));
        assert_eq!(predict(&p, &features(&sample(0, 3, 0.5))), 0.0);
    }

    #[test]
    fn liked_games_do_not_saturate_into_ties() {
        let mut p = vec![0f32; PREF_FLOATS];
        let a = sample(5, 11, 0.4);
        for _ in 0..30 {
            update(&mut p, &features(&a), 1.0);
        }
        // a game sharing most mechanics but adding one more liked one must still rank higher
        let mut b = a.clone();
        b.push_rule(Rule { when: when::CHAIN, a: 0, then: then::SCORE, b: 0, n: 1.0, t: 2.0 });
        p[WHEN0 + when::CHAIN as usize] = 0.3;
        let (pa, pb) = (predict(&p, &features(&a)), predict(&p, &features(&b)));
        assert!(pa < 1.0 && pb > pa, "saturated: {pa} vs {pb}");
    }
}
