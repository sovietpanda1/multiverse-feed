use mvrs_genesis::{genome::*, sim::{bot, Game}};
fn main() {
    let mut g = Genome { genre: 8, layout: layout::ARENA, w: 16, h: 16, density: 0.03, mode: mode::TEAMS, seats: 4, time: 70.0, respawn: 2.0, id: 7, ..Genome::default() };
    let pt = g.push_arch(Arch { role: role::GOAL, behav: behav::STATIC, look: look::COLUMN, place: place::RANDOM, hp: 999.0, radius: 0.5, init: 3.0, cap: 3.0, ..Default::default() }).unwrap();
    g.push_rule(Rule { when: when::TOUCH, a: pt, then: then::CLAIM, b: 0, n: 0.0, t: 0.0 });
    g.push_rule(Rule { when: when::EVERY, a: pt, then: then::SCORE, b: 0, n: 1.0, t: 2.0 });
    g.win = win::SCORE; g.win_n = 30.0;
    for seed in 0..4u32 {
        let mut game = Game::new(&g, seed, &[], &[bot::SKILLED, bot::NOVICE, bot::SKILLED, bot::NOVICE]);
        game.record = false;
        let mut k = 0;
        while !game.over && game.t < 71.0 {
            game.tick(1.0 / 15.0); k += 1;
            if k % 150 == 0 {
                let owners: Vec<i8> = game.ents.iter().filter(|e| e.arch == pt as i8).map(|e| e.owner).collect();
                let pos: Vec<(f32,f32)> = game.players.iter().map(|p| game.ents.iter().find(|e| e.id == p.ent).map(|e| (e.x.round(), e.y.round())).unwrap()).collect();
                println!("seed {seed} t {:4.0} banks {:?} owners {:?} pos {:?}", game.t, game.banks.iter().map(|b| b.score).collect::<Vec<_>>(), owners, pos);
            }
        }
        println!("seed {seed} END winner {} t {:.0}", game.winner, game.t);
    }
}
