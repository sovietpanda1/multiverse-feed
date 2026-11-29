//! ============================================================================
//!  Grid puzzles (push-the-crates) — generated, solved and played in Rust.
//!
//!  Generation by REVERSE PLAY (after Murase et al. 1996; Taylor & Parberry 2011):
//!  start with every crate on its target, then walk the player backwards, PULLING
//!  crates. Each pull is the exact inverse of a push, so every generated level is
//!  solvable by construction. The forward solver then measures how hard it really is
//!  (optimal pushes) and the generator keeps the hardest level within budget.
//!
//!  Solver: breadth-first search over PUSHES (not steps). A state is the sorted crate
//!  cells + the player's reachable region (normalised to its smallest cell), so all
//!  walking between pushes collapses into one state. Dead squares (non-target corners)
//!  are pruned. The solution is expanded back into single steps for the bots.
//! ============================================================================
use crate::rng::{hash32, Rng};
use std::collections::{HashSet, VecDeque};

pub const DIRS: [(i32, i32); 4] = [(0, -1), (1, 0), (0, 1), (-1, 0)];
/// 4 crates cost ~7× the solve time of 3 for ~10% more pushes — not worth it on a phone
pub const MAX_CRATES: usize = 3;

#[derive(Clone, Debug)]
pub struct Level {
    pub w: usize,
    pub h: usize,
    /// 1 = wall
    pub walls: Vec<u8>,
    pub targets: Vec<u16>,
    pub crates: Vec<u16>,
    pub player: u16,
    /// optimal number of pushes / steps of the found solution
    pub pushes: u32,
    pub moves: u32,
    /// the solution as directions (0 up, 1 right, 2 down, 3 left)
    pub plan: Vec<u8>,
}

#[inline]
fn step(w: usize, c: u16, d: u8) -> u16 {
    let (dx, dy) = DIRS[d as usize];
    ((c as i32) + dx + dy * w as i32) as u16
}

/// cells reachable by walking (crates block), and the smallest of them
fn reach(w: usize, walls: &[u8], crates: &[u16], from: u16, seen: &mut Vec<bool>) -> u16 {
    seen.iter_mut().for_each(|s| *s = false);
    let mut q = vec![from];
    seen[from as usize] = true;
    let mut min = from;
    while let Some(c) = q.pop() {
        if c < min {
            min = c;
        }
        for d in 0..4u8 {
            let n = step(w, c, d);
            if walls[n as usize] == 1 || seen[n as usize] || crates.contains(&n) {
                continue;
            }
            seen[n as usize] = true;
            q.push(n);
        }
    }
    min
}

/// shortest walking path (directions) avoiding walls and crates
pub fn walk(w: usize, walls: &[u8], crates: &[u16], from: u16, to: u16) -> Option<Vec<u8>> {
    if from == to {
        return Some(Vec::new());
    }
    let mut prev = vec![u16::MAX; walls.len()];
    let mut pdir = vec![0u8; walls.len()];
    let mut q = VecDeque::from([from]);
    prev[from as usize] = from;
    while let Some(c) = q.pop_front() {
        if c == to {
            break;
        }
        for d in 0..4u8 {
            let n = step(w, c, d);
            if walls[n as usize] == 1 || prev[n as usize] != u16::MAX || crates.contains(&n) {
                continue;
            }
            prev[n as usize] = c;
            pdir[n as usize] = d;
            q.push_back(n);
        }
    }
    if prev[to as usize] == u16::MAX {
        return None;
    }
    let mut out = Vec::new();
    let mut c = to;
    while c != from {
        out.push(pdir[c as usize]);
        c = prev[c as usize];
    }
    out.reverse();
    Some(out)
}

fn dead_squares(w: usize, h: usize, walls: &[u8], targets: &[u16]) -> Vec<bool> {
    let mut dead = vec![false; w * h];
    for c in 0..w * h {
        if walls[c] == 1 || targets.contains(&(c as u16)) {
            continue;
        }
        let wall = |d: u8| walls[step(w, c as u16, d) as usize] == 1;
        // a crate in a corner can never leave it
        if (wall(0) || wall(2)) && (wall(1) || wall(3)) {
            dead[c] = true;
        }
    }
    dead
}

fn key(norm: u16, crates: &[u16]) -> u64 {
    let mut k = norm as u64;
    for (i, &c) in crates.iter().enumerate() {
        k |= (c as u64 + 1) << (9 + 9 * i);
    }
    k
}

/// Solve by BFS over pushes. Returns the step-by-step plan and the number of pushes.
pub fn solve(w: usize, h: usize, walls: &[u8], targets: &[u16], crates0: &[u16], player: u16, cap: usize) -> Option<(Vec<u8>, u32)> {
    let on = |cs: &[u16]| cs.iter().all(|c| targets.contains(c));
    let mut crates: Vec<u16> = crates0.to_vec();
    crates.sort_unstable();
    if on(&crates) {
        return Some((Vec::new(), 0));
    }
    let dead = dead_squares(w, h, walls, targets);
    let mut seen = vec![false; w * h];
    let mut cur = vec![false; w * h];
    // node: crates, player position after the push, parent index, push (from cell, dir)
    let mut nodes: Vec<(Vec<u16>, u16, usize, u16, u8)> = Vec::new();
    let mut visited: HashSet<u64> = HashSet::new();
    let norm = reach(w, walls, &crates, player, &mut seen);
    visited.insert(key(norm, &crates));
    nodes.push((crates.clone(), player, usize::MAX, 0, 0));
    let mut head = 0;
    let mut goal = None;
    'bfs: while head < nodes.len() && nodes.len() < cap {
        let (cs, pl, ..) = nodes[head].clone();
        // the current node's reachable region, kept in its own buffer (successors use `seen`)
        reach(w, walls, &cs, pl, &mut cur);
        for i in 0..cs.len() {
            for d in 0..4u8 {
                let from = step(w, cs[i], (d + 2) % 4); // the player stands behind the crate
                let to = step(w, cs[i], d);
                if !cur[from as usize] || walls[to as usize] == 1 || dead[to as usize] || cs.contains(&to) {
                    continue;
                }
                let mut next = cs.clone();
                next[i] = to;
                next.sort_unstable();
                let np = cs[i];
                let n_norm = reach(w, walls, &next, np, &mut seen);
                let k = key(n_norm, &next);
                if !visited.insert(k) {
                    continue;
                }
                nodes.push((next.clone(), np, head, from, d));
                if on(&next) {
                    goal = Some(nodes.len() - 1);
                    break 'bfs;
                }
            }
        }
        head += 1;
    }
    let mut at = goal?;
    // reconstruct pushes, then expand into steps
    let mut pushes: Vec<(u16, u8)> = Vec::new();
    while nodes[at].2 != usize::MAX {
        pushes.push((nodes[at].3, nodes[at].4));
        at = nodes[at].2;
    }
    pushes.reverse();
    let mut plan = Vec::new();
    let mut cs: Vec<u16> = crates0.to_vec();
    let mut pl = player;
    for &(from, d) in &pushes {
        plan.extend(walk(w, walls, &cs, pl, from)?);
        plan.push(d);
        let c = step(w, from, d);
        let i = cs.iter().position(|&x| x == c)?;
        cs[i] = step(w, c, d);
        pl = c;
    }
    Some((plan, pushes.len() as u32))
}

fn connected(w: usize, walls: &[u8]) -> bool {
    let open: Vec<usize> = (0..walls.len()).filter(|&c| walls[c] == 0).collect();
    let Some(&s) = open.first() else { return false };
    let mut seen = vec![false; walls.len()];
    let mut q = vec![s];
    seen[s] = true;
    let mut n = 0;
    while let Some(c) = q.pop() {
        n += 1;
        for d in 0..4u8 {
            let x = step(w, c as u16, d) as usize;
            if walls[x] == 0 && !seen[x] {
                seen[x] = true;
                q.push(x);
            }
        }
    }
    n == open.len()
}

/// Generate a solvable level: `difficulty` ∈ [0,1] sets the reverse-walk length and the
/// minimum pushes; the hardest of several attempts within the solver budget wins.
pub fn generate(seed: u32, w: usize, h: usize, n_crates: usize, difficulty: f32) -> Level {
    let (w, h) = (w.clamp(7, 12), h.clamp(7, 12));
    let n = n_crates.clamp(1, MAX_CRATES);
    let min_push = (2.0 + 4.0 * difficulty).round() as u32;
    let mut best: Option<Level> = None;
    for attempt in 0..12u32 {
        let mut r = Rng::new(hash32(seed ^ attempt.wrapping_mul(0x9e37_79b9)));
        let mut walls = vec![0u8; w * h];
        for x in 0..w {
            walls[x] = 1;
            walls[(h - 1) * w + x] = 1;
        }
        for y in 0..h {
            walls[y * w] = 1;
            walls[y * w + w - 1] = 1;
        }
        // interior walls that keep the room connected
        let inner = ((w - 2) * (h - 2)) as f32;
        for _ in 0..(inner * r.range(0.08, 0.18)) as usize {
            let c = (1 + r.below(h as u32 - 2) as usize) * w + 1 + r.below(w as u32 - 2) as usize;
            walls[c] = 1;
            if !connected(w, &walls) {
                walls[c] = 0;
            }
        }
        let open: Vec<u16> = (0..w * h).filter(|&c| walls[c] == 0).map(|c| c as u16).collect();
        // targets: open cells with at least 3 open neighbours (crates must be pullable off them)
        let roomy: Vec<u16> = open.iter().copied().filter(|&c| (0..4u8).filter(|&d| walls[step(w, c, d) as usize] == 0).count() >= 3).collect();
        if roomy.len() < n + 2 {
            continue;
        }
        let mut targets: Vec<u16> = Vec::new();
        while targets.len() < n {
            let c = roomy[r.below(roomy.len() as u32) as usize];
            if !targets.contains(&c) {
                targets.push(c);
            }
        }
        let mut crates = targets.clone();
        let mut player = open[r.below(open.len() as u32) as usize];
        while crates.contains(&player) {
            player = open[r.below(open.len() as u32) as usize];
        }
        // reverse play: walk and pull
        let steps = (60.0 + 260.0 * difficulty) as usize;
        for _ in 0..steps {
            let d = r.below(4) as u8;
            let next = step(w, player, d);
            if walls[next as usize] == 1 || crates.contains(&next) {
                continue;
            }
            let behind = step(w, player, (d + 2) % 4);
            if let Some(i) = crates.iter().position(|&c| c == behind) {
                if r.chance(0.65) {
                    crates[i] = player; // pulled along
                }
            }
            player = next;
        }
        if crates.iter().all(|c| targets.contains(c)) {
            continue;
        }
        let Some((plan, pushes)) = solve(w, h, &walls, &targets, &crates, player, 12_000 * n) else { continue };
        let lvl = Level { w, h, walls, targets, crates, player, pushes, moves: plan.len() as u32, plan };
        let better = best.as_ref().map(|b| (lvl.pushes, lvl.moves) > (b.pushes, b.moves)).unwrap_or(true);
        if better {
            best = Some(lvl);
        }
        if best.as_ref().map(|b| b.pushes >= min_push).unwrap_or(false) {
            break;
        }
    }
    best.unwrap_or_else(|| {
        // degenerate fallback: a corridor with one push (still solvable)
        let mut walls = vec![1u8; w * h];
        for x in 1..w - 1 {
            walls[(h / 2) * w + x] = 0;
        }
        let row = (h / 2) * w;
        let (player, crate_, target) = ((row + 1) as u16, (row + 2) as u16, (row + 3) as u16);
        Level { w, h, walls, targets: vec![target], crates: vec![crate_], player, pushes: 1, moves: 1, plan: vec![1] }
    })
}

thread_local! {
    static CACHE: std::cell::RefCell<Vec<(u64, Level)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// the level of a genome is part of the game: cached so playtests, live play and server replay share it
pub fn level_for(id: u32, w: usize, h: usize, n: usize, difficulty: f32) -> Level {
    let k = (id as u64) | ((w as u64) << 32) | ((h as u64) << 40) | ((n as u64) << 48) | (((difficulty * 100.0) as u64) << 52);
    if let Some(l) = CACHE.with(|c| c.borrow().iter().find(|(kk, _)| *kk == k).map(|(_, l)| l.clone())) {
        return l;
    }
    let l = generate(id, w, h, n, difficulty);
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() > 64 {
            c.remove(0);
        }
        c.push((k, l.clone()));
    });
    l
}

#[cfg(test)]
mod tests {
    use super::*;

    /// replay a plan with push rules; true when every crate ends on a target
    fn check(l: &Level) -> bool {
        let mut cs = l.crates.clone();
        let mut p = l.player;
        for &d in &l.plan {
            let n = step(l.w, p, d);
            if l.walls[n as usize] == 1 {
                return false;
            }
            if let Some(i) = cs.iter().position(|&c| c == n) {
                let b = step(l.w, n, d);
                if l.walls[b as usize] == 1 || cs.contains(&b) {
                    return false;
                }
                cs[i] = b;
            }
            p = n;
        }
        cs.iter().all(|c| l.targets.contains(c))
    }

    #[test]
    fn generated_levels_are_solvable_and_the_plan_solves_them() {
        let mut total = 0;
        for seed in 0..30u32 {
            for &(n, d) in &[(1usize, 0.2f32), (2, 0.5), (3, 0.8)] {
                let l = generate(seed * 7 + 1, 9, 10, n, d);
                assert!(check(&l), "seed {seed}: the solver's plan must actually solve the level");
                assert!(l.pushes >= 1 && l.moves as usize == l.plan.len());
                total += l.pushes;
            }
        }
        eprintln!("avg optimal pushes {:.1}", total as f32 / 90.0);
    }

    #[test]
    fn harder_settings_give_harder_levels() {
        let avg = |n: usize, d: f32| (0..20u32).map(|s| generate(s * 13 + 5, 10, 10, n, d).pushes as f32).sum::<f32>() / 20.0;
        let (easy, hard) = (avg(1, 0.1), avg(3, 0.9));
        eprintln!("pushes: easy {easy:.1} · hard {hard:.1}");
        assert!(hard > easy * 1.5);
    }

    #[test]
    fn solver_finds_the_optimum_on_a_known_level() {
        // ########
        // #@ $ . #     one push to the right after walking two steps
        // ########
        let w = 8;
        let h = 3;
        let mut walls = vec![1u8; w * h];
        for x in 1..7 {
            walls[w + x] = 0;
        }
        let (plan, pushes) = solve(w, h, &walls, &[(w + 5) as u16], &[(w + 3) as u16], (w + 1) as u16, 1000).unwrap();
        assert_eq!(pushes, 2);
        assert_eq!(plan, vec![1, 1, 1]);
    }
}
