use mvrs_genesis::{eval, genome::*};
fn main() {
    for seed in [4242u32, 7, 99] {
        let s = eval::search(8, seed, 0.4, 8, 1, 4);
        for (i, c) in s.all.iter().enumerate() {
            let combo = c.g.rules().iter().any(|r| r.when == when::CHAIN);
            println!("seed {seed} #{i:2} gen {} fit {:.2} valid {} combo {} win s/n/i {}/{}/{}", c.gen, c.e.fitness, c.e.valid, combo, c.e.win_skilled, c.e.win_novice, c.e.win_idle);
        }
    }
}
