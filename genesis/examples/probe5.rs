use mvrs_genesis::{eval, grid};
use std::time::Instant;
fn main() {
    for &(n, d) in &[(1usize, 0.3f32), (2, 0.5), (3, 0.7), (3, 0.9)] {
        let t = Instant::now();
        let mut push = 0;
        for s in 0..10u32 { push += grid::generate(s * 31 + 7, 10, 10, n, d).pushes; }
        println!("generate n={n} d={d}: {:.1} ms/level, avg pushes {:.1}", t.elapsed().as_secs_f64() * 100.0, push as f32 / 10.0);
    }
    for s in 0..5u32 {
        let t = Instant::now();
        let r = eval::search(8, 300 + s, 0.5, 8, 2, 6);
        println!("puzzle search {s}: {:.0} ms, chosen grid={}", t.elapsed().as_secs_f64() * 1000.0, r.all[r.best].g.grid);
    }
}
