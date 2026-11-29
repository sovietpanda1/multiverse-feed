use mvrs_genesis::{gen, sim::{bot, Game}};
fn main() {
    let g = gen::sample(11, 1000, 0.4);
    let mut game = Game::new(&g, 5, &[], &vec![bot::SKILLED; g.seats as usize]);
    for e in &game.ents { println!("id {} kind {} arch {} alive {} gone {} at {:.1},{:.1}", e.id, e.kind, e.arch, e.alive, e.gone, e.x, e.y); }
    game.tick(1.0/15.0);
    println!("after 1 tick:");
    for e in &game.ents { println!("id {} kind {} arch {} alive {} gone {} at {:.1},{:.1}", e.id, e.kind, e.arch, e.alive, e.gone, e.x, e.y); }
}
