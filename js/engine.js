// Pure rules engine: every function takes a state and returns a new state.
// No DOM access, so it can run under Node for tests.
import { distance, key, neighbors } from './hex.js';

export const PLAYERS = ['A', 'B'];
// Terrain modifiers, each worth this many chips of defence. A hex may carry several, written "hills+bigriver+city"
// in the map, and they all stack (the attacker pays for every one of them in blood).
export const TERRAIN_BONUS = {
  open: 0, sea: 0, rough: 1, fortified: 2,
  forest: 1, hills: 1, marsh: 1, mountain: 2,
  river: 1, bigriver: 2, city: 1, bigcity: 2, fortress: 2,
};
export const MIN_ATTACKER_MEN = 2;
// An assault always costs the attacker this many men (and it must keep at least one), whatever the ground.
export const ASSAULT_COST = 2;
// A routed stack shakes its nation: the marker moves `surrender.routPush` against it, whatever the attacker paid.
// A prepared assault costs the attacker this many men fewer.
export const PREPARED_SAVING = 1;
// A hit (a grind or a shell) strips a trench chip, or with none left takes a man, but never below this many men:
// only an assault can destroy a stack.
export const HIT_FLOOR = 1;

// Pool orders hold points that are spent one menu entry at a time (see `menu` in cards.json).
const POOLS = new Set(['defend', 'logistics', 'homefront']);
// Menu entries that need a stack (or, for merge and split, a second target) to be chosen.
const TARGETED = new Set(['trench', 'motor', 'rally', 'split', 'recruit', 'shell']);

// A doctrine is a small set of cards; the number of cards in a suit is that suit's level.
export function doctrineLevel(state, owner, suit) {
  return Math.min(state.maxLevel, state.doctrine[owner].cards[suit] ?? 0);
}

// Limits that hold for the whole game, all set by doctrine alone: men in a stack (base + Offensive level), gear in a
// stack (Logistics level + 1) and trench chips on a hex (Defensive level + 1).
export function stackCap(state, owner) {
  return state.mobilizationRules.baseStack + doctrineLevel(state, owner, 'aggressive');
}
// Gear in a stack is Logistics level + 1 unless `mobilization.gearLimit` fixes it for every stack.
export function gearCap(state, owner) {
  return state.mobilizationRules.gearLimit ?? doctrineLevel(state, owner, 'reorganizational') + 1;
}
export function trenchCap(state, owner) {
  return doctrineLevel(state, owner, 'defensive') + 1;
}
// Whether a stack can take one more gear chip.
const canTakeGear = (state, stack) => stack.gear < gearCap(state, stack.owner);

// A turn has four phases: 'cards' (play at most one card or set; its points are banked), 'strike' (assaults, grinds
// and shells from where the stacks stand, paid with the banked points), 'move' (every stack may walk; merging is
// walking onto a friendly stack) and 'build' (trenches, rally, relief and every recruit). No stack carries any record
// of having acted: the phase order does that work.
export const PHASES = ['cards', 'strike', 'move', 'build'];
// The phase in which each pool menu entry may be spent. Anything else (assaults, grinds, shells) is for the strike.
const MODE_PHASE = { motor: 'move', split: 'move', trench: 'build', rally: 'build', relief: 'build', recruit: 'build' };
export const modePhase = (mode) => MODE_PHASE[mode] ?? 'strike';

// Ordinary playing cards: rank 2-10, J 11, Q 12, K 13, Ace 14 (high). Each suit has a fixed function.
export const rankLabel = (rank) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' })[rank] ?? String(rank);

// A value from a per-level table (the last entry covers higher levels); a plain number is the same for every level.
const at = (table, level) => (Array.isArray(table) ? table[Math.min(level, table.length - 1)] : table);

// What a card is worth in points before doctrine: 2-10 base, J-K face, Ace ace (see `cardValue` in cards.json).
export function rankValue(state, rank) {
  if (rank === 14) return state.cardValue.ace;
  return rank >= 11 ? state.cardValue.face : state.cardValue.base;
}

// A card's points: its rank value plus the doctrine shift of its suit (never negative: a doctrine only adds).
export function cardValue(state, owner, suit, rank) {
  return rankValue(state, rank) + (state.doctrineShift[doctrineLevel(state, owner, suit)] ?? 0);
}

// What a card, or a set of same-suit cards played together, does for its owner: its order and numeric values.
// In a set the values of every card add up, plus 1 for each card beyond the first. Other numbers (trench limit,
// ...) are the order's own; a per-level table (`limit`) is read at the suit's doctrine level.
export function orderInfo(state, owner, cards) {
  const def = state.orders[cards[0].suit];
  const level = doctrineLevel(state, owner, cards[0].suit);
  const values = {};
  for (const [field, spec] of Object.entries(def)) {
    if (typeof spec === 'number' || Array.isArray(spec)) values[field] = at(spec, level);
  }
  if (def.kind === 'defend') values.limit = trenchCap(state, owner);
  if (def.kind === 'logistics') values.limit = gearCap(state, owner);
  values.routPush = state.surrender.routPush;
  values.points = cards.reduce((sum, c) => sum + cardValue(state, owner, c.suit, c.rank), cards.length - 1);
  return { def, values, menu: def.menu ?? null };
}

// Card text with {field} placeholders filled in for the given owner.
export function cardText(state, owner, cards) {
  const { def, values } = orderInfo(state, owner, [].concat(cards));
  return def.text.replace(/\{(\w+)\}/g, (_, field) => values[field] ?? 0);
}

// Seeded generator (mulberry32) so shuffles are reproducible and the engine stays pure.
function nextRandom(state) {
  state.rng = (state.rng + 0x6d2b79f5) | 0;
  let t = Math.imul(state.rng ^ (state.rng >>> 15), 1 | state.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle(state, items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(state) * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function territoryOf(state, col, row) {
  if (state.countries) return state.owners[state.countries[row]?.[col]] ?? null;
  return col <= state.borderCol ? PLAYERS[0] : PLAYERS[1];
}

// Country code of a hex ('~' for sea); only maps with countries have one.
export function countryAt(state, col, row) {
  return state.countries?.[row]?.[col] ?? null;
}

// Trenches only hold while someone is in them: an empty hex keeps at most one chip, however it was vacated
// (walked off, retreated, merged away or destroyed). Fort chips (see `placeFort`) are the exception: they stay.
export const EMPTY_HEX_TRENCHES = 1;
function trimTrenches(state) {
  const occupied = new Set(state.stacks.map((s) => key(s.col, s.row)));
  for (const hex of Object.keys(state.defense)) {
    const [col, row] = hex.split(',').map(Number);
    const floor = trenchFloor(state, col, row);
    // A fort chip that a grind or shell stripped is gone from the record too.
    const forts = Math.min(state.forts?.[hex] ?? 0, Math.max(0, state.defense[hex] - floor));
    if (forts) state.forts[hex] = forts;
    else if (state.forts) delete state.forts[hex];
    const keep = Math.max(EMPTY_HEX_TRENCHES, floor + forts);
    if (!occupied.has(hex) && state.defense[hex] > keep) state.defense[hex] = keep;
  }
}

// Towns: every named place belongs to its default owner (its home soil; neutral towns, in Belgium and the
// like, to nobody). A town only deviates from that while a stack of another nation stands on it: that stack holds
// it, and the town reverts the moment the stack leaves or dies. The first time an enemy stack takes a home town, the
// town is ruined for good: one of its town chips becomes a permanent trench chip (see `terrainChips`), it can no
// longer supply, and its nation's wall in the tug of war moves in (see `wallOf`).
export function updateTowns(state) {
  scanCache.delete(state);
  for (const town of state.towns) {
    const stack = stackAt(state, town.col, town.row);
    const holder = stack ? stack.owner : town.home;
    if (holder === town.holder) continue;
    if (stack && stack.owner !== town.home) {
      state.log.push(`${stack.id} captures ${town.name}${town.home ? ` from Player ${town.home}` : ''}`);
      const hex = key(town.col, town.row);
      if (town.home && !state.ruined[hex]) {
        state.ruined[hex] = true;
        state.defense[hex] = (state.defense[hex] ?? 0) + 1;
        state.log.push(`${town.name} is ruined: Player ${town.home}'s wall moves in by ${wallPenalty(state, town)}`);
      }
    }
    town.holder = holder;
  }
}

function wallPenalty(state, town) {
  return town.size === 'big' ? state.surrender.bigRuin : state.surrender.cityRuin;
}

// The tug of war: one signed marker, positive when A is behind. Men lost and routs push it against the nation
// that suffers them; relief pulls it back toward the centre, but only while it is on the relieved nation's side.
function pushMarker(state, owner, steps) {
  state.marker += owner === PLAYERS[0] ? steps : -steps;
}

// A nation loses at the end of its own turn once the marker has moved against it as far as its wall: `margin`,
// less what its ruined home towns took off.
export function wallOf(state, owner) {
  const ruin = state.towns
    .filter((t) => t.home === owner && state.ruined[key(t.col, t.row)])
    .reduce((sum, t) => sum + wallPenalty(state, t), 0);
  return Math.max(1, state.surrender.margin - ruin);
}

// How far the marker has moved against `owner` (positive: that nation is behind).
export function deficit(state, owner) {
  return owner === PLAYERS[0] ? state.marker : 0 - state.marker;
}

function endGame(state, loser, reason) {
  state.over = {
    loser,
    winner: PLAYERS.find((p) => p !== loser),
    reason,
    marker: state.marker,
    walls: Object.fromEntries(PLAYERS.map((p) => [p, wallOf(state, p)])),
  };
  state.log.push(`Player ${loser} surrenders (${reason}). Player ${state.over.winner} wins.`);
}

// Each player draws from their own 52-card deck; a spent deck is refilled from that player's discards.
// The hand never grows past `handSize`; `count` limits how many cards come in.
function draw(state, owner, count = state.handSize) {
  for (let n = 0; n < count && state.hands[owner].length < state.handSize; n++) {
    if (state.decks[owner].length === 0) {
      if (state.discards[owner].length === 0) return;
      state.decks[owner] = shuffle(state, state.discards[owner]);
      state.discards[owner] = [];
    }
    state.hands[owner].push(state.decks[owner].pop());
  }
}

export function createGame(map, config, seed = 1) {
  const counters = { A: 0, B: 0 };
  const stacks = (map.stacks ?? []).map((s) => ({
    id: `${s.owner}${++counters[s.owner]}`,
    owner: s.owner,
    col: s.col,
    row: s.row,
    men: s.men,
    gear: 0,
    moved: 0,
    motor: 0,
    halted: false,
    stalled: false,
    cut: 0,
  }));
  const state = {
    cols: map.cols,
    rows: map.rows,
    // Territory follows the countries: `countries` has one letter per hex (one string per row) and `owners` says
    // which player each country belongs to; the rest (Belgium, ...) is neutral. Without them, columns up to
    // `borderCol` are Player A's and the rest Player B's.
    countries: map.countries ?? null,
    owners: map.owners ?? {},
    borderCol: map.borderCol ?? Math.floor(map.cols / 2) - 1,
    terrain: { ...map.terrain },
    // Map decoration only (labels, outlines, rivers), in hex units; the rules never read it.
    scenery: { places: map.places ?? [], rivers: map.rivers ?? [], countryLabels: map.countryLabels ?? [] },
    menPerChip: map.menPerChip ?? null,
    capitals: structuredClone(map.capitals),
    stacks,
    idCounters: counters,
    defense: { ...map.defense },
    // Fort chips among the defence chips of a hex (by hex key): they survive on an empty hex and do not count
    // against the trench limit of an order.
    forts: {},
    mobilizationRules: { rounds: [10, 8, 6, 4, 2], baseStack: 4, fortChips: 2, ...config.mobilization },
    mobilization: null,
    // The player who moves first; the turn counter goes up whenever this player's turn starts.
    firstMover: PLAYERS[0],
    // Free movement: hexes a stack may walk per turn. Entering an enemy zone is free but ends the walk.
    move: config.move ?? 2,
    orders: Object.fromEntries(
      Object.entries(config.orders).map(([suit, order]) => [suit, { ...structuredClone(order), symbol: config.symbols[suit] }]),
    ),
    doctrine: structuredClone(config.doctrine),
    doctrineShift: [...config.doctrineShift],
    cardValue: { ...config.cardValue },
    maxLevel: config.maxLevel,
    // The turn phase: 'cards', 'strike', 'move' or 'build'.
    phase: 'cards',
    handSize: config.handSize,
    // One play per turn; the hand is the bank: it starts at `startHand`, gains `drawPerTurn` cards at the end of
    // each turn, and never holds more than `handSize`.
    drawPerTurn: config.drawPerTurn,
    supplyRange: config.supplyRange,
    rng: seed | 0,
    // One deck per player (a standard 52 cards), and each player's own discard pile.
    decks: { A: [], B: [] },
    discards: { A: [], B: [] },
    hands: { A: [], B: [] },
    played: 0,
    active: null,
    current: PLAYERS[0],
    turn: 1,
    casualties: { A: 0, B: 0 },
    // The tug of war marker: positive when A is behind (see `pushMarker`).
    marker: 0,
    towns: (map.places ?? []).map((p) => ({ ...p, home: null, holder: null })),
    // Home towns an enemy stack has taken at some point (by hex key): ruined for good.
    ruined: {},
    // Recruits: men a nation may muster in empty home towns each turn.
    recruitsPerTurn: config.recruits ?? 0,
    recruits: { A: 0, B: 0 },
    surrender: { ...config.surrender },
    over: null,
    pending: null,
    log: ['Game start. Player A moves first.'],
  };
  for (const town of state.towns) town.holder = town.home = territoryOf(state, town.col, town.row);
  for (const owner of PLAYERS) {
    for (const [initial, suit] of Object.entries(config.suits)) {
      for (let rank = 2; rank <= 14; rank++) {
        state.decks[owner].push({ uid: `${owner}:${initial}${rank}`, suit, rank });
      }
    }
    shuffle(state, state.decks[owner]);
    draw(state, owner, config.startHand);
  }
  return state;
}

export function inBounds(state, col, row) {
  return col >= 0 && row >= 0 && col < state.cols && row < state.rows && terrainAt(state, col, row) !== 'sea';
}

export function terrainAt(state, col, row) {
  return state.terrain[key(col, row)] ?? 'open';
}

// The modifiers on a hex, e.g. ['hills', 'bigriver', 'city'] for "hills+bigriver+city".
export function featuresAt(state, col, row) {
  const terrain = terrainAt(state, col, row);
  return terrain === 'open' ? [] : terrain.split('+');
}

// Defence from terrain alone: the sum of every modifier on the hex.
export function terrainBonus(state, col, row) {
  return terrainChips(state, col, row).length;
}

// A ruined town has traded one of its town chips for a permanent trench chip: the same defence, but the chip is
// the marker of the ruin and no shell or grind can strip it.
const TOWN_FEATURES = ['city', 'bigcity', 'fortress'];

export function isRuined(state, col, row) {
  return Boolean(state.ruined?.[key(col, row)]);
}

// The terrain chips on a hex, one entry per chip (a modifier worth 2 appears twice), less the town chip a ruin took.
export function terrainChips(state, col, row) {
  const chips = featuresAt(state, col, row).flatMap((f) => Array(TERRAIN_BONUS[f] ?? 0).fill(f));
  if (isRuined(state, col, row)) {
    const town = chips.findLastIndex((f) => TOWN_FEATURES.includes(f));
    if (town >= 0) chips.splice(town, 1);
  }
  return chips;
}

// Trench chips no grind or shell can take away: the one a ruin left.
export function trenchFloor(state, col, row) {
  return isRuined(state, col, row) ? 1 : 0;
}

export function stackAt(state, col, row) {
  return state.stacks.find((s) => s.col === col && s.row === row);
}

export function getStack(state, id) {
  return state.stacks.find((s) => s.id === id);
}

// Terrain and trench chips in a hex: the defence a stack there gets, and what an attacker pays in blood.
export function fortification(state, col, row) {
  return terrainBonus(state, col, row) + (state.defense[key(col, row)] ?? 0);
}

// Who holds each land hex on the map: the owner of the nearest stack, or null where both sides are equally near
// (no man's land). Drawing the borders between differing hexes traces the front line. Empty without stacks on both sides.
export function frontOwners(state) {
  const owners = {};
  const sides = PLAYERS.map((p) => state.stacks.filter((s) => s.owner === p));
  if (sides.some((side) => side.length === 0)) return owners;
  for (let row = 0; row < state.rows; row++) {
    for (let col = 0; col < state.cols; col++) {
      if (!inBounds(state, col, row)) continue;
      const [a, b] = sides.map((side) => Math.min(...side.map((s) => distance(s, { col, row }))));
      owners[key(col, row)] = a < b ? PLAYERS[0] : b < a ? PLAYERS[1] : null;
    }
  }
  return owners;
}

export function strength(state, stack, defending) {
  const base = stack.men + stack.gear;
  if (!defending) return base;
  return base + fortification(state, stack.col, stack.row);
}

function adjacentStacks(state, stack, owned) {
  return neighbors(stack.col, stack.row)
    .map((n) => stackAt(state, n.col, n.row))
    .filter((s) => s && (s.owner === stack.owner) === owned);
}

function emptyNeighbors(state, stack) {
  return neighbors(stack.col, stack.row).filter(
    (n) => inBounds(state, n.col, n.row) && !stackAt(state, n.col, n.row),
  );
}

// Zone of control: every hex next to a stack. A hex is in the enemy zone if an enemy stack touches it, unless that
// stack is itself cut off (surrounded or out of supply): a cut-off stack exerts no zone.
export function inEnemyZoc(state, owner, col, row, ignoreId = null) {
  return neighbors(col, row).some((n) => {
    const s = stackAt(state, n.col, n.row);
    return s && s.id !== ignoreId && s.owner !== owner && s.men > 0 && !isCutOff(state, s);
  });
}

// Supply runs in a chain: a stack is supplied if a path of at most supplyRange steps leads from it to a depot, or to
// another stack of its nation that is supplied. Depots are the capital and the home towns that are neither ruined nor
// held by an enemy. A path crosses no enemy stack and no enemy zone; the hex of the stack it starts from and of
// the stack it ends at are exempt (front-line stacks always sit in a zone), and so is the capital. A depot town must lie
// outside the enemy zones, and a stack standing on a valid depot is supplied by it. Zones count here even when the
// stack casting them is itself cut off, so supply and zones do not depend on each other. An unsupplied stack is cut off
// (surrounded or too far from home): it can do nothing and bleeds each turn.
//
// The scan runs outward from the depots. `reach` holds every hex a supplied stack (or depot) can reach, so a stack
// standing there is supplied; `routes` are the paths that tie each supplied stack to what supplies it.
export function supplyScan(state, owner) {
  const sig = state.stacks.map((s) => `${s.col},${s.row},${s.owner},${s.men > 0 ? 1 : 0}`).join(';');
  let entry = scanCache.get(state);
  if (!entry || entry.sig !== sig) {
    entry = { sig, scans: {} };
    scanCache.set(state, entry);
  }
  entry.scans[owner] ??= computeSupply(state, owner);
  return entry.scans[owner];
}

// A scan is reused while the stacks stand where they stood (the rules ask for supply again and again); capturing a
// town clears it (see `updateTowns`).
const scanCache = new WeakMap();

function computeSupply(state, owner) {
  const occupied = new Map();
  for (const s of state.stacks) if (s.men > 0) occupied.set(key(s.col, s.row), s);
  const zocMemo = new Map();
  const inZone = (col, row) => {
    const k = key(col, row);
    if (!zocMemo.has(k)) {
      zocMemo.set(k, neighbors(col, row).some((n) => {
        const s = occupied.get(key(n.col, n.row));
        return s && s.owner !== owner;
      }));
    }
    return zocMemo.get(k);
  };
  const reach = new Set();
  const routes = [];
  const queued = new Set();
  const work = [];
  const addSource = (hex, path) => {
    const k = key(hex.col, hex.row);
    if (queued.has(k)) return;
    queued.add(k);
    reach.add(k);
    work.push({ hex, path });
  };
  const cap = state.capitals[owner];
  const capStack = occupied.get(key(cap.col, cap.row));
  if (!capStack || capStack.owner === owner) addSource(cap, [cap]);
  for (const t of state.towns) {
    if (t.home === owner && t.holder === owner && !state.ruined[key(t.col, t.row)] && !inZone(t.col, t.row)) addSource(t, [t]);
  }
  for (let i = 0; i < work.length; i++) {
    const source = work[i];
    const parent = new Map([[key(source.hex.col, source.hex.row), null]]);
    let frontier = [source.hex];
    for (let step = 1; step <= state.supplyRange && frontier.length; step++) {
      const next = [];
      for (const from of frontier) {
        for (const n of neighbors(from.col, from.row)) {
          const k = key(n.col, n.row);
          if (parent.has(k) || !inBounds(state, n.col, n.row)) continue;
          const other = occupied.get(k);
          if (other && other.owner !== owner) continue;
          parent.set(k, from);
          reach.add(k);
          if (other) {
            if (!queued.has(k)) {
              const path = [{ col: n.col, row: n.row }];
              for (let p = from; p; p = parent.get(key(p.col, p.row))) path.unshift({ col: p.col, row: p.row });
              routes.push(path);
              addSource(n, path);
            }
          } else if (!inZone(n.col, n.row)) {
            next.push(n);
          }
        }
      }
      frontier = next;
    }
  }
  return { reach, routes };
}

export function isCutOff(state, stack) {
  return !supplyScan(state, stack.owner).reach.has(key(stack.col, stack.row));
}

// Hexes a stack can walk or split into: empty and outside every enemy zone.
function freeNeighbors(state, stack) {
  return emptyNeighbors(state, stack).filter((n) => !inEnemyZoc(state, stack.owner, n.col, n.row));
}

// A stack walks `move` hexes per turn, in the move phase. Entering an enemy zone, or a hex with terrain or trench
// chips, is free but ends the walk (`halted`, `stalled`). Stacks carry no record of what they did: striking happens
// before the move phase and building after it, so nothing has to be checked for having fought. A motorized stack (`motor`)
// gets a double move in a single go: two walks back to back (see walkReach), each under the same rules. Trenches,
// rallying, relief and recruiting are no moves, and neither are forced moves (a retreat or the advance after a win).
function canStep(state, stack) {
  return !stack.halted && !stack.stalled && stack.moved < state.move;
}

// A stack that has not walked yet and is not motorized (it may be motorized or split).
function fresh(stack) {
  return stack.moved === 0 && !stack.motor;
}

function directTargets(state, stack) {
  if (isCutOff(state, stack)) return [];
  return adjacentStacks(state, stack, false);
}

// Can this stack be the subject of an order of the given kind? An attack order is judged by `ctx.payable` (the
// points left cover the attack fee).
function eligible(state, kind, stack, ctx) {
  if (isCutOff(state, stack)) return false;
  switch (kind) {
    case 'attack': return ctx.payable && attackOptions(state, stack).length > 0;
    case 'defend':
    case 'logistics':
    case 'homefront': return true;
    default: return false;
  }
}

// Why these order cards cannot be played right now, or null if they can. `cards` is one card, or several
// same-suit cards played together as a set.
function playIssue(state, cards) {
  if (state.mobilization) return 'The armies are still mobilizing';
  if (state.over) return 'The game is over';
  if (state.pending) return 'Resolve the battle first';
  if (state.phase !== 'cards') return 'Cards are played in the cards phase';
  if (state.played > 0) return 'Only one play a turn';
  if (cards.some((c) => c.suit !== cards[0].suit)) return 'A set needs cards of the same suit';
  return null;
}

export function cardIssue(state, card) {
  return playIssue(state, [card]);
}

// Can these cards be played together (a same-suit set costs all its cards for one stronger order)?
export function setIssue(state, cards) {
  return playIssue(state, cards);
}

// Improvising: two cards of one suit are discarded together to play a plain rank-2 order of any suit, as one play.
export const IMPROVISED_RANK = 2;
export function improviseIssue(state, card, other, suit) {
  if (!card || !other || card.uid === other.uid) return 'Pick two different cards';
  if (card.suit !== other.suit) return 'Both cards must be of the same suit';
  if (!state.orders[suit]) return 'Unknown suit';
  return playIssue(state, [{ suit, rank: IMPROVISED_RANK }]);
}

// Opens the order `info` describes after `spent` cards left the hand for it.
function openOrder(next, spent, info, suit, label) {
  const owner = next.current;
  const { def, values, menu } = info;
  next.played += 1;
  next.log.push(`${owner} plays ${label}: ${def.name} (${values.points} points)`);
  next.active = {
    cards: spent,
    suit,
    name: def.name,
    kind: def.kind,
    points: values.points ?? 0,
    attackCost: values.attackCost ?? 0,
    shellCost: values.shellCost ?? menu?.shell ?? 2,
    preparedCost: values.preparedCost ?? 3,
    values,
    menu,
    // A single-entry menu needs no choosing.
    mode: menu && Object.keys(menu).length === 1 ? Object.keys(menu)[0] : null,
    acted: false,
    used: [],
  };
}

// Play one card, or any number of same-suit cards as a set for a stronger order.
export function playCard(state, uid, ...others) {
  const hand = state.hands[state.current];
  const cards = [uid, ...others].filter(Boolean).map((id) => hand.find((c) => c.uid === id));
  if (cards.some((c) => !c)) throw new Error('Card is not in the current hand');
  if (new Set(cards.map((c) => c.uid)).size !== cards.length) throw new Error('A set needs different cards');
  const issue = playIssue(state, cards);
  if (issue) throw new Error(issue);
  const next = structuredClone(state);
  next.hands[next.current] = next.hands[next.current].filter((c) => !cards.some((p) => p.uid === c.uid));
  const label = cards.map((c) => `${next.orders[c.suit].symbol ?? ''}${rankLabel(c.rank)}`).join('+');
  openOrder(next, cards, orderInfo(next, next.current, cards), cards[0].suit, label);
  return next;
}

// Discard two same-suit cards to play a plain rank-2 order of `suit` (the doctrine shift still applies).
export function improvise(state, uid, secondUid, suit) {
  const hand = state.hands[state.current];
  const [a, b] = [uid, secondUid].map((id) => hand.find((c) => c.uid === id));
  if (!a || !b) throw new Error('Card is not in the current hand');
  const issue = improviseIssue(state, a, b, suit);
  if (issue) throw new Error(issue);
  const next = structuredClone(state);
  next.hands[next.current] = next.hands[next.current].filter((c) => c.uid !== uid && c.uid !== secondUid);
  const info = orderInfo(next, next.current, [{ suit, rank: IMPROVISED_RANK }]);
  const symbol = (s) => next.orders[s].symbol ?? '';
  openOrder(next, [a, b], info, suit, `improvised ${symbol(suit)}2 (${symbol(a.suit)}${rankLabel(a.rank)}+${symbol(b.suit)}${rankLabel(b.rank)})`);
  return next;
}

function finishActive(next) {
  next.discards[next.current].push(...next.active.cards);
  next.active = null;
}

// Take back the play made this turn: only in the cards phase and before any of its points were spent.
export function endOrder(state) {
  if (!state.active || state.pending || state.phase !== 'cards' || state.active.acted) throw new Error('No play to take back');
  const next = structuredClone(state);
  next.hands[next.current].push(...next.active.cards);
  next.played -= 1;
  next.log.push(`${next.current} takes back ${next.active.name}`);
  next.active = null;
  return next;
}

// Moves the turn on: cards -> strike -> move -> build, and the build phase ends the turn. Points banked for the
// strike (an Offensive order) are lost as it ends; the other suits keep theirs for the phase they are spent in.
export function endPhase(state) {
  if (state.mobilization) throw new Error('The armies are still mobilizing');
  if (state.over) throw new Error('The game is over');
  if (state.pending) throw new Error('Resolve the battle first');
  if (state.phase === 'build') return endTurn(state);
  const next = structuredClone(state);
  next.phase = PHASES[PHASES.indexOf(next.phase) + 1];
  if (next.phase === 'move' && next.active?.kind === 'attack') finishActive(next);
  if (next.phase === 'build') next.recruits[next.current] = recruitsFor(next);
  if (next.active?.menu && (!next.active.mode || modePhase(next.active.mode) !== next.phase)) {
    const here = Object.keys(next.active.menu).filter((m) => modePhase(m) === next.phase);
    next.active.mode = here.length === 1 ? here[0] : null;
  }
  next.log.push(`${next.current}: ${next.phase} phase`);
  return next;
}

// Discarding any number of cards is allowed, but it does nothing (no replacement): it only makes room in the hand.
export function discardCard(state, uid) {
  const card = state.hands[state.current].find((c) => c.uid === uid);
  if (!card || state.pending || state.over || state.mobilization) throw new Error('Cannot discard');
  const next = structuredClone(state);
  next.hands[next.current] = next.hands[next.current].filter((c) => c.uid !== uid);
  next.discards[next.current].push(card);
  next.log.push(`${next.current} discards ${rankLabel(card.rank)} of ${card.suit}`);
  return next;
}

// The banked points of the given kind, for the current player's stack. Orders other than the attack kind are gated by
// the phase of their menu entry (see `poolReady`); an attack is for the strike phase.
function activeFor(state, kind, stack) {
  const a = state.active;
  if (!a || state.pending || state.over || a.kind !== kind || !stack || stack.owner !== state.current) return null;
  return kind === 'attack' && state.phase !== 'strike' ? null : a;
}

// What a stack can target with the active pool card's current menu entry: the stack itself, or a hex to split into.
function poolOptions(state, mode, stack) {
  if (isCutOff(state, stack)) return [];
  switch (mode) {
    case 'trench': return (state.defense[key(stack.col, stack.row)] ?? 0)     - (state.forts[key(stack.col, stack.row)] ?? 0) < trenchCap(state, stack.owner) ? [stack] : [];
    case 'motor': return fresh(stack) ? [stack] : [];
    case 'rally': return canTakeGear(state, stack) ? [stack] : [];
    case 'split': return stack.men >= 2 && fresh(stack) ? freeNeighbors(state, stack) : [];
    case 'shell': return shellTargets(state, stack.id);
    default: return [];
  }
}

// Is a menu entry chosen, affordable and in its phase?
function poolReady(state) {
  const a = state.active;
  return Boolean(a) && POOLS.has(a.kind) && Boolean(a.mode) && a.points >= a.menu[a.mode]
    && state.phase === modePhase(a.mode) && !state.pending && !state.over;
}

// Stacks that can currently be chosen for the active order.
export function eligibleStacks(state) {
  const a = state.active;
  if (!a || state.pending || state.over) return [];
  const mine = state.stacks.filter((s) => s.owner === state.current);
  if (POOLS.has(a.kind)) {
    if (!poolReady(state) || !TARGETED.has(a.mode)) return [];
    return mine.filter((s) => poolOptions(state, a.mode, s).length > 0);
  }
  if (state.phase !== 'strike') return [];
  return mine.filter((s) => !a.used.includes(s.id) && eligible(state, a.kind, s, { payable: canPayAttack(a) }));
}

export function isDirectOrder(state) {
  const a = state.active;
  return Boolean(a) && POOLS.has(a.kind) && Boolean(a.mode) && !['split', 'recruit', 'shell'].includes(a.mode);
}

// Menu entries of the active pool card, with their costs.
export function poolMenu(state) {
  return state.active?.menu ?? null;
}

// Pick a menu entry on a pool card with more than one.
export function chooseMode(state, mode) {
  const a = state.active;
  if (!a?.menu || !(mode in a.menu)) throw new Error(`No such menu entry: ${mode}`);
  if (a.points < a.menu[mode]) throw new Error('Not enough points');
  const next = structuredClone(state);
  next.active.mode = mode;
  return next;
}

export function needsTarget(mode) {
  return TARGETED.has(mode);
}

// Free movement: a stack walks up to `move` hexes per turn through empty hexes, and every hex it can reach in one go
// is a legal destination (`dist` steps away). Entering an enemy zone, or a hex with terrain or trench chips, is free
// but ends the walk, so such a hex is only ever the last step; a stack already in an enemy zone must first step out
// into a free hex. A friendly stack can be reached too (to merge into it) but never walked through; they are
// collected in `friends` (stack id -> dist) when a map is given.
// A motorized stack (`motor` 2) gets the double move in one go: two walks of `move` hexes back to back, where a hex
// that ends a walk forfeits what is left of it and the second walk starts from there (still barred from stepping
// from one enemy zone straight into another). `dist` is then the walking points used, forfeits included.
function walkReach(state, stack, friends = null) {
  const motorized = stack.motor === 2;
  const budget = motorized ? 2 * state.move : state.move - stack.moved;
  const seg = motorized ? state.move : budget;
  const reach = new Map();
  const spent = new Map([[key(stack.col, stack.row), 0]]);
  const layers = Array.from({ length: budget + 1 }, () => []);
  layers[0].push({ col: stack.col, row: stack.row });
  for (let used = 0; used < budget; used++) {
    for (const from of layers[used]) {
      if (spent.get(key(from.col, from.row)) !== used) continue;
      const fromZone = inEnemyZoc(state, stack.owner, from.col, from.row);
      for (const n of neighbors(from.col, from.row)) {
        if (!inBounds(state, n.col, n.row)) continue;
        const zone = inEnemyZoc(state, stack.owner, n.col, n.row);
        if (fromZone && zone) continue;
        const other = stackAt(state, n.col, n.row);
        if (other) {
          if (friends && other.owner === stack.owner && other.id !== stack.id && (friends.get(other.id) ?? Infinity) > used + 1) {
            friends.set(other.id, used + 1);
          }
          continue;
        }
        const k = key(n.col, n.row);
        const dist = used + 1;
        if (!reach.has(k) || reach.get(k).dist > dist) reach.set(k, { col: n.col, row: n.row, dist });
        const ends = zone || fortification(state, n.col, n.row) > 0;
        const cost = ends ? Math.ceil(dist / seg) * seg : dist;
        if (cost < budget && (!spent.has(k) || spent.get(k) > cost)) {
          spent.set(k, cost);
          layers[cost].push(n);
        }
      }
    }
  }
  return reach;
}

// Can this stack walk now? The move phase, its owner's turn, and walking left to do.
function mayWalk(state, stack) {
  return Boolean(stack) && stack.owner === state.current && !state.pending && !state.over && !state.mobilization
    && state.phase === 'move' && canStep(state, stack);
}

// A stack may not walk out of supply: its destination must be supplied by the others (without this stack).
function supplyAfterLeaving(state, stack) {
  const others = { ...state, stacks: state.stacks.filter((s) => s.id !== stack.id) };
  return supplyScan(others, stack.owner).reach;
}

export function legalMoves(state, id) {
  const stack = getStack(state, id);
  if (!mayWalk(state, stack)) return [];
  const reach = supplyAfterLeaving(state, stack);
  return [...walkReach(state, stack).values()].filter((m) => reach.has(key(m.col, m.row)));
}

export function moveStack(state, id, col, row) {
  const move = legalMoves(state, id).find((m) => m.col === col && m.row === row);
  if (!move) throw new Error(`Illegal move for ${id} to ${col},${row}`);
  const next = structuredClone(state);
  const stack = getStack(next, id);
  next.log.push(`${id} moved (${stack.col},${stack.row}) -> (${col},${row})${move.dist > 1 ? ` (${move.dist} hexes)` : ''}`);
  stack.col = col;
  stack.row = row;
  stack.moved += stack.motor === 2 ? next.move : move.dist;
  stack.motor = 0;
  if (inEnemyZoc(next, stack.owner, col, row)) stack.halted = true;
  if (fortification(next, col, row) > 0) stack.stalled = true;
  trimTrenches(next);
  updateTowns(next);
  return next;
}

// An assault compares chips only: the attacker's men and gear against the defender's men, gear, terrain, trench
// chips. It succeeds only with strictly more, and then
// the attacker pays ASSAULT_COST men for the ground, whatever the terrain.
export function assaultInfo(state, attacker, defender) {
  const attackStrength = strength(state, attacker, false);
  const defenseStrength = strength(state, defender, true);
  return {
    attackStrength,
    defenseStrength,
    wins: attackStrength > defenseStrength,
    cost: ASSAULT_COST,
  };
}

// Can `stack` attack `target`? A winning assault costs the attacker ASSAULT_COST men and it must keep one. Any other
// attack is a grind: the attacker loses 1 man and the target hex loses a trench chip, or, with no chips left, the
// defender loses 1 man. Nobody pays their last man, and a grind cannot take the defender below HIT_FLOOR men: a
// lone man can only be removed by an assault.
function attackOk(state, stack, target) {
  const info = assaultInfo(state, stack, target);
  if (info.wins) return stack.men > info.cost;
  const chips = (state.defense[key(target.col, target.row)] ?? 0) - trenchFloor(state, target.col, target.row);
  return (chips > 0 || target.men - 1 >= HIT_FLOOR) && stack.men > 1;
}

// Enemy stacks a stack could attack from where it stands.
function attackOptions(state, stack) {
  if (stack.men < MIN_ATTACKER_MEN) return [];
  return directTargets(state, stack).filter((t) => attackOk(state, stack, t));
}

// Every attack, assault or grind, costs `attackCost` points; the rest of the points can shell.
function canPayAttack(a) {
  return a.points >= a.attackCost;
}

// Enemy stacks the given stack may attack from where it stands.
export function legalAttacks(state, id) {
  const stack = getStack(state, id);
  const a = activeFor(state, 'attack', stack);
  if (!a || a.used.includes(id) || !canPayAttack(a)) return [];
  return attackOptions(state, stack);
}

// Enemy stacks the given stack could take with a prepared assault: it must win outright, and the order needs
// `preparedCost` points left (this replaces the usual attack cost).
export function legalPrepared(state, id) {
  const stack = getStack(state, id);
  const a = activeFor(state, 'attack', stack);
  if (!a || a.used.includes(id) || a.points < a.preparedCost) return [];
  return attackOptions(state, stack).filter((t) => assaultInfo(state, stack, t).wins);
}

function loseMen(state, stack, count) {
  const lost = Math.min(count, stack.men);
  stack.men -= lost;
  state.casualties[stack.owner] += lost;
  pushMarker(state, stack.owner, lost * state.surrender.manPush);
  return lost;
}

// Artillery: while an Offensive order (or a Defence order whose menu entry is the shell) has points left, they can pay
// for a stack to shell an enemy stack next to it. The shooter must be adjacent to its target, free to act and in
// supply, and shelling is its action for the turn. A shell costs `shellCost` points and lands one hit: it strips a
// trench chip from the target's hex, or with none left takes 1 man, never below HIT_FLOOR men. It costs the shooter
// nothing.
function shelling(state, stack) {
  const a = state.active;
  if (!a || state.pending || state.over || state.phase !== 'strike' || !stack || stack.owner !== state.current) return null;
  return a.kind === 'attack' || (a.kind === 'defend' && a.mode === 'shell') ? a : null;
}

function shellEffect(state, target) {
  const cost = state.active?.shellCost ?? 2;
  if ((state.defense[key(target.col, target.row)] ?? 0) > trenchFloor(state, target.col, target.row)) return { kind: 'trench', cost, chips: 1 };
  if (target.men > HIT_FLOOR) return { kind: 'man', cost };
  return null;
}

export function shellCost(state, target) {
  return shellEffect(state, target)?.cost ?? Infinity;
}

// What a shell on this stack would take: 'trench' (a chip off its hex), 'man', or null if it cannot be hit.
export function shellHit(state, target) {
  return shellEffect(state, target)?.kind ?? null;
}

// Enemy stacks this shooter may shell with the points left.
export function shellTargets(state, shooterId) {
  const shooter = getStack(state, shooterId);
  const a = shelling(state, shooter);
  if (!a || a.used.includes(shooterId) || isCutOff(state, shooter)) return [];
  return adjacentStacks(state, shooter, false).filter((t) => a.points >= shellCost(state, t));
}

export function shell(state, shooterId, targetId) {
  const target = shellTargets(state, shooterId).find((t) => t.id === targetId);
  if (!target) throw new Error(`${shooterId} cannot shell ${targetId}`);
  const next = structuredClone(state);
  const effect = shellEffect(next, target);
  next.active.points -= effect.cost;
  next.active.acted = true;
  next.active.used.push(shooterId);
  const victim = getStack(next, targetId);
  const paid = `${effect.cost} point${effect.cost === 1 ? '' : 's'}`;
  if (effect.kind === 'trench') {
    const hex = key(victim.col, victim.row);
    next.defense[hex] -= effect.chips;
    next.log.push(`${shooterId} shells the trenches at ${targetId} (${paid}): -${effect.chips} chip${effect.chips === 1 ? '' : 's'}, ${next.defense[hex]} left`);
  } else {
    loseMen(next, victim, 1);
    next.log.push(`${shooterId} shells ${targetId} (${paid}): -1 man, ${victim.men} left`);
  }
  return next;
}

// An attack. An assault with strictly more strength wins: the attacker pays ASSAULT_COST men and the defender is
// driven out, or destroyed if it has nowhere to go. A prepared assault is the same for `preparedCost` points in
// all, and the attacker pays PREPARED_SAVING men fewer. An attacker without the upper hand grinds: it loses 1 man
// and nobody moves; the defender's hex loses a trench chip, or once it has none the defender loses 1 man.
export function attack(state, attackerId, defenderId, prepared = false) {
  const legal = prepared ? legalPrepared(state, attackerId) : legalAttacks(state, attackerId);
  if (!legal.some((t) => t.id === defenderId)) {
    throw new Error(`Illegal ${prepared ? 'prepared ' : ''}attack ${attackerId} -> ${defenderId}`);
  }
  const next = structuredClone(state);
  const attacker = getStack(next, attackerId);
  const defender = getStack(next, defenderId);
  const a = next.active;
  const info = assaultInfo(next, attacker, defender);
  a.points -= prepared ? a.preparedCost : a.attackCost;
  a.acted = true;
  a.used.push(attackerId);

  const hex = key(defender.col, defender.row);
  const stripped = !info.wins && (next.defense[hex] ?? 0) > trenchFloor(next, defender.col, defender.row);
  if (stripped) next.defense[hex] -= 1;
  const attackerLoss = loseMen(next, attacker, info.wins ? info.cost - (prepared ? PREPARED_SAVING : 0) : 1);
  const defenderLoss = loseMen(next, defender, info.wins ? 0 : stripped ? 0 : 1);
  const battle = {
    attackerId,
    defenderId,
    winnerId: info.wins ? attackerId : null,
    loserId: defenderId,
    defenderCol: defender.col,
    defenderRow: defender.row,
  };
  const what = info.wins ? (prepared ? 'assaults (prepared)' : 'assaults') : 'grinds down';
  next.log.push(
    `${attackerId} (${info.attackStrength}) ${what} ${defenderId} (${info.defenseStrength}): ` +
      `${attackerId} loses ${attackerLoss}, ${defenderId} loses ${defenderLoss}${stripped ? ', -1 trench chip' : ''}.`,
  );
  if (info.wins) {
    pushMarker(next, defender.owner, next.surrender.routPush);
    next.log.push(`${defender.owner} is shaken by the rout: the marker moves ${next.surrender.routPush} against it`);
  }
  if (info.wins && defender.men > 0) {
    if (retreatSites(next, defender).length) {
      next.pending = battle;
      return next;
    }
    const lost = loseMen(next, defender, defender.men);
    pushMarker(next, defender.owner, next.surrender.destroyPush ?? 0);
    next.log.push(`${defenderId} is pocketed and destroyed (${lost} men lost)`);
  }
  finishBattle(next, battle);
  return next;
}

// A beaten stack can retreat to any adjacent hex that holds no stack and lies outside every enemy zone, the
// assailant's included (measured from where it stands before it advances).
// It costs 1 gear, or 1 man if the stack has no gear but more than one man; a lone man retreats for free.
function retreatSites(state, loser) {
  return emptyNeighbors(state, loser).filter((n) => !inEnemyZoc(state, loser.owner, n.col, n.row));
}

export function retreatOptions(state) {
  const pending = state.pending;
  if (!pending) return [];
  return retreatSites(state, getStack(state, pending.loserId));
}

function finishBattle(next, battle) {
  next.stacks = next.stacks.filter((s) => s.men > 0);
  // A retreating or destroyed defender leaves its trenches behind before the winner moves in.
  trimTrenches(next);
  next.pending = null;
  // An attacker with the upper hand takes the hex if the defender left it or was destroyed.
  const attacker = getStack(next, battle.attackerId);
  if (
    attacker &&
    battle.winnerId === battle.attackerId &&
    !stackAt(next, battle.defenderCol, battle.defenderRow)
  ) {
    attacker.col = battle.defenderCol;
    attacker.row = battle.defenderRow;
    if (canTakeGear(next, attacker)) attacker.gear += 1;
    next.log.push(`${attacker.id} advances to (${attacker.col},${attacker.row}) and gains experience`);
  }
  updateTowns(next);
}

function requirePending(state) {
  if (!state.pending) throw new Error('No battle awaiting a decision');
  return state.pending;
}

export function resolveRetreat(state, col, row) {
  const pending = requirePending(state);
  if (!retreatOptions(state).some((o) => o.col === col && o.row === row)) {
    throw new Error(`Illegal retreat to ${col},${row}`);
  }
  const next = structuredClone(state);
  const loser = getStack(next, pending.loserId);
  const free = loser.gear === 0 && loser.men < 2;
  const cost = free ? 'nothing' : loser.gear > 0 ? '1 gear' : '1 man';
  if (!free) {
    if (loser.gear > 0) loser.gear -= 1;
    else loseMen(next, loser, 1);
  }
  loser.col = col;
  loser.row = row;
  next.log.push(`${loser.id} retreats to (${col},${row}), losing ${cost}`);
  finishBattle(next, pending);
  return next;
}

// Friendly stacks the given stack can walk onto this turn to merge into (free, in the move phase): within walking
// reach, supplied, and with room for the men. Each entry is `{ stack, dist }`.
function mergeReach(state, id) {
  const stack = getStack(state, id);
  if (!mayWalk(state, stack)) return [];
  const friends = new Map();
  walkReach(state, stack, friends);
  const supplied = supplyAfterLeaving(state, stack);
  return [...friends]
    .map(([friendId, dist]) => ({ stack: getStack(state, friendId), dist }))
    .filter((m) => supplied.has(key(m.stack.col, m.stack.row)) && mergePlan(state, stack, m.stack));
}

export function legalMerges(state, id) {
  return mergeReach(state, id).map((m) => m.stack);
}

// Pays for one menu entry of the banked points; what is left stays banked until the turn ends.
function spend(next, cost) {
  const a = next.active;
  a.points -= cost;
  a.acted = true;
}

// What a merge of `source` into `target` moves. The target takes all the men and gear it may (men up to the men cap,
// gear up to the gear cap); gear beyond the cap stays behind in the source with one man. Null when nothing could
// move: the men would pass the cap or the source has no man to spare.
function mergePlan(state, source, target) {
  const room = gearCap(state, source.owner) - target.gear;
  const gear = Math.max(0, Math.min(source.gear, room));
  const kept = source.gear - gear;
  const left = kept > 0 ? 1 : 0;
  const men = source.men - left;
  if (men < 1 || target.men + men > stackCap(state, source.owner)) return null;
  return { men, gear, left, kept };
}

// Merging is walking onto a friendly stack: it costs the walk, and the merged stack has walked at least that far.
export function mergeStacks(state, sourceId, targetId) {
  const entry = mergeReach(state, sourceId).find((m) => m.stack.id === targetId);
  if (!entry) throw new Error(`Illegal merge ${sourceId} -> ${targetId}`);
  const next = structuredClone(state);
  const source = getStack(next, sourceId);
  const target = getStack(next, targetId);
  const plan = mergePlan(next, source, target);
  const walked = source.motor === 2 ? next.move : source.moved + entry.dist;
  target.men += plan.men;
  target.gear += plan.gear;
  target.moved = Math.max(target.moved, walked);
  if (plan.left) {
    source.men = plan.left;
    source.gear = plan.kept;
    source.moved = walked;
    source.motor = 0;
  } else {
    next.stacks = next.stacks.filter((s) => s.id !== sourceId);
  }
  trimTrenches(next);
  next.log.push(plan.left
    ? `${sourceId} merges into ${targetId} (${target.men} men, ${target.gear} gear); ${sourceId} stays behind with ${plan.left} men and ${plan.kept} gear`
    : `${sourceId} merges into ${targetId} (${target.men} men, ${target.gear} gear)`);
  updateTowns(next);
  return next;
}

export function legalSplits(state, id) {
  const stack = getStack(state, id);
  const a = activeFor(state, 'logistics', stack);
  return a && a.mode === 'split' && poolReady(state) ? poolOptions(state, 'split', stack) : [];
}

export function splitStack(state, id, col, row) {
  if (!legalSplits(state, id).some((h) => h.col === col && h.row === row)) {
    throw new Error(`Illegal split of ${id} to ${col},${row}`);
  }
  const next = structuredClone(state);
  const stack = getStack(next, id);
  const sent = Math.floor(stack.men / 2);
  const gearSent = Math.floor(stack.gear / 2);
  stack.men -= sent;
  stack.gear -= gearSent;
  const newId = `${stack.owner}${++next.idCounters[stack.owner]}`;
  // The new stack has used its walk getting there.
  next.stacks.push({
    id: newId, owner: stack.owner, col, row,     men: sent, gear: gearSent,
    moved: next.move, motor: 0, halted: false, stalled: false, cut: 0,
  });
  next.log.push(`${id} splits: ${newId} (${sent} men${gearSent ? `, ${gearSent} gear` : ''}) at (${col},${row})`);
  updateTowns(next);
  spend(next, next.active.menu.split);
  return next;
}

// Free recruits, one a turn whatever the doctrine (`recruits` in cards.json), arrive in the build phase.
export function recruitsFor(state) {
  return state.recruitsPerTurn;
}

// Empty home towns where the current player may put a new recruit: on its own soil, not taken by the enemy or ruined,
// and where a new stack would not be cut off from home.
function muster(state) {
  const owner = state.current;
  return state.towns.filter((t) => t.home === owner && t.holder === owner && !isRuined(state, t.col, t.row)
    && !stackAt(state, t.col, t.row) && !isCutOff(state, { owner, col: t.col, row: t.row })).map((t) => ({ col: t.col, row: t.row, name: t.name }));
}

// Where the current player may muster one of its free recruits.
export function recruitSites(state) {
  if (state.over || state.pending || state.mobilization || state.phase !== 'build' || !(state.recruits[state.current] > 0)) return [];
  return muster(state);
}

// A recruit arrives as a new 1-man stack on an empty home town.
function addRecruit(next, col, row) {
  const owner = next.current;
  const id = `${owner}${++next.idCounters[owner]}`;
  next.stacks.push({
    id, owner, col, row, men: 1, gear: 0, moved: next.move, motor: 0, halted: false, stalled: false, cut: 0,
  });
  return { id, town: next.towns.find((t) => t.col === col && t.row === row) };
}

// Free recruits not placed by the end of the turn are lost.
export function placeRecruit(state, col, row) {
  if (!recruitSites(state).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot muster a recruit at ${col},${row}`);
  const next = structuredClone(state);
  const owner = next.current;
  next.recruits[owner] -= 1;
  const { id, town } = addRecruit(next, col, row);
  next.log.push(`${id} (1 recruit) musters at ${town.name} (${next.recruits[owner]} left)`);
  return next;
}

// The Home Front recruit order raises a new stack on an empty home town, or adds a man to a stack already standing on
// a home town (own, held, not ruined, in supply) that is below the men cap and was not reinforced this turn.
export function orderRecruitSites(state) {
  const a = state.active;
  if (!a || a.kind !== 'homefront' || a.mode !== 'recruit' || !poolReady(state)) return [];
  const owner = state.current;
  const cap = stackCap(state, owner);
  const reinforce = state.towns.filter((t) => {
    const stack = stackAt(state, t.col, t.row);
    return stack && stack.owner === owner && stack.men < cap && !stack.reinforced && t.home === owner && t.holder === owner
      && !isRuined(state, t.col, t.row) && !isCutOff(state, stack);
  }).map((t) => ({ col: t.col, row: t.row, name: t.name }));
  return [...muster(state), ...reinforce];
}

export function orderRecruit(state, col, row) {
  if (!orderRecruitSites(state).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot recruit at ${col},${row}`);
  const next = structuredClone(state);
  const stack = stackAt(next, col, row);
  const town = next.towns.find((t) => t.col === col && t.row === row);
  if (stack) {
    stack.men += 1;
    stack.reinforced = true;
    next.log.push(`${stack.id} is reinforced by a recruit at ${town.name} (${stack.men} men)`);
  } else {
    const raised = addRecruit(next, col, row);
    next.log.push(`${raised.id} (1 recruit) is raised at ${town.name}`);
  }
  spend(next, next.active.menu.recruit);
  return next;
}

// Pool menu entries that need no target: relief on the home front, which pulls the marker back toward the centre.
// It is spent directly, in the build phase (the same one in which a recruit is placed).
export function applyPool(state, mode) {
  const a = state.active;
  if (!a || a.kind !== 'homefront' || !(mode in a.menu) || TARGETED.has(mode) || a.points < a.menu[mode] || state.pending
    || state.phase !== modePhase(mode)) {
    throw new Error(`Cannot use ${mode} now`);
  }
  const next = structuredClone(state);
  const owner = next.current;
  const eased = Math.min(a.values.relief, Math.max(0, deficit(next, owner)));
  pushMarker(next, owner, -eased);
  next.log.push(`${owner} relief: the marker moves back by ${eased}`);
  spend(next, next.active.menu[mode]);
  return next;
}

// Applies a targeted pool entry (trench, motor, rally) to the chosen stack.
export function applyToStack(state, id) {
  const stack = getStack(state, id);
  if (!isDirectOrder(state) || !eligibleStacks(state).some((s) => s.id === id) || !stack) {
    throw new Error(`Order cannot target ${id}`);
  }
  const next = structuredClone(state);
  const target = getStack(next, id);
  const a = next.active;
  switch (a.mode) {
    case 'trench': {
      const k = key(target.col, target.row);
      next.defense[k] = (next.defense[k] ?? 0) + 1;
      next.log.push(`Trench built at (${target.col},${target.row})`);
      break;
    }
    case 'motor':
      target.motor = 2;
      next.log.push(`${id} is motorized: double move`);
      break;
    case 'rally':
      target.gear += 1;
      next.log.push(`${id} rallies: +1 gear`);
      break;
    default:
      throw new Error(`Unknown order ${a.kind}/${a.mode}`);
  }
  spend(next, a.menu[a.mode]);
  return next;
}

export function endTurn(state) {
  if (state.mobilization) throw new Error('The armies are still mobilizing');
  if (state.pending) throw new Error('Resolve the battle first');
  if (state.over) throw new Error('The game is over');
  const next = structuredClone(state);
  if (next.active) finishActive(next);
  draw(next, next.current, next.drawPerTurn);
  if (next.over) return next;
  const ender = next.current;
  const enemy = PLAYERS.find((p) => p !== ender);
  // The nation breaks when the marker has moved against it as far as its wall, checked at the end of its own turn.
  updateTowns(next);
  if (deficit(next, ender) >= wallOf(next, ender)) {
    endGame(next, ender, 'will to fight broken');
    return next;
  }
  next.current = enemy;
  if (next.current === next.firstMover) next.turn += 1;
  next.played = 0;
  next.phase = 'cards';
  // Surrounded stacks bleed at the start of each of their owner's turns: a gear chip first, then a man every turn.
  for (const stack of next.stacks.filter((s) => s.owner === next.current)) {
    if (!isCutOff(next, stack)) {
      stack.cut = 0;
      continue;
    }
    stack.cut += 1;
    if (stack.gear > 0) {
      stack.gear -= 1;
      next.log.push(`${stack.id} is surrounded and loses 1 gear`);
    } else {
      loseMen(next, stack, 1);
      next.log.push(`${stack.id} is surrounded and loses 1 man`);
    }
  }
  next.stacks = next.stacks.filter((s) => s.men > 0);
  trimTrenches(next);
  for (const stack of next.stacks) {
    if (stack.owner === next.current) {
      stack.moved = 0;
      stack.motor = 0;
      stack.halted = false;
      stack.stalled = false;
      stack.reinforced = false;
    }
  }
  next.recruits = { A: 0, B: 0 };
  next.log.push(`Turn ${next.turn}: Player ${next.current}`);
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// Mobilization: the armies are placed before the war (design.txt M24). `beginMobilization` empties the map and
// opens rounds in which the players place men chips alternately; each doctrine adds one feature that scales with its
// level. When the end is called (between rounds, or after the last one), unplaced chips are forfeited, Logistics
// moves and Offensive gear follow, and the war starts with the caller.
// state.mobilization: { phase: 'place' | 'between' | 'moves' | 'gear', round, order: [first, last], actor,
// left: { men, recruits, forts, moves, gear }, caller, queue: [[phase, owner]...], moved: [stack ids] }.
// ---------------------------------------------------------------------------------------------------------------

// What each doctrine gives during mobilization, by level: the stack cap, forts and recruits per round, stacks moved
// after the call and gear chips placed after that.
export function mobilizationLevels(state, owner) {
  const level = (suit) => doctrineLevel(state, owner, suit);
  return {
    height: stackCap(state, owner),
    forts: level('defensive'),
    recruits: level('willingness'),
    moves: level('reorganizational'),
    gear: level('aggressive'),
  };
}

// The higher Logistics level places last in a round. With equal levels the order alternates every round, and the
// first round is decided by the seed.
function roundOrder(state, previous) {
  const [a, b] = PLAYERS.map((p) => doctrineLevel(state, p, 'reorganizational'));
  if (a !== b) return a > b ? [PLAYERS[1], PLAYERS[0]] : [PLAYERS[0], PLAYERS[1]];
  if (previous) return [...previous].reverse();
  return nextRandom(state) < 0.5 ? [...PLAYERS] : [...PLAYERS].reverse();
}

function placing(next, owner) {
  const m = next.mobilization;
  const levels = mobilizationLevels(next, owner);
  m.actor = owner;
  m.phase = 'place';
  next.current = owner;
  m.left = { men: roundMen(next, m.round), recruits: levels.recruits, forts: levels.forts, moves: 0, gear: 0 };
}

// The men chips each player places in round `round` (from 0); the last listed round repeats until someone ends it.
export function roundMen(state, round) {
  const rounds = state.mobilizationRules.rounds;
  return rounds[Math.min(round, rounds.length - 1)];
}

export function beginMobilization(state) {
  const next = structuredClone(state);
  next.stacks = [];
  next.idCounters = { A: 0, B: 0 };
  next.recruits = { A: 0, B: 0 };
  next.forts = {};
  next.mobilization = { phase: 'place', round: 0, order: roundOrder(next, null), actor: null, left: null, caller: null, queue: [], moved: [] };
  placing(next, next.mobilization.order[0]);
  next.log = [`Mobilization, round 1: Player ${next.current} places first`];
  return next;
}

// Where `owner` may place chips: own territory, inside supply, outside every enemy zone and, unless `frontline`, not
// touching the border (a neighbouring hex that is enemy or neutral ground). `ignoreId` leaves one stack out (the one
// being moved).
export function placementZone(state, owner, ignoreId = null, frontline = false) {
  const base = ignoreId ? { ...state, stacks: state.stacks.filter((s) => s.id !== ignoreId) } : state;
  const { reach } = supplyScan(base, owner);
  const touchesBorder = (col, row) =>
    !frontline && neighbors(col, row).some((n) => inBounds(base, n.col, n.row) && territoryOf(base, n.col, n.row) !== owner);
  const zone = new Set();
  for (let row = 0; row < base.rows; row++) {
    for (let col = 0; col < base.cols; col++) {
      if (!inBounds(base, col, row) || territoryOf(base, col, row) !== owner) continue;
      const there = stackAt(base, col, row);
      if (!reach.has(key(col, row)) || inEnemyZoc(base, owner, col, row) || (there && there.owner !== owner) || touchesBorder(col, row)) continue;
      zone.add(key(col, row));
    }
  }
  return zone;
}

const toHex = (hexKey) => {
  const [col, row] = hexKey.split(',').map(Number);
  return { col, row };
};

// The action is only legal in this phase, and only the actor may act.
function requirePhase(state, phase) {
  const m = state.mobilization;
  if (!m || m.phase !== phase) throw new Error(`Not possible now: ${phase === 'between' ? 'wait for the end of a round (between rounds)' : `this is not the ${phase} step`}`);
  return m;
}

// Placing or moving must leave every stack of both players in supply.
function requireSupplied(next) {
  const cut = next.stacks.find((s) => isCutOff(next, s));
  if (cut) throw new Error(`${cut.id} would be cut off from supply`);
}

function newStack(next, owner, col, row, men) {
  const id = `${owner}${++next.idCounters[owner]}`;
  next.stacks.push({ id, owner, col, row, men, gear: 0, moved: 0, motor: 0, halted: false, stalled: false, cut: 0 });
  return id;
}

// Hexes on or next to a settlement that belongs to `owner` (home town, not in enemy hands).
function nearOwnTown(state, owner) {
  const towns = state.towns.filter((t) => t.home === owner && t.holder === owner);
  return (h) => towns.some((t) => distance(t, h) <= 1);
}

// Hexes where the current placer may add men chips: in the zone, on or next to one of their settlements, empty or an
// own stack below the cap.
export function placeSites(state) {
  const m = state.mobilization;
  if (!m || m.phase !== 'place' || m.left.men <= 0) return [];
  const cap = mobilizationLevels(state, m.actor).height;
  const near = nearOwnTown(state, m.actor);
  return [...placementZone(state, m.actor)].map(toHex)
    .filter((h) => near(h) && (stackAt(state, h.col, h.row)?.men ?? 0) < cap);
}

// Adds `count` men chips (from this round's quota) to the stack on a hex, creating it if the hex is empty.
export function placeMen(state, col, row, count = 1) {
  const m = requirePhase(state, 'place');
  if (!placeSites(state).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot place men at ${col},${row}`);
  const cap = mobilizationLevels(state, m.actor).height;
  const existing = stackAt(state, col, row)?.men ?? 0;
  if (existing + count > cap) throw new Error(`A stack holds at most ${cap} men`);
  if (count > m.left.men) throw new Error(`Only ${m.left.men} men left to place`);
  const next = structuredClone(state);
  const stack = stackAt(next, col, row);
  if (stack) stack.men += count;
  else newStack(next, m.actor, col, row, count);
  next.mobilization.left.men -= count;
  requireSupplied(next);
  updateTowns(next);
  next.log.push(`${m.actor} places ${count} ${count === 1 ? 'man' : 'men'} at (${col},${row})`);
  return next;
}

// Empty home towns where a Willingness recruit may stand (the zone rules apply).
export function musterSites(state) {
  const m = state.mobilization;
  if (!m || m.phase !== 'place' || m.left.recruits <= 0) return [];
  const zone = placementZone(state, m.actor);
  return state.towns
    .filter((t) => t.home === m.actor && t.holder === m.actor && !stackAt(state, t.col, t.row) && zone.has(key(t.col, t.row)))
    .map((t) => ({ col: t.col, row: t.row, name: t.name }));
}

// A Willingness recruit: a new 1-man stack on an empty home town, on top of the round's men.
export function musterRecruit(state, col, row) {
  const m = requirePhase(state, 'place');
  if (m.left.recruits <= 0) throw new Error('No recruits left this round');
  if (!musterSites(state).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot muster a recruit at ${col},${row}`);
  const next = structuredClone(state);
  const id = newStack(next, m.actor, col, row, 1);
  next.mobilization.left.recruits -= 1;
  requireSupplied(next);
  updateTowns(next);
  next.log.push(`${id} (1 recruit) musters at ${next.towns.find((t) => t.col === col && t.row === row).name}`);
  return next;
}

// Where a fort may go: on or next to a settlement, empty or not.
export function fortSites(state) {
  const m = state.mobilization;
  if (!m || m.phase !== 'place' || m.left.forts <= 0) return [];
  const near = nearOwnTown(state, m.actor);
  const cap = trenchCap(state, m.actor);
  return [...placementZone(state, m.actor)].map(toHex).filter((h) => near(h) && (state.forts[key(h.col, h.row)] ?? 0) < cap);
}

// A fort is `fortChips` (1) permanent defence chip: it survives on an empty hex and sits outside the trench limit. A
// hex holds at most Defensive level + 1 fort chips.
export function placeFort(state, col, row) {
  const m = requirePhase(state, 'place');
  if (m.left.forts <= 0) throw new Error('No forts left this round');
  if (!fortSites(state).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot place a fort at ${col},${row}`);
  const next = structuredClone(state);
  const hex = key(col, row);
  const chips = next.mobilizationRules.fortChips;
  next.defense[hex] = (next.defense[hex] ?? 0) + chips;
  next.forts[hex] = (next.forts[hex] ?? 0) + chips;
  next.mobilization.left.forts -= 1;
  next.log.push(`${m.actor} builds a fort at (${col},${row})`);
  return next;
}

// The actor is done for this round: the quota must be placed unless no hex can take another chip. The first placer
// hands over to the second; after the second the round is over.
export function donePlacing(state) {
  const m = requirePhase(state, 'place');
  if (m.left.men > 0 && placeSites(state).length > 0) throw new Error(`Place all ${m.left.men} men first`);
  const next = structuredClone(state);
  const nm = next.mobilization;
  if (m.actor === m.order[0]) {
    placing(next, m.order[1]);
    return next;
  }
  nm.phase = 'between';
  nm.left = { men: 0, recruits: 0, forts: 0, moves: 0, gear: 0 };
  next.log.push(`Round ${m.round + 1} placed: either player may end mobilization`);
  return next;
}

export function nextRound(state) {
  const m = requirePhase(state, 'between');
  const next = structuredClone(state);
  const nm = next.mobilization;
  nm.round += 1;
  nm.order = roundOrder(next, m.order);
  placing(next, nm.order[0]);
  next.log.push(`Round ${nm.round + 1}: Player ${nm.actor} places first`);
  return next;
}

// Either player ends mobilization between rounds. Unplaced chips of both are forfeited, and the caller moves first.
export function callEnd(state, owner) {
  requirePhase(state, 'between');
  if (!PLAYERS.includes(owner)) throw new Error('Unknown player');
  return finishCall(structuredClone(state), owner);
}

function finishCall(next, caller) {
  const m = next.mobilization;
  const other = PLAYERS.find((p) => p !== caller);
  m.caller = caller;
  m.queue = [['moves', other], ['moves', caller], ['gear', other], ['gear', caller]];
  next.log.push(`Player ${caller} ends mobilization and will move first; unplaced chips are forfeited`);
  advanceStep(next);
  return next;
}

// Runs the next step that its owner has anything to do in; when none are left the war starts.
function advanceStep(next) {
  const m = next.mobilization;
  while (m.queue.length) {
    const [phase, owner] = m.queue.shift();
    const amount = mobilizationLevels(next, owner)[phase];
    if (amount <= 0) continue;
    m.phase = phase;
    m.actor = owner;
    next.current = owner;
    m.moved = [];
    m.left = { men: 0, recruits: 0, forts: 0, moves: phase === 'moves' ? amount : 0, gear: phase === 'gear' ? amount : 0 };
    next.log.push(phase === 'moves'
      ? `Player ${owner} may move ${amount} stack${amount === 1 ? '' : 's'}`
      : `Player ${owner} may place ${amount} gear`);
    return;
  }
  startWar(next);
}

function startWar(next) {
  const caller = next.mobilization.caller;
  for (const stack of next.stacks) Object.assign(stack, { moved: 0, motor: 0, halted: false, stalled: false });
  next.mobilization = null;
  next.firstMover = caller;
  next.current = caller;
  next.turn = 1;
  next.played = 0;
  next.recruits = { A: 0, B: 0 };
  next.phase = 'cards';
  next.active = null;
  trimTrenches(next);
  updateTowns(next);
  next.log.push(`The war begins: Player ${caller} moves first`);
}

// Ends the current Logistics or Offensive step (what is left of it is lost).
export function finishStep(state) {
  const m = state.mobilization;
  if (!m || (m.phase !== 'moves' && m.phase !== 'gear')) throw new Error('No step to finish');
  const next = structuredClone(state);
  advanceStep(next);
  return next;
}

// Empty hexes an own stack may be moved to after the call (it counts as the stack's one move).
export function lateMoveSites(state, id) {
  const m = state.mobilization;
  const stack = getStack(state, id);
  if (!m || m.phase !== 'moves' || m.left.moves <= 0 || !stack || stack.owner !== m.actor || m.moved.includes(id)) return [];
  return [...placementZone(state, m.actor, id, true)].map(toHex).filter((h) => !stackAt(state, h.col, h.row));
}

export function lateMove(state, id, col, row) {
  const m = requirePhase(state, 'moves');
  if (!lateMoveSites(state, id).some((h) => h.col === col && h.row === row)) throw new Error(`Cannot move ${id} to ${col},${row}`);
  const next = structuredClone(state);
  const stack = getStack(next, id);
  next.log.push(`${id} moves (${stack.col},${stack.row}) -> (${col},${row})`);
  stack.col = col;
  stack.row = row;
  next.mobilization.moved.push(id);
  next.mobilization.left.moves -= 1;
  requireSupplied(next);
  trimTrenches(next);
  updateTowns(next);
  return next;
}

// Own stacks that can still take a gear chip.
export function gearTargets(state) {
  const m = state.mobilization;
  if (!m || m.phase !== 'gear' || m.left.gear <= 0) return [];
  return state.stacks.filter((s) => s.owner === m.actor && canTakeGear(state, s));
}

export function placeGear(state, id) {
  const m = requirePhase(state, 'gear');
  if (m.left.gear <= 0) throw new Error('No gear left to place');
  if (!gearTargets(state).some((s) => s.id === id)) throw new Error(`${id} cannot take more gear`);
  const next = structuredClone(state);
  getStack(next, id).gear += 1;
  next.mobilization.left.gear -= 1;
  next.log.push(`${id} receives 1 gear`);
  return next;
}
