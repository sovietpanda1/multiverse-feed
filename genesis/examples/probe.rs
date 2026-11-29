use mvrs_genesis::{gen, sim::{bot, Game, kind}, eval};
fn main() {
    let genre: u8 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(11);
    for seed in 0..4u32 {
        let g = gen::sample(genre, 1000 + seed, 0.4);
        println!("seed {seed}: mode {} seats {} win {} win_a {} n {} time {} archs {:?}", g.mode, g.seats, g.win, g.win_a, g.win_n, g.time,
            g.archs().iter().map(|a| (a.role, a.behav, a.init, a.every, a.hp as i32)).collect::<Vec<_>>());
        println!("   abilities {:?}", g.abilities().iter().map(|a| (a.kind, a.trig, a.power, a.range)).collect::<Vec<_>>());
        println!("   rules {:?}", g.rules().iter().map(|r| (r.when, r.a, r.then, r.n)).collect::<Vec<_>>());
        let mut game = Game::new(&g, 5, &[], &vec![bot::SKILLED; g.seats as usize]);
        game.record = false;
        let mut k = 0;
        while !game.over && game.t < g.time + 1.0 {
            game.tick(eval::EVAL_DT);
            k += 1;
            if k % 150 == 0 {
                let ball = game.ents.iter().find(|e| e.kind == kind::BALL).map(|e| (e.x, e.y));
                let alive = game.ents.iter().filter(|e| e.alive && e.kind == kind::MOB).count();
                let p0 = game.ents.iter().find(|e| e.id == game.players[0].ent).map(|e| (e.x, e.y, e.hp, e.alive));
                println!("   t {:5.1} scores {:?} ball {:?} mobs {} p0 {:?} prog {:.2} m {:?}", game.t, game.banks.iter().map(|b| b.score).collect::<Vec<_>>(), ball, alive, p0, game.progress(0), (game.m.hits, game.m.kills));
            }
        }
        println!("   END over {} winner {} t {:.1}", game.over, game.winner, game.t);
        let e = eval::evaluate(&g);
        println!("   eval fit {:.2} s/n/i {}/{}/{} valid {}", e.fitness, e.win_skilled, e.win_novice, e.win_idle, e.valid);
    }
}
