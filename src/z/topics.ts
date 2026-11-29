// ============================================================================
// Axis Z — Topic database (MGT-style genre×topic ratings + asset lexicon).
// `fit` order = GENRES: fps tps arpg rpg rts rogue tycoon sim puzzle sandbox bg sport dnd
// Ratings 1..5 like a classic "genre/topic" compatibility table.
// ============================================================================
import type { StatName } from '../core/stats';

export type Era = 'past' | 'present' | 'future';
export const ERAS: Era[] = ['past', 'present', 'future'];

export type Role = 'subject' | 'activity' | 'setting';
export type Tag =
  | 'animal' | 'cute' | 'vehicle' | 'crime' | 'scifi' | 'horror'
  | 'food' | 'nature' | 'history' | 'fantasy' | 'combat' | 'sport';

export interface Glyphed {
  name: string;
  glyph: string;
}

export interface Topic {
  id: string;
  name: string;
  role: Role;
  tags: Tag[];
  fit: number[];
  era: Record<Era, number>;
  /** Which persistent stats the theme "resonates" with → seeds synergy weight mods. */
  stat: Partial<Record<StatName, number>>;
  color: string;
  hero: Glyphed;
  foes: Glyphed[];
  loot: Glyphed[];
  stations: Glyphed[];
  adj: string[];
  noun: string[];
}

const g = (name: string, glyph: string): Glyphed => ({ name, glyph });

export const TOPICS: Topic[] = [
  { id: 'dog', name: 'Dogs', role: 'subject', tags: ['animal', 'cute'],
    fit: [2, 3, 3, 3, 2, 4, 4, 5, 4, 4, 2, 4, 3], era: { past: 0.7, present: 1, future: 0.6 },
    stat: { speed: 0.5, agility: 0.3, luck: 0.2 }, color: '#e0a458',
    hero: g('Rex the Good Boy', '🐕'), foes: [g('Alley Cat', '🐈'), g('Sewer Rat', '🐀'), g('Skunk', '🦨')],
    loot: [g('Bone', '🦴'), g('Tennis Ball', '🎾')],
    stations: [g('Kennel', '🏠'), g('Bone Bakery', '🦴'), g('Ball Factory', '🎾'), g('Grooming Salon', '🛁')],
    adj: ['Furry', 'Barking', 'Loyal', 'Waggy'], noun: ['Paws', 'Pack', 'Bark', 'Tails'] },
  { id: 'car', name: 'Cars', role: 'subject', tags: ['vehicle'],
    fit: [3, 3, 2, 2, 3, 3, 5, 5, 3, 4, 4, 5, 1], era: { past: 0.6, present: 1, future: 0.8 },
    stat: { speed: 0.6, crafting: 0.3, armor: 0.1 }, color: '#e05858',
    hero: g('Turbo', '🚗'), foes: [g('Patrol Car', '🚓'), g('Monster Truck', '🚚'), g('Roadblock', '🚧')],
    loot: [g('Fuel Can', '⛽'), g('Wrench', '🔧')],
    stations: [g('Assembly Line', '🏭'), g('Garage', '🔧'), g('Gas Station', '⛽'), g('Tire Shop', '🛞')],
    adj: ['Turbo', 'Nitro', 'Chrome', 'Burnout'], noun: ['Wheels', 'Drift', 'Garage', 'Highway'] },
  { id: 'bank_heist', name: 'Bank Heist', role: 'activity', tags: ['crime'],
    fit: [5, 5, 3, 3, 3, 4, 4, 4, 4, 3, 4, 1, 4], era: { past: 0.8, present: 1, future: 0.8 },
    stat: { luck: 0.4, agility: 0.4, damage: 0.2 }, color: '#d4af37',
    hero: g('Mastermind', '🕶️'), foes: [g('Security Guard', '👮'), g('Alarm Siren', '🚨'), g('Detective', '🕵️')],
    loot: [g('Money Bag', '💰'), g('Diamond', '💎'), g('Gold Coin', '🪙')],
    stations: [g('Lockpick Lab', '🔓'), g('Getaway Garage', '🚐'), g('Disguise Studio', '🎭'), g('Tunnel Crew', '⛏️')],
    adj: ['Heist', 'Vault', 'Grand', 'Midnight'], noun: ['Vault', 'Job', 'Score', 'Heist'] },
  { id: 'airplane', name: 'Airplanes', role: 'subject', tags: ['vehicle'],
    fit: [3, 3, 2, 2, 3, 3, 5, 5, 3, 3, 3, 2, 1], era: { past: 0.7, present: 1, future: 0.7 },
    stat: { speed: 0.5, stamina: 0.3, crafting: 0.2 }, color: '#58a6e0',
    hero: g('Ace Pilot', '✈️'), foes: [g('Storm Cloud', '⛈️'), g('Eagle', '🦅'), g('Rival Jet', '🛩️')],
    loot: [g('Fuel', '⛽'), g('Luggage', '🧳')],
    stations: [g('Runway', '🛫'), g('Baggage Hall', '🧳'), g('Hangar', '🛠️'), g('Airline Kitchen', '🍽️')],
    adj: ['Sky', 'Jet', 'Supersonic', 'Cloud'], noun: ['Wings', 'Skies', 'Airport', 'Takeoff'] },
  { id: 'space', name: 'Space', role: 'setting', tags: ['scifi'],
    fit: [5, 4, 4, 4, 5, 5, 4, 5, 3, 5, 3, 1, 3], era: { past: 0.2, present: 0.6, future: 1 },
    stat: { crafting: 0.3, luck: 0.3, stamina: 0.4 }, color: '#8b7cf6',
    hero: g('Astronaut', '🧑‍🚀'), foes: [g('Alien', '👽'), g('Comet', '☄️'), g('UFO', '🛸')],
    loot: [g('Star Shard', '⭐'), g('Crystal', '💠')],
    stations: [g('Satellite', '🛰️'), g('Launch Pad', '🚀'), g('Observatory', '🔭'), g('Space Lab', '⚗️')],
    adj: ['Cosmic', 'Galactic', 'Orbital', 'Stellar'], noun: ['Nebula', 'Orbit', 'Galaxy', 'Void'] },
  { id: 'pirates', name: 'Pirates', role: 'subject', tags: ['history', 'combat'],
    fit: [3, 4, 4, 5, 4, 5, 4, 3, 3, 4, 4, 1, 5], era: { past: 1, present: 0.4, future: 0.5 },
    stat: { damage: 0.3, luck: 0.4, stamina: 0.3 }, color: '#2f9c95',
    hero: g('Captain', '⚓'), foes: [g('Shark', '🦈'), g('Kraken', '🐙'), g('Skeleton Crew', '💀')],
    loot: [g('Doubloon', '🪙'), g('Jewel', '💎')],
    stations: [g('Shipyard', '⛵'), g('Tavern', '🍺'), g('Map Room', '🗺️'), g('Dock', '⚓')],
    adj: ['Salty', 'Buccaneer', 'Cursed', 'Jolly'], noun: ['Seas', 'Plunder', 'Treasure', 'Cove'] },
  { id: 'zombies', name: 'Zombies', role: 'setting', tags: ['horror', 'combat'],
    fit: [5, 5, 4, 3, 4, 5, 3, 4, 3, 4, 5, 1, 4], era: { past: 0.4, present: 1, future: 0.7 },
    stat: { hp: 0.4, damage: 0.3, stamina: 0.3 }, color: '#7fb04f',
    hero: g('Survivor', '🧍'), foes: [g('Zombie', '🧟'), g('Bat', '🦇'), g('Crawler', '💀')],
    loot: [g('Medkit', '💊'), g('Battery', '🔋')],
    stations: [g('Safehouse', '🏚️'), g('Greenhouse', '🌱'), g('Workshop', '🔧'), g('Pharmacy', '💊')],
    adj: ['Undead', 'Rotten', 'Last', 'Infected'], noun: ['Horde', 'Outbreak', 'Apocalypse', 'Night'] },
  { id: 'cooking', name: 'Cooking', role: 'activity', tags: ['food'],
    fit: [1, 1, 1, 2, 2, 3, 5, 5, 5, 4, 1, 2, 2], era: { past: 0.7, present: 1, future: 0.6 },
    stat: { crafting: 0.6, gathering: 0.2, speed: 0.2 }, color: '#f08a4b',
    hero: g('Chef', '👨‍🍳'), foes: [g('Kitchen Rat', '🐀'), g('Grease Fire', '🔥'), g('Fly', '🪰')],
    loot: [g('Tomato', '🍅'), g('Cheese', '🧀'), g('Egg', '🥚')],
    stations: [g('Grill', '🍳'), g('Pizza Oven', '🍕'), g('Salad Bar', '🥗'), g('Bakery', '🍰')],
    adj: ['Sizzling', 'Spicy', 'Gourmet', 'Crispy'], noun: ['Kitchen', 'Feast', 'Recipe', 'Diner'] },
  { id: 'dinosaurs', name: 'Dinosaurs', role: 'subject', tags: ['nature', 'history'],
    fit: [4, 4, 4, 3, 3, 4, 4, 4, 2, 4, 4, 2, 3], era: { past: 1, present: 0.5, future: 0.6 },
    stat: { hp: 0.5, damage: 0.4, armor: 0.1 }, color: '#5fa35a',
    hero: g('T-Rex', '🦖'), foes: [g('Raptor', '🦖'), g('Lava Blob', '🌋'), g('Brachio', '🦕')],
    loot: [g('Dino Egg', '🥚'), g('Fossil', '🦴')],
    stations: [g('Fossil Dig', '🦴'), g('Hatchery', '🥚'), g('Fern Farm', '🌿'), g('Museum', '🏛️')],
    adj: ['Jurassic', 'Primal', 'Roaring', 'Prehistoric'], noun: ['Park', 'Era', 'Roar', 'Jungle'] },
  { id: 'ninja', name: 'Ninjas', role: 'subject', tags: ['history', 'combat'],
    fit: [3, 4, 5, 4, 3, 5, 2, 2, 4, 2, 4, 3, 4], era: { past: 1, present: 0.6, future: 0.7 },
    stat: { agility: 0.6, damage: 0.3, speed: 0.1 }, color: '#c94f4f',
    hero: g('Shadow Ninja', '🥷'), foes: [g('Oni', '👺'), g('Dragon', '🐉'), g('Samurai', '⚔️')],
    loot: [g('Scroll', '📜'), g('Shuriken', '⭐')],
    stations: [g('Dojo', '🏯'), g('Scroll Library', '📜'), g('Forge', '⚒️'), g('Tea House', '🍵')],
    adj: ['Silent', 'Shadow', 'Crimson', 'Hidden'], noun: ['Blade', 'Clan', 'Shadows', 'Dojo'] },
  { id: 'robots', name: 'Robots', role: 'subject', tags: ['scifi'],
    fit: [4, 4, 3, 3, 5, 4, 5, 5, 4, 5, 3, 2, 2], era: { past: 0.3, present: 0.7, future: 1 },
    stat: { armor: 0.4, crafting: 0.4, damage: 0.2 }, color: '#7aa2c9',
    hero: g('Mech Unit', '🤖'), foes: [g('Drone', '🛸'), g('Gearbeast', '⚙️'), g('Bomb Bot', '💣')],
    loot: [g('Bolt', '🔩'), g('Battery', '🔋'), g('Chip', '💾')],
    stations: [g('Factory', '🏭'), g('Charging Bay', '🔋'), g('Chip Fab', '💾'), g('Arm Assembly', '🦾')],
    adj: ['Mecha', 'Chrome', 'Binary', 'Steel'], noun: ['Circuit', 'Uprising', 'Protocol', 'Core'] },
  { id: 'farm', name: 'Farm', role: 'setting', tags: ['nature'],
    fit: [1, 1, 2, 3, 3, 2, 5, 5, 4, 5, 1, 1, 2], era: { past: 0.8, present: 1, future: 0.5 },
    stat: { gathering: 0.6, stamina: 0.3, crafting: 0.1 }, color: '#9ccc65',
    hero: g('Farmer', '🧑‍🌾'), foes: [g('Fox', '🦊'), g('Crow', '🐦'), g('Pest', '🐛')],
    loot: [g('Corn', '🌽'), g('Carrot', '🥕'), g('Milk', '🥛')],
    stations: [g('Wheat Field', '🌾'), g('Barn', '🐄'), g('Coop', '🐔'), g('Orchard', '🍎')],
    adj: ['Harvest', 'Sunny', 'Rustic', 'Green'], noun: ['Acres', 'Harvest', 'Valley', 'Ranch'] },
  { id: 'wizard', name: 'Wizards', role: 'subject', tags: ['fantasy'],
    fit: [2, 3, 5, 5, 4, 5, 3, 3, 4, 3, 3, 1, 5], era: { past: 1, present: 0.5, future: 0.6 },
    stat: { luck: 0.4, crafting: 0.4, damage: 0.2 }, color: '#a06cd5',
    hero: g('Archmage', '🧙'), foes: [g('Dragon', '🐉'), g('Ghost', '👻'), g('Ogre', '👹')],
    loot: [g('Mana Orb', '🔮'), g('Sparkle', '✨')],
    stations: [g('Crystal Tower', '🔮'), g('Potion Lab', '🧪'), g('Library', '📚'), g('Moon Altar', '🌙')],
    adj: ['Arcane', 'Mystic', 'Enchanted', 'Eldritch'], noun: ['Spell', 'Tower', 'Grimoire', 'Realm'] },
  { id: 'ocean', name: 'Ocean', role: 'setting', tags: ['nature'],
    fit: [2, 3, 3, 3, 3, 4, 4, 5, 4, 4, 2, 4, 3], era: { past: 0.6, present: 1, future: 0.7 },
    stat: { stamina: 0.4, agility: 0.3, gathering: 0.3 }, color: '#3fa7d6',
    hero: g('Diver', '🤿'), foes: [g('Shark', '🦈'), g('Octopus', '🐙'), g('Pufferfish', '🐡')],
    loot: [g('Pearl', '🦪'), g('Shell', '🐚'), g('Fish', '🐟')],
    stations: [g('Fishery', '🐟'), g('Pearl Farm', '🦪'), g('Marina', '⛵'), g('Aquarium', '🐠')],
    adj: ['Deep', 'Tidal', 'Coral', 'Abyssal'], noun: ['Depths', 'Reef', 'Tide', 'Lagoon'] },
  { id: 'medieval', name: 'Medieval', role: 'setting', tags: ['history', 'fantasy', 'combat'],
    fit: [2, 3, 5, 5, 5, 4, 4, 4, 2, 4, 4, 2, 5], era: { past: 1, present: 0.3, future: 0.4 },
    stat: { armor: 0.4, hp: 0.3, damage: 0.3 }, color: '#b08d57',
    hero: g('Knight', '🛡️'), foes: [g('Wolf', '🐺'), g('Black Knight', '⚔️'), g('Archer', '🏹')],
    loot: [g('Gold', '🪙'), g('Shield', '🛡️')],
    stations: [g('Castle', '🏰'), g('Smithy', '⚒️'), g('Tavern', '🍺'), g('Mill', '🌾')],
    adj: ['Royal', 'Iron', 'Noble', 'Ancient'], noun: ['Kingdom', 'Crown', 'Siege', 'Keep'] },
  { id: 'soccer', name: 'Soccer', role: 'activity', tags: ['sport'],
    fit: [1, 1, 1, 1, 2, 2, 4, 4, 2, 2, 3, 5, 1], era: { past: 0.5, present: 1, future: 0.6 },
    stat: { speed: 0.4, stamina: 0.4, agility: 0.2 }, color: '#4caf50',
    hero: g('Striker', '⚽'), foes: [g('Goalie', '🧤'), g('Red Card', '🟥'), g('Rival Fan', '📣')],
    loot: [g('Ball', '⚽'), g('Trophy', '🏆')],
    stations: [g('Stadium', '🏟️'), g('Jersey Shop', '👕'), g('Snack Bar', '🌭'), g('Academy', '🎓')],
    adj: ['Golden', 'Final', 'Champion', 'Derby'], noun: ['Goal', 'League', 'Cup', 'Pitch'] },
  { id: 'cyberpunk', name: 'Cyberpunk', role: 'setting', tags: ['scifi', 'crime'],
    fit: [5, 5, 4, 4, 3, 5, 4, 4, 5, 3, 4, 1, 3], era: { past: 0.1, present: 0.5, future: 1 },
    stat: { agility: 0.3, crafting: 0.3, luck: 0.4 }, color: '#ff3fa4',
    hero: g('Netrunner', '💻'), foes: [g('Security Bot', '🤖'), g('Chopper', '🚁'), g('Agent', '🕴️')],
    loot: [g('Data Chip', '💾'), g('Crypto', '🪙')],
    stations: [g('Server Farm', '💻'), g('Antenna', '📡'), g('Black Market', '🕶️'), g('Power Grid', '🔌')],
    adj: ['Neon', 'Chrome', 'Glitch', 'Synth'], noun: ['Grid', 'Neon', 'Underground', 'Network'] },
];

export const TOPIC_BY_ID: Record<string, Topic> = Object.fromEntries(TOPICS.map((t) => [t.id, t]));

// --------------------------------------------------------------- topic × topic
const TAG_COMPAT: Partial<Record<string, number>> = {
  'animal|crime': 0.35, 'animal|food': 0.2, 'animal|nature': 0.35, 'cute|horror': 0.3, 'cute|crime': 0.3,
  'scifi|horror': 0.3, 'scifi|crime': 0.3, 'history|fantasy': 0.4, 'history|combat': 0.3,
  'fantasy|combat': 0.3, 'vehicle|crime': 0.4, 'vehicle|sport': 0.4, 'vehicle|scifi': 0.3,
  'food|crime': 0.1, 'food|horror': -0.2, 'sport|horror': -0.3, 'food|combat': -0.2,
  'nature|scifi': -0.1, 'animal|scifi': 0.15, 'animal|history': 0.15, 'food|fantasy': 0.15,
  'crime|history': 0.2, 'sport|fantasy': -0.1, 'vehicle|horror': 0.1, 'animal|sport': 0.2,
};

function tagPair(a: Tag, b: Tag): number {
  if (a === b) return 0.05;
  return TAG_COMPAT[a < b ? `${a}|${b}` : `${b}|${a}`] ?? 0;
}

const ROLE_BONUS: Record<string, number> = {
  'activity|subject': 0.25, 'setting|subject': 0.2, 'activity|setting': 0.15,
};

/** C(t1,t2) ∈ [0,1] — how well two topics combine into one fantasy. */
export function topicCompat(a: Topic, b: Topic): number {
  if (a.id === b.id) return 0;
  let tagSum = 0;
  let n = 0;
  for (const ta of a.tags)
    for (const tb of b.tags) {
      tagSum += tagPair(ta, tb);
      n++;
    }
  const key = a.role < b.role ? `${a.role}|${b.role}` : `${b.role}|${a.role}`;
  const role = a.role === b.role ? -0.1 : (ROLE_BONUS[key] ?? 0);
  return Math.max(0, Math.min(1, 0.45 + role + (n ? tagSum / n : 0)));
}
