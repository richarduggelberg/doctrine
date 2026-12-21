import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyPool, applyToStack, attack, beginMobilization, cardIssue, stackCap, chooseMode, countryAt, createGame as createRaw, discardCard, eligibleStacks, endOrder,
  endPhase, endTurn, PHASES, featuresAt, fortification, frontOwners, improvise, improviseIssue, inBounds, inEnemyZoc, isCutOff, legalAttacks, legalMerges, legalMoves, legalPrepared, legalSplits,
  mergeStacks, modePhase, moveStack, cardValue, setIssue, playCard, resolveRetreat, retreatOptions, shell, shellCost,
  orderRecruit, orderRecruitSites, shellTargets, splitStack, placeRecruit, recruitSites, recruitsFor,
  stackAt, strength, terrainAt, terrainBonus, territoryOf, wallOf, deficit, isRuined, supplyScan, trenchFloor,
} from '../js/engine.js';
import { distance, neighbors } from '../js/hex.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
// Tests start in the move phase so stacks can walk at once; the phase tests go back to the cards phase themselves.
const createGame = (...args) => ({ ...createRaw(...args), phase: 'move' });
const map = read('../data/map.json');
const config = read('../data/cards.json');
// The tiny test maps have far-off capitals: a roomy supply range keeps their stacks supplied. Supply tests set their own.
config.supplyRange = 8;
// Tests pin their own doctrines so they do not depend on the default scenario in cards.json.
config.doctrine = {
  A: { cards: { aggressive: 3, reorganizational: 2, defensive: 1, willingness: 0 } },
  B: { cards: { defensive: 3, willingness: 2, reorganizational: 1, aggressive: 0 } },
};

// Put a specific card (suit letter S/C/D/H, rank 2-14) in the current player's hand; hands are otherwise random.
function give(state, suit, rank) {
  const next = structuredClone(state);
  const hand = next.hands[next.current];
  hand.push({ uid: `test-${suit}${rank}-${hand.length}`, suit: config.suits[suit], rank });
  return next;
}

// The phase in which each suit's points are first spent: Offensive in the strike, Logistics (motorize, split) in the
// move, Defence and Home Front in the build.
const SUIT_PHASE = { S: 'strike', D: 'move', C: 'build', H: 'build' };
// Like endPhase, a pool order's menu entry follows the phase: the only entry spent there, or none to choose from.
function at(state, phase) {
  const next = { ...state, phase };
  if (next.active?.menu) {
    const here = Object.keys(next.active.menu).filter((m) => modePhase(m) === phase);
    next.active = { ...next.active, mode: here.length === 1 ? here[0] : null };
  }
  return next;
}

// Plays a card and goes to the phase where its points are spent (or the given one).
function play(state, suit, rank, phase = SUIT_PHASE[suit]) {
  const given = give({ ...state, phase: 'cards', played: 0 }, suit, rank);
  return at(playCard(given, given.hands[given.current].at(-1).uid), phase);
}

function playSet(state, suit, ...ranks) {
  let given = { ...state, phase: 'cards', played: 0 };
  for (const rank of ranks) given = give(given, suit, rank);
  const hand = given.hands[given.current];
  return at(playCard(given, ...hand.slice(-ranks.length).map((c) => c.uid)), SUIT_PHASE[suit]);
}

// A play made but left in the cards phase.
function deal(state, suit, rank) {
  const given = give(cardsTurn({ ...state, played: 0 }), suit, rank);
  return playCard(given, given.hands[given.current].at(-1).uid);
}

// Override suit counts in a player's doctrine.
function setDoctrine(state, owner, cards) {
  const next = structuredClone(state);
  Object.assign(next.doctrine[owner].cards, cards);
  return next;
}

// Tiny map: A1 at (1,2) next to B1 at (2,2).
function duel(a, b, terrain = {}) {
  return createGame(
    {
      cols: 7,
      rows: 5,
      borderCol: 1,
      terrain,
      capitals: { A: { col: 0, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: a },
        { owner: 'B', col: 2, row: 2, men: b },
      ],
    },
    config,
  );
}

// A new turn starts in the cards phase: skip on to the move phase.
const toAction = (state) => (state.phase === 'cards' ? at(state, 'move') : state);
const cardsTurn = (state) => ({ ...state, phase: 'cards' });

// Player A's weakest Offensive: a 2 with no doctrine is worth 1 point, just enough for one attack.
const bare = (state) => play(setDoctrine(state, 'A', { aggressive: 0 }), 'S', 2);
const fight = (a, b, terrain = {}) => attack(bare(duel(a, b, terrain)), 'A1', 'B1');

// A duel with an empty hex between the stacks: B1 at (4,2).
function gapDuel(a, b) {
  const state = duel(a, b);
  state.stacks[1].col = 4;
  return state;
}

// A duel where B has a second stack far away, so destroying B1 does not end the game.
function duelWithReserve(a, b) {
  const state = duel(a, b);
  state.stacks.push({ id: 'B9', owner: 'B', col: 6, row: 0,   men: 3, gear: 0, spent: false });
  return state;
}

// Surround B1 at (2,2) with 1-man stacks of A, so it has no hex to retreat to.
function boxIn(state) {
  for (const n of neighbors(2, 2)) {
    if ((n.col === 1 && n.row === 2) || !inBounds(state, n.col, n.row)) continue;
    state.stacks.push({ id: `F${n.col}${n.row}`, owner: 'A', col: n.col, row: n.row, men: 1, gear: 0 });
  }
  return state;
}

test('neighbor relation is symmetric and distance matches adjacency', () => {
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 6; col++) {
      for (const n of neighbors(col, row)) {
        assert.ok(neighbors(n.col, n.row).some((b) => b.col === col && b.row === row));
        assert.equal(distance({ col, row }, n), 1);
      }
    }
  }
});

test('setup: an empty map, full hands, and a seeded 52-card deck per player without jokers', () => {
  const state = createGame(map, config, 42);
  assert.deepEqual(state.stacks, [], 'the armies are placed in the mobilization phase');
  assert.ok(beginMobilization(state).mobilization, 'and every game starts with it');
  for (const p of ['A', 'B']) {
    assert.equal(state.hands[p].length, config.startHand);
    const cards = [...state.decks[p], ...state.hands[p]];
    assert.equal(cards.length, 52);
    assert.equal(new Set(cards.map((c) => c.uid)).size, 52);
    for (const suit of Object.values(config.suits)) {
      assert.deepEqual(cards.filter((c) => c.suit === suit).map((c) => c.rank).sort((x, y) => x - y),
        [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    }
  }
  assert.deepEqual(createGame(map, config, 42).hands, state.hands);
  assert.notDeepEqual(createGame(map, config, 43).hands, state.hands);
});

test('each capital stands in its own territory', () => {
  const state = createGame(map, config, 1);
  assert.equal(territoryOf(state, state.capitals.A.col, state.capitals.A.row), 'A');
  assert.equal(territoryOf(state, state.capitals.B.col, state.capitals.B.row), 'B');
});

test('attacking needs an Offensive card, but moving does not', () => {
  const state = duel(3, 3);
  assert.deepEqual(legalAttacks(state, 'A1'), []);
  assert.ok(legalMoves(state, 'A1').length > 0);
});

test('rank values and the doctrine shift set a card\'s points; doctrine only ever adds', () => {
  const state = duel(3, 4);
  const values = (owner, suit) => [2, 10, 11, 13, 14].map((r) => cardValue(state, owner, suit, r));
  // A has 3 aggressive cards (+3), 2 reorganizational (+2), 1 defensive (+1) and no willingness (+0).
  assert.deepEqual(values('A', 'aggressive'), [4, 4, 5, 5, 6]);
  assert.deepEqual(values('A', 'reorganizational'), [3, 3, 4, 4, 5]);
  assert.deepEqual(values('A', 'defensive'), [2, 2, 3, 3, 4]);
  assert.deepEqual(values('B', 'aggressive'), [1, 1, 2, 2, 3], 'no doctrine: the plain rank values');
  assert.equal(play(state, 'S', 9).active.points, 4); // a number card under level 3 is worth 4
  assert.equal(play(state, 'S', 14).active.points, 6);
  assert.equal(play(endTurn(state), 'S', 9).active.points, 1, 'the lowest value is still 1 point');
  assert.equal(play(setDoctrine(state, 'A', { aggressive: 9 }), 'S', 9).active.points, 4, 'level is capped');
  const king = play(state, 'S', 13).active;
  assert.equal(king.name, 'Offensive', 'face cards have no ability, only a higher value');
  assert.deepEqual([king.attackCost, king.shellCost], [1, 2]);
});

test('same-suit cards played as a set add their points, plus 1 per card beyond the first', () => {
  const state = duel(3, 3);
  const pair = playSet(state, 'S', 2, 3);
  assert.equal(pair.active.points, 9, '4 + 4 for the cards, +1 for the pair');
  assert.equal(pair.played, 1, 'one order');
  assert.equal(playSet(state, 'S', 2, 3, 5).active.points, 14, '4 + 4 + 4, +2 for three cards');
  assert.equal(playSet(state, 'S', 11, 4).active.points, 10, 'a face counts for its value: 5 + 4, +1');
  const defence = playSet(endTurn(state), 'C', 2, 3).active;
  assert.deepEqual([defence.points, defence.values.limit], [9, 4], 'points add up; the trench limit follows doctrine');
  const mixed = give(give({ ...state, phase: 'cards' }, 'S', 2), 'C', 3);
  const hand = mixed.hands.A;
  assert.match(setIssue(mixed, hand.slice(-2)), /same suit/);
  assert.throws(() => playCard(mixed, hand.at(-2).uid, hand.at(-1).uid));
});

test('one play a turn, in the cards phase: a card, a set or an improvisation, and the points are banked by suit', () => {
  const start = { ...duel(3, 3), phase: 'cards' };
  assert.equal(start.phase, 'cards');
  const card = give(start, 'S', 5);
  assert.equal(cardIssue(card, card.hands.A.at(-1)), null, 'a card can be played before any stack can use it');
  const played = playCard(card, card.hands.A.at(-1).uid);
  assert.deepEqual([played.played, played.phase, played.active.kind, played.active.points], [1, 'cards', 'attack', 4]);
  const second = give(played, 'S', 6);
  assert.match(cardIssue(second, second.hands.A.at(-1)), /Only one play/);
  assert.throws(() => playCard(second, second.hands.A.at(-1).uid), /Only one play/);
  const action = endPhase(played);
  assert.equal(action.phase, 'strike');
  const late = give(action, 'S', 6);
  assert.match(cardIssue(late, late.hands.A.at(-1)), /cards phase/, 'no cards after the cards phase');
  assert.equal(endPhase(endPhase(played)).active, null, 'the points banked for the strike expire with it');
  assert.equal(endPhase(endPhase(played)).discards.A.length, 1, 'the card is spent');
  assert.equal(endTurn(played).played, 0, 'a new turn, a new play');
  assert.equal(endTurn(played).phase, 'cards');
});

test('a stack walks 2 hexes per turn; entering an enemy zone is free but ends the walk', () => {
  let state = gapDuel(3, 3); // A1 (1,2), B1 (4,2)
  const open = (s) => legalMoves(s, 'A1').map((h) => `${h.col},${h.row}`);
  assert.ok(open(state).includes('2,2'));
  state = moveStack(state, 'A1', 2, 2);
  assert.ok(open(state).includes('3,2'), 'the hex next to the enemy is enterable');
  state = moveStack(state, 'A1', 3, 2);
  assert.equal(state.stacks[0].halted, true);
  assert.deepEqual(legalMoves(state, 'A1'), [], 'halted in the zone');
  assert.equal(state.played, 0, 'moving costs no card');
  state = toAction(endTurn(endTurn(state)));
  assert.equal(state.stacks[0].halted, false);
  assert.ok(legalMoves(state, 'A1').length > 0, 'a new turn, a new walk');
});

test('a stack inside an enemy zone can only step out of it; the walk is still 2 hexes', () => {
  let state = duel(3, 3); // A1 (1,2) touches B1 (2,2)
  const first = legalMoves(state, 'A1').filter((h) => h.dist === 1).map((h) => `${h.col},${h.row}`);
  assert.ok(first.includes('0,2'));
  assert.ok(!first.includes('1,1') && !first.includes('1,3'), 'hexes next to the enemy are in its zone');
  state = moveStack(state, 'A1', 0, 2);
  assert.ok(legalMoves(state, 'A1').length > 0, 'a second hex');
  assert.ok(legalMoves(state, 'A1').every((h) => h.dist === 1), 'one hex of the walk is left');
  const [second] = legalMoves(state, 'A1');
  state = moveStack(state, 'A1', second.col, second.row);
  assert.deepEqual(legalMoves(state, 'A1'), []);
  assert.throws(() => moveStack(state, 'A1', 0, 1));
  assert.equal(legalMoves(moveStack(duel(3, 3), 'A1', 0, 2), 'B1').length, 0, 'only the current player moves');
});

test('one move can cover the whole walk: every hex within reach is a destination', () => {
  let state = gapDuel(3, 3); // A1 (1,2), B1 (4,2)
  const reach = legalMoves(state, 'A1');
  assert.ok(reach.some((h) => h.dist === 2), 'two-hex destinations are listed');
  assert.ok(reach.every((h) => h.dist <= 2));
  const far = reach.find((h) => h.dist === 2 && !(h.col === 3 && h.row === 2));
  state = moveStack(state, 'A1', far.col, far.row);
  assert.equal(state.stacks[0].moved, 2);
  assert.deepEqual(legalMoves(state, 'A1'), [], 'the whole walk was used in one move');
  // A zone hex only ever ends a walk.
  const zoneHex = legalMoves(gapDuel(3, 3), 'A1').find((h) => h.col === 3 && h.row === 2);
  assert.equal(zoneHex?.dist, 2);
  assert.equal(moveStack(gapDuel(3, 3), 'A1', 3, 2).stacks[0].halted, true);
});

test('motorization gives a double move in one go, and nothing else', () => {
  const wide = (stackCol, terrain = {}) =>
    createGame(
      {
        cols: 14,
        rows: 5,
        terrain,
        capitals: { A: { col: 5, row: 0 }, B: { col: 13, row: 4 } },
        stacks: [
          { owner: 'A', col: stackCol, row: 2, men: 3 },
          { owner: 'B', col: 13, row: 2, men: 3 },
        ],
      },
      config,
    ); // borderCol 6: columns 0-6 are A's
  const motorized = (s) => applyToStack(chooseMode(play(s, 'D', 2), 'motor'), 'A1');
  const plain = wide(0);
  assert.equal(Math.max(...legalMoves(plain, 'A1').map((h) => h.dist)), 2, 'a plain stack walks 2');
  let state = motorized(wide(0));
  assert.equal(state.stacks[0].motor, 2);
  assert.equal(Math.max(...legalMoves(state, 'A1').map((h) => h.dist)), 4, 'the double move is listed at once');
  state = moveStack(state, 'A1', 4, 2);
  assert.equal(state.stacks[0].col, 4, 'one click covers both walks');
  assert.deepEqual(legalMoves(state, 'A1'), [], 'two walks are all it gets');
  // It works on foreign soil too, and may cross the border.
  const abroad = motorized(wide(8));
  assert.equal(moveStack(abroad, 'A1', 12, 2).stacks[0].col, 12);
  // Rough ground ends a walk and forfeits what is left of it: a hill at the first step costs a hex of the double move.
  const hills = { '1,2': 'hills', '0,1': 'hills', '0,3': 'hills' };
  const slowed = legalMoves(motorized(wide(0, hills)), 'A1').map((h) => `${h.col},${h.row}`);
  assert.ok(slowed.includes('3,2'), 'three hexes are still possible');
  assert.ok(!slowed.includes('4,2'), 'but not four');
  // Motorizing comes before the walk, and a stack that is motorized or has walked cannot be motorized or split.
  let fresh = duel(3, 3);
  fresh = applyToStack(chooseMode(play(fresh, 'D', 2), 'motor'), 'A1');
  assert.equal(fresh.active.points, 2);
  assert.deepEqual(eligibleStacks(fresh), [], 'A1 is already motorized');
  assert.throws(() => applyToStack(fresh, 'A1'));
  const again = chooseMode(play(fresh, 'D', 2), 'split');
  assert.deepEqual(legalSplits(again, 'A1'), [], 'nor split');
  assert.deepEqual(eligibleStacks(chooseMode(play(moveStack(wide(0), 'A1', 1, 2), 'D', 2), 'motor')), [], 'a stack that walked cannot be motorized');
  assert.equal(toAction(endTurn(endTurn(fresh))).stacks[0].motor, 0, 'it lasts one turn');
});

test('a motorized stack that ends its move in an enemy zone is halted there', () => {
  const state = applyToStack(chooseMode(play(gapDuel(3, 3), 'D', 2), 'motor'), 'A1'); // A1 (1,2), B1 (4,2)
  const halted = moveStack(state, 'A1', 3, 2);
  assert.equal(halted.stacks[0].halted, true);
  assert.deepEqual(legalMoves(halted, 'A1'), []);
});

test('entering a hex with terrain or trench chips ends a walk', () => {
  const hilly = () => {
    const state = duel(3, 3, { '2,2': 'hills' });
    state.borderCol = 3;
    state.stacks[1].col = 5;
    return state;
  };
  const onHills = moveStack(hilly(), 'A1', 2, 2);
  assert.equal(onHills.stacks[0].stalled, true);
  assert.deepEqual(legalMoves(onHills, 'A1'), [], 'a hill ends the walk');
  const dug = gapDuel(3, 3);
  dug.defense['2,2'] = 1;
  assert.deepEqual(legalMoves(moveStack(dug, 'A1', 2, 2), 'A1'), [], 'a trench chip counts too');
  const clear = moveStack(gapDuel(3, 3), 'A1', 2, 2);
  assert.equal(clear.stacks[0].stalled, false);
  assert.ok(legalMoves(clear, 'A1').length > 0, 'clear ground leaves the second hex');
});

test('one play a turn: sets and improvisations are plays too, and the hand is the only limit', () => {
  const start = { ...duel(3, 3), phase: 'cards' };
  const big = playSet(start, 'S', 2, 3, 4, 5, 6, 7, 8);
  assert.equal(big.active.points, 4 * 7 + 6, 'a set of seven: 4 each, +6 for the six cards beyond the first');
  assert.equal(big.played, 1);
});

test('taking back a play refunds the card and the play, but only in the cards phase and before anything was spent', () => {
  const armed = endPhase(play(duel(3, 3), 'S', 5));
  assert.throws(() => endOrder(armed), /take back/);
  const card = give({ ...duel(3, 3), phase: 'cards' }, 'S', 5);
  const made = playCard(card, card.hands.A.at(-1).uid);
  assert.equal(made.played, 1);
  const cancelled = endOrder(made);
  assert.equal(cancelled.played, 0);
  assert.equal(cancelled.active, null);
  assert.ok(cancelled.hands.A.some((c) => c.rank === 5 && c.suit === 'aggressive'));
});

test('terrain and trenches add to defense; a tie is no assault but can be ground', () => {
  assert.equal(bare(duel(3, 3)).active.points, 1, 'the lowest value still has 1 point: enough to grind an even fight');
  const tie = attack(play(duel(3, 3), 'S', 6), 'A1', 'B1');
  assert.equal(tie.pending, null, 'a tie is a grind, not an assault');
  assert.deepEqual(tie.stacks.map((s) => [s.men, s.col]), [[2, 1], [2, 2]]);
  const rough = duel(4, 3, { '2,2': 'rough' });
  assert.equal(strength(rough, rough.stacks[1], true), 4);
  assert.equal(attack(play(rough, 'S', 6), 'A1', 'B1').pending, null, 'a tie against rough ground is a grind too');
  const trenched = structuredClone(duel(4, 3));
  trenched.defense['2,2'] = 2;
  assert.equal(strength(trenched, trenched.stacks[1], true), 5);
});

test('a failed assault is not allowed: the attacker grinds, both sides lose the same men and nobody moves', () => {
  const state = attack(play(duel(3, 5), 'S', 6), 'A1', 'B1');
  assert.equal(state.pending, null);
  assert.equal(state.stacks.find((s) => s.id === 'A1').men, 2);
  const defender = state.stacks.find((s) => s.id === 'B1');
  assert.deepEqual([defender.men, defender.gear, defender.col], [4, 0, 2]);
  assert.equal(state.stacks.find((s) => s.id === 'A1').col, 1);
  assert.deepEqual(state.active.used, ['A1'], 'the stack has struck once');
});

test('an assault costs the attacker men and drives the defender out; the attacker gains gear only when it advances', () => {
  let state = fight(5, 3);
  assert.equal(state.pending.winnerId, 'A1');
  assert.equal(state.stacks[0].men, 3); // paid 2 for the ground, whatever it is
  assert.equal(state.stacks[0].gear, 0, 'no gear until the hex is taken');
  assert.equal(state.stacks[1].men, 3, 'the defender loses nothing but the ground');
  const options = retreatOptions(state);
  assert.ok(options.length > 0);
  for (const o of options) assert.ok(!inEnemyZoc(state, 'B', o.col, o.row), 'a retreat must leave every enemy zone');
  state = resolveRetreat(state, options[0].col, options[0].row);
  assert.equal(state.stacks.find((s) => s.id === 'B1').men, 2); // no gear: the retreat costs a man
  assert.deepEqual([state.stacks[0].col, state.stacks[0].row], [2, 2]);
  assert.equal(state.stacks[0].gear, 1);
  assert.equal(state.pending, null);
  assert.equal(state.casualties.A + state.casualties.B, 3);
});

test('gear is limited by doctrine alone, not by the men carrying it', () => {
  // Attacker left with 1 man after paying 2: it still gains the experience of the hex it takes.
  let won = fight(3, 1);
  assert.equal(won.stacks[0].men, 1);
  const [exit] = retreatOptions(won);
  won = resolveRetreat(won, exit.col, exit.row);
  assert.deepEqual([won.stacks[0].men, won.stacks[0].gear], [1, 1]);

  // Losing men sheds no gear.
  const geared = bare(duel(4, 3));
  geared.stacks[0].gear = 3;
  const after = attack(geared, 'A1', 'B1').stacks.find((s) => s.id === 'A1');
  assert.equal(after.men, 2);
  assert.equal(after.gear, 3);

  // Rally lifts gear to the Logistics cap (level 2: 3) whatever the men.
  const full = duel(2, 2);
  full.stacks[0].gear = 3;
  assert.throws(() => applyToStack(chooseMode(play(full, 'D', 14, 'build'), 'rally'), 'A1'));
  full.stacks[0].gear = 2;
  assert.equal(applyToStack(chooseMode(play(full, 'D', 14, 'build'), 'rally'), 'A1').stacks[0].gear, 3);
});

test('a retreat costs gear before men', () => {
  const geared = bare(duel(5, 3));
  geared.stacks[1].gear = 1;
  const state = attack(geared, 'A1', 'B1');
  const [hex] = retreatOptions(state);
  const retreated = resolveRetreat(state, hex.col, hex.row).stacks.find((s) => s.id === 'B1');
  assert.deepEqual([retreated.men, retreated.gear], [3, 0]);
});

test('a defender with nowhere to retreat is destroyed; a lone man retreats for free; destroyed stacks vanish', () => {
  // Every exit held by a stack: destroyed.
  const crushed = attack(bare(boxIn(duelWithReserve(9, 3))), 'A1', 'B1');
  assert.equal(crushed.pending, null);
  assert.equal(crushed.stacks.find((s) => s.id === 'B1'), undefined);
  assert.deepEqual([crushed.stacks[0].col, crushed.stacks[0].row], [2, 2], 'the attacker takes the hex');
  assert.equal(crushed.stacks[0].gear, 1);
  assert.equal(crushed.casualties.B, 3);
  // A lone man with no gear retreats at no cost.
  const lone = attack(bare(duelWithReserve(5, 1)), 'A1', 'B1');
  const [exit] = retreatOptions(lone);
  assert.equal(lone.stacks.find((s) => s.id === 'B1').men, 1);
  assert.equal(resolveRetreat(lone, exit.col, exit.row).stacks.find((s) => s.id === 'B1').men, 1);
});

test('a grind strips trench chips first, then takes men, down to 1 man', () => {
  const dug = duel(4, 4);
  dug.defense['2,2'] = 2;
  let s = attack(play(dug, 'S', 6), 'A1', 'B1');
  assert.deepEqual([s.stacks[0].men, s.stacks[1].men, s.defense['2,2']], [3, 4, 1]);
  s.active = structuredClone(play(dug, 'S', 6).active);
  s = attack(s, 'A1', 'B1');
  assert.deepEqual([s.stacks[0].men, s.stacks[1].men, s.defense['2,2']], [2, 4, 0]);
  s.active = structuredClone(play(dug, 'S', 6).active);
  s = attack(s, 'A1', 'B1');
  assert.deepEqual([s.stacks[0].men, s.stacks[1].men], [1, 3], 'with no chips left a man goes');
  const lone = duel(4, 1);
  lone.defense['2,2'] = 1;
  assert.equal(legalAttacks(play(lone, 'S', 6), 'A1').length, 1, 'a lone man can still lose its chip');
});

test('a retreat may not enter any enemy zone, the assailant\'s included, nor a hex holding a stack', () => {
  const state = bare(duelWithReserve(9, 3));
  const exits = (s) => retreatOptions(attack(s, 'A1', 'B1')).map((h) => `${h.col},${h.row}`);
  const open = exits(state);
  const a1 = state.stacks.find((s) => s.id === 'A1');
  assert.ok(open.length >= 1, 'a hex away from the assailant stays open');
  for (const h of open) assert.ok(distance(a1, { col: Number(h.split(',')[0]), row: Number(h.split(',')[1]) }) > 1, `${h} is outside the assailant's zone`);
  const blocker = structuredClone(state);
  blocker.stacks.push({ id: 'B8', owner: 'B', col: 3, row: 2, men: 1, gear: 0 });
  assert.ok(!exits(blocker).includes('3,2'), 'a stack on the hex blocks it');
  const guarded = structuredClone(state);
  guarded.stacks.push({ id: 'A8', owner: 'A', col: 4, row: 2, men: 3, gear: 0 });
  assert.ok(!exits(guarded).includes('3,2'), 'another enemy stack zones the hex off');
  assert.ok(exits(guarded).length < open.length);
});

test('other actions are blocked while a battle awaits a decision', () => {
  const state = fight(5, 3);
  assert.throws(() => endTurn(state));
  assert.throws(() => attack(state, 'A1', 'B1'));
});

test('a routed stack moves the marker 5 against its nation, whatever the attacker paid in men', () => {
  // The marker is the men lost on each side plus the rout pushes.
  const owed = (s) => s.casualties.B - s.casualties.A;
  const won = attack(bare(duelWithReserve(5, 3)), 'A1', 'B1');
  assert.equal(won.casualties.A, 2);
  assert.equal(deficit(won, 'B'), owed(won) + config.surrender.routPush);
  const pocketed = attack(bare(boxIn(duelWithReserve(5, 3))), 'A1', 'B1');
  assert.equal(deficit(pocketed, 'B'), owed(pocketed) + config.surrender.routPush, 'a destroyed stack is routed too');
  const ground = attack(bare(duelWithReserve(3, 3)), 'A1', 'B1');
  assert.equal(deficit(ground, 'B'), owed(ground), 'a grind routs nobody');
});

test('a prepared assault costs 3 points in all and the attacker 1 man instead of 2; the rout is still 5', () => {
  const ace = (state) => play(setDoctrine(state, 'A', { aggressive: 0 }), 'S', 14); // an ace is 3 points here
  const ready = ace(duelWithReserve(5, 3));
  assert.deepEqual(legalPrepared(ready, 'A1').map((s) => s.id), ['B1']);
  const won = attack(ready, 'A1', 'B1', true);
  assert.deepEqual([won.casualties.A, deficit(won, 'B'), won.active.points], [1, config.surrender.routPush - 1, 0]);
  assert.ok(won.pending, 'the loser still retreats');
  assert.equal(attack(ready, 'A1', 'B1').casualties.A, 2, 'a plain assault still costs 2 men');
  // Not enough points, or no win: a prepared assault is not on offer.
  assert.deepEqual(legalPrepared(bare(duelWithReserve(5, 3)), 'A1'), []);
  assert.throws(() => attack(bare(duelWithReserve(5, 3)), 'A1', 'B1', true), /Illegal prepared attack/);
  const tie = ace(duelWithReserve(4, 4));
  assert.deepEqual(legalPrepared(tie, 'A1'), [], 'a grind cannot be prepared');
});

test('strikes belong to the strike phase and walking to the move phase; nothing tracks what a stack did', () => {
  const strike = bare(duelWithReserve(5, 3));
  assert.deepEqual(legalMoves(strike, 'A1'), [], 'no walking in the strike phase');
  assert.deepEqual(legalAttacks(at(strike, 'move'), 'A1'), [], 'no attacking in the move phase');
  assert.throws(() => attack(at(strike, 'move'), 'A1', 'B1'), /Illegal/);
  // A stack that struck and won still walks later in the same turn, and a stack that walked may strike next turn.
  const fought = attack(strike, 'A1', 'B1');
  const [hex] = retreatOptions(fought);
  const done = resolveRetreat(fought, hex.col, hex.row);
  assert.equal(done.stacks.find((s) => s.id === 'A1').moved, 0);
  assert.ok(legalMoves(at(endPhase(done), 'move'), 'A1').length > 0);
});

test('a failed attack grinds 1 for 1 and nobody moves; an assault costs only the attacker men', () => {
  assert.equal(bare(duel(4, 3)).active.points, 1, 'a 1-point order');
  const ground = attack(play(duel(4, 4), 'S', 6), 'A1', 'B1'); // a tie
  assert.deepEqual(ground.stacks.map((s) => s.men), [3, 3]);
  assert.deepEqual(legalAttacks(play(duel(2, 1), 'S', 6), 'A1'), [], 'a lone man cannot be ground, and 2 men cannot pay for an assault');
  assert.deepEqual(legalAttacks(play(duel(2, 2), 'S', 6), 'A1').map((s) => s.id), ['B1'], 'but 2 men can be ground');
  assert.deepEqual(legalAttacks(play(duel(3, 2), 'S', 6), 'A1').map((s) => s.id), ['B1'], 'and a win is an assault');
  const strong = attack(play(duelWithReserve(5, 4), 'S', 6), 'A1', 'B1');
  assert.equal(strong.pending.winnerId, 'A1');
  assert.deepEqual([strong.stacks[0].men, strong.stacks.find((s) => s.id === 'B1').men], [3, 4], 'only the attacker pays');
});

test('every attack costs 1 point; one stack attacks only once', () => {
  const state = createGame(
    {
      cols: 7,
      rows: 5,
      terrain: {},
      capitals: { A: { col: 0, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 6 },
        { owner: 'A', col: 2, row: 3, men: 6 },
        { owner: 'B', col: 2, row: 2, men: 3 },
        { owner: 'B', col: 3, row: 3, men: 3 },
      ],
    },
    config,
  );
  let s = attack(play(setDoctrine(state, 'A', { aggressive: 1 }), 'S', 14), 'A1', 'B1'); // 4 points
  assert.equal(s.pending.winnerId, 'A1');
  assert.equal(s.active.points, 3);
  const [out] = retreatOptions(s);
  s = resolveRetreat(s, out.col, out.row);
  assert.deepEqual(legalAttacks(s, 'A1'), [], 'A1 has already acted');
  assert.ok(eligibleStacks(s).every((st) => st.id !== 'A1'));
  s = attack(s, 'A2', 'B2');
  assert.equal(s.active.points, 2);
  const [out2] = retreatOptions(s);
  s = resolveRetreat(s, out2.col, out2.row);
  assert.deepEqual(eligibleStacks(s), [], 'every stack has attacked');

  // A 1-point order pays for one attack only.
  const weak = play(setDoctrine(state, 'A', { aggressive: 0 }), 'S', 2);
  assert.equal(weak.active.points, 1);
  const spent = attack(weak, 'A1', 'B1');
  assert.equal(spent.active.points, 0);
  assert.deepEqual(legalAttacks(spent, 'A2'), [], 'no points left for another attack');
});
test('Defence spends points on trench chips up to the doctrine limit per hex, or on bracing', () => {
  let state = setDoctrine(endTurn(duel(3, 3)), 'B', { defensive: 2 }); // Player B: a 2 is worth 3 points, limit 3
  state = applyToStack(chooseMode(play(state, 'C', 2), 'trench'), 'B1');
  assert.equal(state.defense['2,2'], 1);
  assert.equal(state.active.points, 2);
  const full = applyToStack(applyToStack(state, 'B1'), 'B1');
  assert.equal(full.defense['2,2'], 3, 'all points can be piled on one hex');
  assert.deepEqual([full.active.points, full.active.kind], [0, 'defend'], 'the bank is empty');
  assert.deepEqual(eligibleStacks(chooseMode(play(full, 'C', 13), 'trench')), [], 'the hex is at the limit');
  const lowLevel = chooseMode(play(setDoctrine(duel(3, 3), 'A', { defensive: 0 }), 'C', 2), 'trench'); // limit 1
  lowLevel.defense['1,2'] = 1;
  assert.deepEqual(eligibleStacks(lowLevel), []);
});

test('improvising: two same-suit cards make one rank-2 order of any suit', () => {
  const given = give(give(cardsTurn(duel(3, 3)), 'C', 13), 'C', 9);
  const [k, nine] = given.hands.A.slice(-2);
  const spy = improvise(given, k.uid, nine.uid, 'aggressive');
  assert.equal(spy.played, 1, 'one play');
  assert.equal(spy.active.kind, 'attack');
  assert.equal(spy.active.points, 4, 'a rank 2 is worth 1, lifted to 4 by the level-3 offensive doctrine');
  assert.equal(spy.hands.A.some((c) => c.uid === k.uid || c.uid === nine.uid), false);
  assert.equal(spy.active.suit, 'aggressive');
  const done = endOrder(spy);
  assert.equal(done.played, 0, 'cancelling refunds the play');
  assert.ok(done.hands.A.some((c) => c.uid === k.uid) && done.hands.A.some((c) => c.uid === nine.uid), 'and returns both cards');
  assert.equal(improvise(given, k.uid, nine.uid, 'defensive').played, 1, 'any suit can be chosen');
});

test('improvising follows the usual rules', () => {
  const mixed = give(give(cardsTurn(duel(3, 3)), 'C', 5), 'S', 6);
  const [x, y] = mixed.hands.A.slice(-2);
  assert.match(improviseIssue(mixed, x, y, 'aggressive'), /same suit/);
  assert.throws(() => improvise(mixed, x.uid, y.uid, 'aggressive'));
  const pair = give(give(cardsTurn(duel(4, 3)), 'C', 5), 'C', 6);
  const [p, q] = pair.hands.A.slice(-2);
  assert.match(improviseIssue(pair, p, p, 'aggressive'), /different/);
  assert.match(improviseIssue(endPhase(pair), p, q, 'aggressive'), /cards phase/);
  const withCard = give(pair, 'S', 4);
  const spent = playCard(withCard, withCard.hands.A.at(-1).uid);
  assert.match(improviseIssue(spent, p, q, 'aggressive'), /Only one play/);
  // The doctrine shift of the chosen suit applies: Player A's level-3 offensive lifts a rank 2 by three points.
  const strong = improvise(pair, p.uid, q.uid, 'aggressive');
  const weak = improvise(setDoctrine(pair, 'A', { aggressive: 0 }), p.uid, q.uid, 'aggressive');
  assert.equal(strong.active.points, 4);
  assert.equal(weak.active.points, 1);
});

test('the front line gives each hex to the nearer side, and none to equidistant hexes', () => {
  const state = gapDuel(3, 3); // A1 at (1,2), B1 at (4,2)
  const owners = frontOwners(state);
  assert.equal(owners['1,2'], 'A');
  assert.equal(owners['4,2'], 'B');
  assert.equal(owners['0,2'], 'A');
  assert.equal(owners['6,2'], 'B');
  for (const [hex, owner] of Object.entries(owners)) {
    const [col, row] = hex.split(',').map(Number);
    const [a, b] = [state.stacks[0], state.stacks[1]].map((s) => distance(s, { col, row }));
    assert.equal(owner, a < b ? 'A' : b < a ? 'B' : null);
  }
  assert.ok(Object.values(owners).includes(null), 'there is a no-man\'s-land');
  const alone = structuredClone(state);
  alone.stacks = alone.stacks.filter((s) => s.owner === 'A');
  assert.deepEqual(frontOwners(alone), {}, 'no front without an enemy');
});

test('Logistics: split and motorize cost 1 point each, rally 2; merging is free; level sets the pool', () => {
  const base = setDoctrine(createGame(
    {
      cols: 7,
      rows: 5,
      terrain: {},
      capitals: { A: { col: 0, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 5 },
        { owner: 'A', col: 2, row: 2, men: 2 },
        { owner: 'B', col: 6, row: 2, men: 3 },
      ],
    },
    config,
  ), 'A', { reorganizational: 0 });
  assert.equal(play(base, 'D', 11).active.points, 2); // no doctrine: a jack is 2 points
  assert.equal(play(base, 'D', 2).active.points, 1);
  assert.equal(play(setDoctrine(base, 'A', { reorganizational: 2 }), 'D', 11).active.points, 4, 'level 2 adds 2');

  const merged = mergeStacks(base, 'A2', 'A1');
  assert.deepEqual(legalMerges(base, 'A1').map((s) => s.id), ['A2'], 'walking onto a friend merges, with no card needed');
  assert.equal(merged.stacks.find((s) => s.id === 'A1').men, 7);
  assert.equal(merged.stacks.filter((s) => s.owner === 'A').length, 1);
  assert.equal(merged.stacks.find((s) => s.id === 'A1').moved, 1, 'the merged stack has walked the distance');
  assert.deepEqual(legalMerges(at(base, 'strike'), 'A2'), [], 'only in the move phase');

  const armed = chooseMode(play(base, 'D', 11), 'split');
  const [hex] = legalSplits(armed, 'A1');
  const split = splitStack(armed, 'A1', hex.col, hex.row);
  assert.equal(split.stacks.find((s) => s.id === 'A1').men, 3);
  assert.equal(stackAt(split, hex.col, hex.row).men, 2);
  assert.equal(stackAt(split, hex.col, hex.row).id, 'A3');
  assert.equal(stackAt(split, hex.col, hex.row).gear, 0);
  assert.deepEqual(legalMoves(split, 'A3'), [], 'the new stack used its walk arriving');

  // Experience is split evenly too: the new stack gets the lower half.
  const geared = structuredClone(base);
  geared.stacks[0].gear = 3;
  const sent = splitStack(chooseMode(play(geared, 'D', 11), 'split'), 'A1', hex.col, hex.row);
  assert.equal(stackAt(sent, hex.col, hex.row).gear, 1);
  assert.equal(sent.stacks.find((s) => s.id === 'A1').gear, 2);

  const rallied = applyToStack(chooseMode(play(base, 'D', 11, 'build'), 'rally'), 'A1');
  assert.equal(rallied.stacks[0].gear, 1);
  assert.equal(rallied.active.points, 0, 'rally costs the whole 2-point pool');
  assert.throws(() => chooseMode(play(base, 'D', 2), 'rally'));
});

test('Home Front: relief is spent in the build phase, and scales with doctrine', () => {
  const state = setDoctrine(endTurn(duel(3, 3)), 'B', { willingness: 0 }); // Player B: no doctrine: an Ace is 3 points
  state.marker = -3; // B is 3 behind
  const build = (s) => at(deal(s, 'H', 14), 'build');
  const front = applyPool(build(state), 'relief');
  assert.equal(deficit(front, 'B'), 2);
  assert.equal(front.active.points, 0, 'relief costs all 3 points');
  assert.throws(() => applyPool(endPhase(deal(state, 'H', 14)), 'relief'), /Cannot use/, 'not in the strike phase');
  assert.throws(() => applyPool(deal(state, 'H', 14), 'relief'), /Cannot use/, 'nor in the cards phase');
  assert.throws(() => endOrder(front), /take back/, 'a spent play cannot be taken back');
  const level = structuredClone(state);
  level.marker = 0;
  assert.equal(deficit(applyPool(build(level), 'relief'), 'B'), 0, 'relief never pushes the marker past the centre');
  const ahead = structuredClone(state);
  ahead.marker = 5; // A is behind, B ahead
  assert.equal(applyPool(build(ahead), 'relief').marker, 5, 'a nation that is ahead gains nothing from relief');
  assert.equal(deal(setDoctrine(state, 'B', { willingness: 2 }), 'H', 14).active.points, 5, 'an Ace with level 2 is 5 points');
});

test('the Home Front recruit order raises a new stack on an empty home town, or adds a man to a stack on one', () => {
  const state = setDoctrine(muster(), 'A', { willingness: 1 }); // an Ace is 4 points
  const armed = chooseMode(endPhase(endPhase(endPhase(deal(state, 'H', 14)))), 'recruit');
  assert.equal(armed.phase, 'build');
  assert.deepEqual(eligibleStacks(armed), [], 'no stack is targeted');
  assert.deepEqual(orderRecruitSites(armed).map((h) => h.name), ['Alpha', 'Beta', 'Gamma'], 'empty home towns, and the town the stack holds');
  assert.throws(() => orderRecruit(armed, 6, 2), /Cannot recruit/, 'enemy town');
  const raised = orderRecruit(armed, 1, 1);
  const fresh = stackAt(raised, 1, 1);
  assert.deepEqual([fresh.owner, fresh.men, fresh.gear], ['A', 1, 0]);
  assert.equal(raised.stacks.find((s) => s.id === 'A1').men, 3, 'a new stack leaves the old one alone');
  assert.equal(raised.active.points, 2, 'it costs 2 points');
  assert.equal(raised.recruits.A, 1, 'the free recruit is separate');
  assert.deepEqual(orderRecruitSites(at(chooseMode(deal(state, 'H', 14), 'recruit'), 'move')), [], 'only in the build phase');
  assert.deepEqual(orderRecruitSites(chooseMode(deal(state, 'H', 14), 'recruit')), []);

  const joined = orderRecruit(armed, 2, 3);
  assert.equal(joined.stacks.find((s) => s.id === 'A1').men, 4, 'the recruit joins the stack on the town');
  assert.equal(joined.stacks.length, armed.stacks.length, 'no new stack');
  assert.ok(!orderRecruitSites(joined).some((h) => h.col === 2 && h.row === 3), 'one recruit per stack');
  assert.ok(orderRecruitSites(joined).some((h) => h.name === 'Alpha'), 'empty towns are still open');

  const full = structuredClone(armed);
  full.stacks.find((s) => s.id === 'A1').men = stackCap(full, 'A');
  assert.ok(!orderRecruitSites(full).some((h) => h.name === 'Gamma'), 'a full stack takes no recruit');
  const ruined = structuredClone(armed);
  ruined.ruined['2,3'] = true;
  assert.ok(!orderRecruitSites(ruined).some((h) => h.name === 'Gamma'), 'a ruined town takes none');
  const field = structuredClone(armed);
  field.stacks.find((s) => s.id === 'A1').col = 3;
  assert.ok(!orderRecruitSites(field).some((h) => h.col === 3 && h.row === 3), 'a stack off the towns takes none');

  const next = endTurn(endTurn(joined));
  const again = chooseMode(at(deal(next, 'H', 14), 'build'), 'recruit');
  assert.ok(orderRecruitSites(again).some((h) => h.col === 2 && h.row === 3), 'the stack can be reinforced again next turn');
});

test('limits hold all game: men per stack, gear per stack, trench chips per hex', () => {
  // A: aggressive 3 -> 7 men; logistics 2 -> 3 gear; defensive 1 -> 2 trench chips.
  const base = (a1, a2) => {
    const s = duel(a1, 3);
    s.stacks.push({ ...s.stacks[0], id: 'A9', col: 0, row: 2, men: a2, gear: 0 });
    return s;
  };
  const merge = (s) => s;
  assert.deepEqual(legalMerges(merge(base(4, 3)), 'A9').map((s) => s.id), ['A1'], '4 + 3 = 7 fits');
  assert.deepEqual(legalMerges(merge(base(4, 4)), 'A9'), [], '8 men is over the cap');
  const geared = base(4, 3);
  geared.stacks[0].gear = 2;
  geared.stacks[2].gear = 2;
  // Gear cap 3: A1 takes 1 of A9's 2 gear; A9 stays behind with 1 man and the other gear. 4 + 2 men move.
  const partial = mergeStacks(merge(geared), 'A9', 'A1');
  const [a1, a9] = ['A1', 'A9'].map((id) => partial.stacks.find((s) => s.id === id));
  assert.deepEqual([a1.men, a1.gear, a9.men, a9.gear], [6, 3, 1, 1], 'the gear over the cap stays with one man');
  assert.equal(a9.moved, 1, 'the old stack has walked');
  assert.equal(partial.casualties.A, 0);
  // Several spare gear still stay with the single man: gear is limited by doctrine, not by men.
  const heavy = base(3, 5);
  heavy.stacks[0].gear = 3;
  heavy.stacks[2].gear = 3;
  const split = mergeStacks(merge(heavy), 'A9', 'A1');
  const [h1, h9] = ['A1', 'A9'].map((id) => split.stacks.find((s) => s.id === id));
  assert.deepEqual([h1.men, h1.gear, h9.men, h9.gear], [7, 3, 1, 3], 'one man stays with all the gear');
  // A stack of one man cannot send men and keep its gear.
  const lone = base(4, 1);
  lone.stacks[0].gear = 3;
  lone.stacks[2].gear = 1;
  assert.deepEqual(legalMerges(merge(lone), 'A9'), []);

  const rally = (gear, level) => {
    const s = setDoctrine(duel(7, 3), 'A', { reorganizational: level });
    s.stacks[0].gear = gear;
    return eligibleStacks(chooseMode(play(s, 'D', 14, 'build'), 'rally')).length;
  };
  assert.equal(rally(0, 0), 1);
  assert.equal(rally(1, 0), 0, 'level 0 holds 1 gear');
  assert.equal(rally(3, 2), 0, 'level 2 holds 3 gear');
  assert.equal(rally(3, 3), 1, 'level 3 holds 4 gear');

  const trench = (chips, level) => {
    const s = setDoctrine(duel(3, 3), 'A', { defensive: level });
    s.defense['1,2'] = chips;
    return eligibleStacks(chooseMode(play(s, 'C', 14), 'trench')).length;
  };
  assert.equal(trench(1, 0), 0, 'level 0 holds 1 chip');
  assert.equal(trench(3, 3), 1, 'level 3 holds 4 chips');
  assert.equal(trench(4, 3), 0);
});

test('ending a turn draws drawPerTurn cards up to the hand cap, and switches player', () => {
  let state = createGame(map, config, 7);
  assert.equal(state.hands.A.length, config.startHand);
  state = endTurn(state);
  assert.equal(state.current, 'B');
  assert.equal(state.hands.A.length, config.startHand + config.drawPerTurn);
  assert.equal(state.played, 0);
  state = endTurn(state);
  assert.equal(state.current, 'A');
  assert.equal(state.turn, 2);
  for (let i = 0; i < 6; i++) state = endTurn(state);
  assert.equal(state.hands.A.length, config.handSize, 'the hand is capped');
});

test('discarding is unlimited and does nothing: no card comes back in its place', () => {
  let state = createGame(map, config, 7);
  const first = state.hands.A[0];
  state = discardCard(state, first.uid);
  assert.equal(state.hands.A.length, config.startHand - 1);
  assert.ok(!state.hands.A.some((c) => c.uid === first.uid));
  assert.equal(state.discards.A.at(-1).uid, first.uid);
  assert.equal(state.played, 0, 'a discard is not an order');
  state = discardCard(state, state.hands.A[0].uid);
  assert.equal(state.hands.A.length, config.startHand - 2, 'as many as you like');
  state = endTurn(state);
  assert.equal(state.hands.A.length, config.startHand - 2 + config.drawPerTurn);
});

test('each player\'s discard pile is reshuffled into their own deck when it runs out', () => {
  let state = createGame(map, config, 3);
  for (let i = 0; i < 200; i++) { // plenty of draws from 52 cards, so discards must be reshuffled
    state.discards[state.current].push(...state.hands[state.current].splice(0));
    state = endTurn(state);
  }
  for (const p of ['A', 'B']) {
    assert.ok(state.hands[p].length >= 1);
    const all = [...state.decks[p], ...state.discards[p], ...state.hands[p]];
    assert.equal(new Set(all.map((c) => c.uid)).size, 52);
    assert.ok(all.every((c) => c.uid.startsWith(`${p}:`)), 'decks never mix');
  }
});
test('men lost push the marker against their nation', () => {
  const state = duelWithReserve(3, 3);
  state.defense['2,2'] = 1; // the trench chip takes the hit, so only the attacker bleeds
  const hit = attack(bare(state), 'A1', 'B1');
  assert.equal(hit.casualties.A, 1);
  assert.ok(deficit(hit, 'A') >= config.surrender.manPush);
});

test('a broken nation only surrenders when its own turn ends, not the enemy\'s', () => {
  let state = createGame(map, config, 5);
  state.marker = -500; // B is far behind
  state = endTurn(state);
  assert.equal(state.over, null);
  assert.equal(state.current, 'B');
  state = endTurn(state);
  assert.equal(state.over.loser, 'B');
});

test('bloodletting: an assault always costs the attacker 2 men whatever the ground; the defender loses nothing but the ground', () => {
  assert.equal(fight(6, 3, { '2,2': 'fortified' }).stacks[0].men, 4);
  assert.equal(fight(6, 1).stacks[0].men, 4, 'open ground costs 2 as well');
  const dug = bare(duel(9, 3, { '2,2': 'rough' }));
  dug.defense['2,2'] = 2;
  assert.equal(attack(dug, 'A1', 'B1').stacks[0].men, 7, 'rough ground and trenches cost no more');
  assert.equal(attack(play(duel(9, 5), 'S', 6), 'A1', 'B1').stacks.find((s) => s.id === 'B1').men, 5);
});

test('an attacker needs more men than the attack costs, so it cannot destroy itself', () => {
  const thin = duel(2, 1);
  thin.stacks[0].gear = 2;
  assert.deepEqual(legalAttacks(bare(thin), 'A1'), [], '4 against 1 would win, but it costs 2 men of 2');
  const ok = duel(3, 1);
  const won = attack(bare(ok), 'A1', 'B1');
  assert.equal(won.stacks[0].men, 1, 'it survives with its last man');
});

test('standing on the enemy capital does not win the war; only exhaustion ends the game', () => {
  let state = duel(3, 3);
  const capital = state.capitals.B;
  const a1 = state.stacks.find((s) => s.id === 'A1');
  [a1.col, a1.row] = [capital.col, capital.row];
  for (let i = 0; i < 4; i++) state = endTurn(state);
  assert.equal(state.over, null);
});

test('a nation with no stacks left is not beaten until its exhaustion breaks it', () => {
  let state = duel(3, 3);
  state.stacks = state.stacks.filter((s) => s.owner !== 'A');
  state = endTurn(state);
  assert.equal(state.over, null);
  state.marker = -500;
  state = endTurn(state);
  assert.equal(state.over.loser, 'B');
  assert.match(state.over.reason, /will to fight/);
});

test('a shell costs 2 points and lands one hit: a trench chip first, then a man, never below 1 man', () => {
  // A second shooter next to B1, since each stack shells only once per turn.
  const pairOf = (a, b, trenches = 0, rank = 14) => {
    const state = duelWithReserve(a, b);
    const spot = neighbors(2, 2).find((h) => inBounds(state, h.col, h.row) && !stackAt(state, h.col, h.row));
    state.stacks.push({ ...structuredClone(state.stacks[0]), id: 'A2', col: spot.col, row: spot.row });
    if (trenches) state.defense['2,2'] = trenches;
    return play(setDoctrine(state, 'A', { aggressive: 1 }), 'S', rank); // with level 1 an Ace is 4 points for A
  };
  const men = (state, id) => state.stacks.find((s) => s.id === id).men;
  // Chips go first, 2 points each, without hurting either stack, and the last chip goes too.
  let state = pairOf(5, 4, 2);
  assert.deepEqual(shellTargets(state, 'A1').map((s) => s.id), ['B1']);
  state = shell(state, 'A1', 'B1');
  assert.deepEqual([men(state, 'A1'), men(state, 'B1')], [5, 4]);
  assert.deepEqual([state.active.points, state.defense['2,2']], [2, 1]);
  assert.deepEqual(shellTargets(state, 'A1'), [], 'a stack shells once');
  assert.throws(() => shell(state, 'A1', 'B1'));
  assert.throws(() => attack(state, 'A1', 'B1'), /Illegal attack/, 'a shooter cannot also assault');
  assert.equal(shellCost(state, state.stacks.find((s) => s.id === 'B1')), 2);
  state = shell(state, 'A2', 'B1');
  assert.deepEqual([men(state, 'B1'), state.defense['2,2'] ?? 0, state.casualties.B], [4, 0, 0]);
  assert.equal(state.active.points, 0, 'the points are spent');

  // A bare hex goes straight to men, for the same 2 points, down to a lone man that only an assault can remove.
  let bareHex = shell(pairOf(5, 3), 'A1', 'B1');
  assert.deepEqual([men(bareHex, 'B1'), bareHex.casualties.B, bareHex.active.points], [2, 1, 2]);
  bareHex = shell(bareHex, 'A2', 'B1');
  assert.equal(men(bareHex, 'B1'), 1);
  const lone = shell(pairOf(5, 2), 'A1', 'B1');
  assert.equal(men(lone, 'B1'), 1);
  assert.deepEqual(shellTargets(lone, 'A2'), [], 'a lone man is beyond artillery');
  // Shooters must be adjacent.
  const gap = pairOf(5, 4);
  gap.stacks.find((s) => s.id === 'B1').col = 4;
  assert.deepEqual(shellTargets(gap, 'A1'), []);
  // A shell from one stack softens the target for an assault by another.
  const softened = attack(shell(pairOf(5, 3, 2), 'A1', 'B1'), 'A2', 'B1');
  assert.deepEqual(shellTargets(softened, 'A2'), [], 'A2 has struck');
  assert.ok(softened.pending || !softened.stacks.some((s) => s.id === 'B1'), 'the assault won: B1 retreats or, pocketed, is destroyed');
});

test('a Defence order can shell in the strike phase like an Offensive one, and keeps its other points for trenches', () => {
  const base = duelWithReserve(4, 5);
  base.current = 'B';
  const state = endPhase(deal(base, 'C', 14)); // level 3: an Ace is 6 points
  assert.equal(state.phase, 'strike');
  assert.equal(state.active.mode, 'shell');
  assert.deepEqual(eligibleStacks(state).map((s) => s.id), ['B1']);
  assert.deepEqual(shellTargets(state, 'B1').map((s) => s.id), ['A1']);
  assert.deepEqual(shellTargets(at(state, 'move'), 'B1'), [], 'shells are for the strike phase');

  const shelled = shell(state, 'B1', 'A1');
  assert.deepEqual([shelled.stacks[0].men, shelled.casualties.A, shelled.active.points], [3, 1, 4]);
  assert.deepEqual(shellTargets(shelled, 'B1'), [], 'a stack shells once');
  assert.deepEqual(shellTargets({ ...state, stacks: state.stacks.map((s) => (s.id === 'A1' ? { ...s, men: 1 } : s)) }, 'B1'), [], 'a lone man cannot be hit');
});

test('Defence points left after shelling still pay for trenches in the build phase', () => {
  const base = duelWithReserve(4, 5);
  base.current = 'B';
  let state = shell(play(base, 'C', 14, 'strike'), 'B1', 'A1');
  state = endPhase(endPhase(state));
  assert.equal(state.phase, 'build');
  assert.deepEqual([state.active.mode, state.active.points], ['trench', 4]);
  assert.ok(eligibleStacks(state).some((s) => s.id === 'B1'));
  assert.equal(applyToStack(state, 'B1').defense['2,2'], 1);
});

test('splitting comes before the walk: a stack that walked cannot split, and the new stack has used its walk', () => {
  const base = createGame(
    {
      cols: 7,
      rows: 5,
      terrain: {},
      capitals: { A: { col: 0, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 5 },
        { owner: 'A', col: 2, row: 2, men: 2 },
        { owner: 'B', col: 6, row: 2, men: 3 },
      ],
    },
    config,
  );
  const armed = chooseMode(play(base, 'D', 8), 'split');
  const [hex] = legalSplits(armed, 'A1');
  assert.equal(splitStack(armed, 'A1', hex.col, hex.row).stacks.find((s) => s.id === 'A1').moved, 0, 'the old stack may still walk');
  // After a walk it is not allowed.
  const [step] = legalMoves(base, 'A1');
  const walked = moveStack(base, 'A1', step.col, step.row);
  assert.deepEqual(legalSplits(chooseMode(play(walked, 'D', 8), 'split'), 'A1'), []);
});

test('an empty hex keeps at most one trench chip, however the stack left it', () => {
  // Walked away.
  const walker = gapDuel(5, 4);
  walker.defense['1,2'] = 3;
  const [hex] = legalMoves(walker, 'A1');
  assert.equal(moveStack(walker, 'A1', hex.col, hex.row).defense['1,2'], 1);
  assert.equal(walker.defense['1,2'], 3, 'a stack that stays keeps its trenches');
  // Retreated: the winner moves into a hex with a single chip.
  const dug = bare(duelWithReserve(9, 3));
  dug.defense['2,2'] = 3;
  let state = attack(dug, 'A1', 'B1');
  const [out] = retreatOptions(state);
  state = resolveRetreat(state, out.col, out.row);
  assert.equal(state.defense['2,2'], 1);
  // Destroyed: pocketed with no way out.
  const wiped = bare(boxIn(duelWithReserve(9, 1)));
  wiped.defense['2,2'] = 3;
  assert.equal(attack(wiped, 'A1', 'B1').defense['2,2'], 1);
});

test('an attacker that wins an empty hex advances into it at full strength', () => {
  let state = attack(bare(duelWithReserve(6, 1)), 'A1', 'B1'); // B1 retreats, A1 advances
  const [out] = retreatOptions(state);
  state = resolveRetreat(state, out.col, out.row);
  const attacker = state.stacks.find((s) => s.id === 'A1');
  assert.equal(attacker.col, 2);
  assert.equal(strength(state, attacker, false), attacker.men + attacker.gear);
});

test('turns cost nothing by themselves: only men lost, routs and ruined towns move the tug of war', () => {
  let state = duel(3, 3);
  state = endTurn(endTurn(endTurn(state)));
  assert.equal(state.marker, 0);
  assert.equal(deficit(state, 'A'), 0);
  assert.equal(wallOf(state, 'A'), config.surrender.margin);
});

test('the marker is positive when A is behind: a nation breaks when it trails by its wall at the end of its own turn', () => {
  const margin = config.surrender.margin;
  let state = duel(3, 3);
  state.marker = margin - 1;
  assert.equal(deficit(state, 'A'), margin - 1);
  assert.equal(deficit(state, 'B'), -(margin - 1));
  state = endTurn(state);
  assert.equal(state.over, null, 'one short of the wall');
  state.marker += 1; // A is now exactly a wall behind, but it is B's turn
  state = endTurn(state);
  assert.equal(state.over, null, 'B ends its turn well ahead');
  state = endTurn(state);
  assert.equal(state.over.loser, 'A');
  assert.equal(state.over.winner, 'B');
  assert.match(state.over.reason, /will to fight/);
  assert.deepEqual(state.over.walls, { A: margin, B: margin });
  assert.equal(state.over.marker, margin);
  assert.throws(() => endTurn(state));
  assert.throws(() => discardCard(state, state.hands.A[0].uid));
  assert.ok(state.hands.A.every((c) => cardIssue(state, c) === 'The game is over'));
});
test('the map starts with trench chips on the front and deeper ones on the capitals', () => {
  const state = createGame(map, config);
  for (const s of state.stacks) assert.equal(state.defense[`${s.col},${s.row}`], 1);
  for (const cap of Object.values(state.capitals)) assert.equal(state.defense[`${cap.col},${cap.row}`], 2);
});

test('the map is the Western Front: sea along the Channel coast, Paris and Cologne as capitals', () => {
  const state = createGame(map, config);
  assert.equal(state.terrain['0,0'], 'sea');
  assert.ok(!inBounds(state, 0, 0), 'sea hexes cannot be entered');
  assert.equal(territoryOf(state, 0, 25), 'B');
  assert.equal(territoryOf(state, state.cols - 1, 25), 'A');
  assert.ok(state.capitals.A.col > state.capitals.B.col && state.capitals.A.row < state.capitals.B.row);
});

test('the five countries: France and Germany belong to the players, the rest is neutral', () => {
  const state = createGame(map, config);
  const codes = new Set(state.countries.join('').replace(/~/g, ''));
  assert.deepEqual([...codes].sort(), ['E', 'F', 'G', 'L', 'N']);
  assert.deepEqual(state.owners, { F: 'B', G: 'A' });
  for (let row = 0; row < state.rows; row++) {
    for (let col = 0; col < state.cols; col++) {
      const country = countryAt(state, col, row);
      assert.equal(country === '~', terrainAt(state, col, row) === 'sea', `sea and country agree at ${col},${row}`);
      assert.equal(territoryOf(state, col, row), state.owners[country] ?? null);
    }
  }
  for (const [name, code] of [['Brussels', 'E'], ['Cologne', 'G'], ['Luxembourg', 'L'], ['Metz', 'G'], ['Paris', 'F']]) {
    const place = state.scenery.places.find((p) => p.name === name);
    assert.equal(countryAt(state, place.col, place.row), code, name);
  }
});

test('country borders follow hex edges and rivers run through hex middles', () => {
  const state = createGame(map, config);
  for (const river of state.scenery.rivers) {
    for (let i = 1; i < river.hexes.length; i++) {
      const [a, b] = [river.hexes[i - 1], river.hexes[i]];
      assert.equal(distance({ col: a[0], row: a[1] }, { col: b[0], row: b[1] }), 1, `${river.name} is unbroken`);
    }
    for (const [col, row] of river.hexes) {
      const features = featuresAt(state, col, row);
      assert.ok(features.includes('river') || features.includes('bigriver'), `${river.name} marks ${col},${row}`);
    }
  }
});

test('terrain modifiers stack: hills + big river + city fight as 4 chips of defence', () => {
  const state = duel(3, 3, { '2,2': 'hills+bigriver+city' });
  assert.deepEqual(featuresAt(state, 2, 2), ['hills', 'bigriver', 'city']);
  assert.equal(terrainBonus(state, 2, 2), 4);
  assert.equal(fortification(state, 2, 2), 4);
  assert.equal(strength(state, state.stacks[1], true), 3 + 4, 'a defender there counts all of it');
  assert.equal(terrainBonus(state, 0, 0), 0, 'open ground adds nothing');
  const bigMap = createGame(map, config);
  const cologne = bigMap.scenery.places.find((p) => p.name === 'Cologne');
  assert.deepEqual(featuresAt(bigMap, cologne.col, cologne.row), ['bigriver', 'bigcity']);
  assert.ok(Object.values(bigMap.terrain).some((t) => t.split('+').length >= 3), 'the map has triple stacks');
});

// A small map with one named place at (2,2), on Player B's side of the border (columns 0-1 are A's).
function townGame(size, terrain = {}) {
  return createGame(
    {
      cols: 7,
      rows: 5,
      borderCol: 1,
      terrain,
      places: [{ name: 'Testville', col: 2, row: 2, size }],
      capitals: { A: { col: 0, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 3 },
        { owner: 'B', col: 6, row: 0, men: 3 },
      ],
    },
    config,
  );
}

test('a town starts with its home nation; the enemy takes it by standing on it, and that ruins it for good', () => {
  const start = townGame('city', { '2,2': 'city' });
  assert.deepEqual(start.towns.map((t) => [t.home, t.holder]), [['B', 'B']]);
  assert.equal(isRuined(start, 2, 2), false);
  assert.equal(terrainBonus(start, 2, 2), 1);
  assert.equal(wallOf(start, 'B'), config.surrender.margin);

  const taken = moveStack(start, 'A1', 2, 2);
  assert.equal(taken.towns[0].holder, 'A');
  assert.ok(taken.log.some((l) => l.includes('captures Testville')));
  assert.equal(isRuined(taken, 2, 2), true);
  assert.equal(terrainBonus(taken, 2, 2), 0, 'the town chip is gone...');
  assert.equal(taken.defense['2,2'], 1, '...and a trench chip took its place');
  assert.equal(fortification(taken, 2, 2), fortification(start, 2, 2), 'the defence is unchanged');
  assert.equal(wallOf(taken, 'B'), config.surrender.margin - config.surrender.cityRuin);
  assert.equal(wallOf(taken, 'A'), config.surrender.margin);
  assert.ok(taken.log.some((l) => l.includes('Testville is ruined')));

  const gone = moveStack(toAction(endTurn(endTurn(taken))), 'A1', 1, 2);
  assert.equal(gone.towns[0].holder, 'B', 'a town reverts to its home nation as soon as the occupying stack leaves');
  assert.equal(isRuined(gone, 2, 2), true, 'but it stays ruined');
  assert.equal(gone.defense['2,2'], 1, 'and the ruin chip stays on the empty hex');
  assert.equal(wallOf(gone, 'B'), wallOf(taken, 'B'));
  const retaken = moveStack(toAction(endTurn(endTurn(gone))), 'A1', 2, 2);
  assert.equal(wallOf(retaken, 'B'), wallOf(taken, 'B'), 'taking it again moves nothing');

  const big = moveStack(townGame('big', { '2,2': 'bigcity' }), 'A1', 2, 2);
  assert.equal(terrainBonus(big, 2, 2), 1, 'a big city keeps one of its two chips');
  assert.equal(big.defense['2,2'], 1);
  assert.equal(wallOf(big, 'B'), config.surrender.margin - config.surrender.bigRuin);
  assert.equal(wallOf(big, 'A'), config.surrender.margin);
});

test('a ruin chip cannot be ground or shelled away, but the hex can still be dug deeper', () => {
  const state = duel(3, 3, { '2,2': 'city' });
  state.ruined['2,2'] = true;
  state.defense['2,2'] = 1;
  const ground = attack(bare(state), 'A1', 'B1');
  assert.equal(ground.defense['2,2'], 1, 'the ruin chip stays');
  assert.equal(ground.stacks.find((s) => s.id === 'B1').men, 2, 'so the grind takes a man instead');
  state.defense['2,2'] = 2;
  assert.equal(attack(bare(state), 'A1', 'B1').defense['2,2'], 1, 'a chip above the floor is stripped as usual');
  const shelling = play(setDoctrine(duel(4, 3, { '2,2': 'city' }), 'A', { aggressive: 3 }), 'S', 9);
  shelling.ruined['2,2'] = true;
  shelling.defense['2,2'] = 1;
  const shelled = shell(shelling, 'A1', 'B1');
  assert.equal(shelled.defense['2,2'], 1, 'a shell takes a man, not the ruin chip');
  assert.equal(shelled.stacks.find((s) => s.id === 'B1').men, 2);
});

// A1 sits at (1,2) behind a wall of B stacks at column 2; A's capital is out of reach on the far side.
function surrounded(gear) {
  const state = createGame(
    {
      cols: 7,
      rows: 5,
      borderCol: 1,
      terrain: {},
      capitals: { A: { col: 6, row: 0 }, B: { col: 6, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 4 },
        ...[0, 1, 2, 3, 4].map((row) => ({ owner: 'B', col: 2, row, men: 3 })),
      ],
    },
    config,
  );
  state.stacks[0].gear = gear;
  return state;
}

test('a surrounded stack loses a gear chip on each of its own turns, then a man on each', () => {
  const turn = (state) => endTurn(endTurn(state)); // both players end their turn: it is A's turn again
  let state = surrounded(2);
  assert.equal(isCutOff(state, state.stacks[0]), true);
  const a = (s) => s.stacks.find((x) => x.id === 'A1');
  state = turn(state);
  assert.deepEqual([a(state).men, a(state).gear], [4, 1]);
  state = turn(state);
  assert.deepEqual([a(state).men, a(state).gear], [4, 0]);
  state = turn(state);
  assert.deepEqual([a(state).men, a(state).gear], [3, 0]);
  state = turn(state);
  assert.deepEqual([a(state).men, a(state).gear], [2, 0]);
  assert.equal(a(turn(surrounded(0))).men, 3, 'with no gear a man is lost straight away');
});

test('a stack touching a supplied friendly stack is not cut off, even if that friend sits in an enemy zone', () => {
  const build = (stacks) => createGame(
    { cols: 7, rows: 5, borderCol: 1, terrain: {}, capitals: { A: { col: 0, row: 2 }, B: { col: 6, row: 4 } }, stacks },
    config,
  );
  const wall = [[2, 1], [3, 2], [2, 3], [1, 3], [1, 1]].map(([col, row]) => ({ owner: 'B', col, row, men: 3 }));
  const linked = build([{ owner: 'A', col: 2, row: 2, men: 3 }, { owner: 'A', col: 1, row: 2, men: 3 }, ...wall]);
  assert.equal(inEnemyZoc(linked, 'A', 1, 2), true, 'the link itself is under enemy guns');
  assert.equal(isCutOff(linked, linked.stacks[0]), false, 'A1 is supplied through A2, which touches the capital');
  const alone = build([{ owner: 'A', col: 2, row: 2, men: 3 }, ...wall]);
  assert.equal(isCutOff(alone, alone.stacks[0]), true, 'without the friendly link it is surrounded');
  const walled = build([{ owner: 'A', col: 3, row: 2, men: 3 }, { owner: 'A', col: 2, row: 2, men: 3 },
    ...[[3, 1], [4, 2], [3, 3], [2, 1], [2, 3], [1, 1], [1, 3]].map(([col, row]) => ({ owner: 'B', col, row, men: 3 }))]);
  assert.deepEqual(walled.stacks.slice(0, 2).map((s) => isCutOff(walled, s)), [true, true], 'a surrounded pair is still cut off');
});

// A 24-hex-wide strip: A's capital at (0,2), B's far away at (23,4). Supply range 4 unless a test says otherwise.
function strip(stacks, places = [], range = 4) {
  const state = createGame(
    { cols: 24, rows: 5, borderCol: 11, terrain: {}, places, capitals: { A: { col: 0, row: 2 }, B: { col: 23, row: 4 } },
      stacks: [...stacks, { owner: 'B', col: 23, row: 0, men: 3 }] },
    config,
  );
  state.supplyRange = range;
  return state;
}
const mine = (col, row = 2) => ({ owner: 'A', col, row, men: 3 });

test('supply reaches the capital or a depot town within the supply range', () => {
  const depot = { col: 10, row: 2, name: 'Depot', size: 'city' };
  const cut = (state, i = 0) => isCutOff(state, state.stacks[i]);
  assert.equal(cut(strip([mine(4)])), false, 'just inside the range of the capital');
  assert.equal(cut(strip([mine(5)])), true, 'one hex too far');
  assert.equal(cut(strip([mine(13)], [depot])), false, 'a home town that is neither ruined nor held by the enemy is a depot');
  const ruined = strip([mine(13)], [depot]);
  ruined.ruined['10,2'] = true;
  assert.equal(cut(ruined), true, 'a ruined town supplies nobody');
  const taken = strip([mine(13)], [depot]);
  taken.towns[0].holder = 'B';
  assert.equal(cut(taken), true, 'nor does a town the enemy holds');
  const pressed = strip([mine(13), { owner: 'B', col: neighbors(10, 2)[0].col, row: neighbors(10, 2)[0].row, men: 3 }], [depot]);
  assert.equal(cut(pressed), true, 'nor one under an enemy zone');
  const neutral = strip([mine(13)], [depot]);
  neutral.towns[0].home = neutral.towns[0].holder = null;
  assert.equal(cut(neutral), true, 'a neutral town was never a depot');
  const onIt = strip([mine(10)], [depot]);
  assert.equal(cut(onIt), false, 'a stack standing on a valid depot is supplied by it');
});

test('supply runs in a chain from stack to stack, and an enemy zone or stack breaks a link', () => {
  const chain = strip([mine(4), mine(8), mine(12), mine(17)]);
  assert.deepEqual(chain.stacks.slice(0, 4).map((s) => isCutOff(chain, s)), [false, false, false, true], 'links of 4; a gap of 5 is too much');
  const lone = strip([mine(8)]);
  assert.equal(isCutOff(lone, lone.stacks[0]), true, 'without the middle link it is too far from the capital');
  const short = strip([mine(2), mine(4), mine(7)], [], 2);
  assert.deepEqual(short.stacks.slice(0, 3).map((s) => isCutOff(short, s)), [false, false, true], 'range 2: the third is 3 away');
  const guard = neighbors(3, 2).find((n) => n.row === 1);
  const zoned = strip([mine(2), mine(4), { owner: 'B', col: guard.col, row: guard.row, men: 3 }], [], 2);
  assert.deepEqual(zoned.stacks.slice(0, 2).map((s) => isCutOff(zoned, s)), [false, true], 'an enemy zone on the only hex between them breaks the link');
});

test('a stack may not walk out of supply, but it may walk back in', () => {
  const dests = (state, id = 'A1') => legalMoves(state, id).map((m) => `${m.col},${m.row}`);
  const edge = strip([mine(4)]);
  assert.ok(dests(edge).includes('3,2'), 'back toward the capital is fine');
  assert.ok(!dests(edge).includes('5,2'), 'but not beyond the supply range');
  assert.ok(!dests(edge).includes('6,2'));
  const linked = strip([mine(4), mine(3)]);
  assert.ok(dests(linked, 'A1').includes('6,2'), 'another supplied stack keeps the chain alive');
  const lost = strip([mine(6)]);
  assert.equal(isCutOff(lost, lost.stacks[0]), true);
  assert.ok(dests(lost).includes('4,2'), 'a cut-off stack can walk back into supply');
  assert.ok(!dests(lost).includes('5,2'), 'but not to another unsupplied hex');
  assert.ok(!dests(lost).includes('7,2'));
});

test('supply routes tie every supplied stack to a depot or to the stack that supplies it', () => {
  const state = strip([mine(2), mine(6), mine(13)]);
  const { routes, reach } = supplyScan(state, 'A');
  assert.equal(routes.length, 2, 'the third stack is out of supply');
  const ends = routes.map((r) => `${r.at(-1).col},${r.at(-1).row}`).sort();
  assert.deepEqual(ends, ['2,2', '6,2']);
  assert.ok(routes.every((r) => r.length >= 2 && r.length <= state.supplyRange + 1));
  assert.ok(reach.has('2,2') && reach.has('6,2') && !reach.has('13,2'));
});


test('a cut-off stack exerts no zone of control', () => {
  const free = duel(3, 3);
  assert.equal(inEnemyZoc(free, 'B', 0, 2), true, 'a supplied A1 controls the hex behind it');
  const trapped = surrounded(0);
  assert.equal(isCutOff(trapped, trapped.stacks[0]), true);
  assert.equal(inEnemyZoc(trapped, 'B', 0, 2), false, 'but a surrounded one does not');
  assert.equal(inEnemyZoc(trapped, 'A', 3, 2), true, 'its captors still do');
});

// A 9x5 map: columns 0-3 are Player A's. A holds the towns (1,1), (3,0) and (2,3) (where A1 stands); B has (6,2).

function muster() {
  return createGame(
    {
      cols: 9,
      rows: 5,
      borderCol: 3,
      terrain: {},
      places: [
        { name: 'Alpha', col: 1, row: 1, size: 'town' },
        { name: 'Beta', col: 3, row: 0, size: 'town' },
        { name: 'Gamma', col: 2, row: 3, size: 'city' },
        { name: 'Delta', col: 6, row: 2, size: 'town' },
      ],
      capitals: { A: { col: 0, row: 0 }, B: { col: 8, row: 4 } },
      stacks: [
        { owner: 'A', col: 2, row: 3, men: 3 },
        { owner: 'B', col: 8, row: 0, men: 3 },
      ],
    },
    config,
  );
}

test('every nation musters 1 recruit per turn, whatever its doctrine, in the recruit phase', () => {
  const state = muster();
  const counts = [0, 1, 2, 3].map((level) => recruitsFor(setDoctrine(state, 'A', { willingness: level }), 'A'));
  assert.deepEqual(counts, [1, 1, 1, 1]);
  assert.equal(state.recruits.A, 0, 'none before the recruit phase');
  assert.deepEqual(recruitSites(state), [], 'not in the action phase');
  assert.equal(endPhase(state).recruits.A, 1, 'the recruit phase brings them');
  assert.equal(endTurn(endPhase(state)).recruits.A, 0, 'and unplaced ones are lost at the end of the turn');
  const b = endPhase(toAction(endTurn(state)));
  assert.equal(b.current, 'B');
  assert.equal(b.recruits.B, 1, 'B has Willingness 2 in the test doctrines, and still gets 1');
});

test('recruits muster as 1-man stacks in empty home towns, and unplaced ones are lost', () => {
  const state = endPhase(muster());
  assert.deepEqual(recruitSites(state).map((h) => h.name), ['Alpha', 'Beta'], 'not the occupied or the enemy town');
  assert.throws(() => placeRecruit(state, 2, 3), /Cannot muster/);
  assert.throws(() => placeRecruit(state, 6, 2), /Cannot muster/);

  const placed = placeRecruit(state, 1, 1);
  const fresh = placed.stacks.find((s) => s.id === 'A2');
  assert.deepEqual([fresh.owner, fresh.men, fresh.gear, fresh.col, fresh.row], ['A', 1, 0, 1, 1]);
  assert.equal(placed.recruits.A, 0);
  assert.deepEqual(recruitSites(placed), [], 'no recruits left to place');
  assert.throws(() => placeRecruit(placed, 3, 0), /Cannot muster/);

  const taken = structuredClone(state);
  taken.towns.find((t) => t.name === 'Beta').holder = 'B';
  assert.deepEqual(recruitSites(taken).map((h) => h.name), ['Alpha'], 'a town the enemy holds cannot take recruits');

  const ruined = structuredClone(state);
  ruined.ruined['1,1'] = true;
  assert.deepEqual(recruitSites(ruined).map((h) => h.name), ['Beta'], 'a ruined town cannot take recruits');

  const later = endTurn(endTurn(state));
  assert.equal(later.recruits.A, 0, 'unplaced recruits do not pile up');
  assert.equal(later.stacks.length, 2);
});

test('no recruits are mustered where the new stack would be surrounded', () => {
  const state = endPhase(surrounded(0));
  state.towns = [{ name: 'Trapped', col: 1, row: 4, size: 'town', home: 'A', holder: 'A' }];
  assert.equal(state.recruits.A, 1);
  assert.deepEqual(recruitSites(state), []);
  state.stacks = state.stacks.filter((s) => s.owner === 'A');
  assert.equal(recruitSites(state).length, 1, 'with the wall gone the town is fine');
});

test('every stack may walk in the move phase: there is no limit on how many', () => {
  const lanes = createGame(
    {
      cols: 9,
      rows: 8,
      terrain: {},
      capitals: { A: { col: 0, row: 0 }, B: { col: 8, row: 7 } },
      stacks: [
        ...[0, 1, 2, 3, 4, 5].map((row) => ({ owner: 'A', col: 1, row, men: 3 })),
        { owner: 'B', col: 8, row: 0, men: 3 },
      ],
    },
    config,
  );
  let state = lanes;
  for (const id of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']) {
    const [step] = legalMoves(state, id);
    state = moveStack(state, id, step.col, step.row);
  }
  assert.equal(state.stacks.filter((s) => s.owner === 'A' && s.moved > 0).length, 6);
});

test('a turn runs cards, strike, move, build; a standard recruit arrives only in the last phase', () => {
  let state = createRaw(map, config, 1);
  state = { ...state, mobilization: null, stacks: [], phase: 'cards', played: 0 };
  assert.deepEqual(PHASES, ['cards', 'strike', 'move', 'build']);
  state = endPhase(state);
  assert.equal(state.phase, 'strike');
  assert.throws(() => playCard(state, state.hands[state.current][0].uid), /cards phase/i);
  assert.equal(state.recruits[state.current], 0);
  state = endPhase(state);
  assert.equal(state.phase, 'move');
  assert.equal(state.recruits[state.current], 0);
  state = endPhase(state);
  assert.equal(state.phase, 'build');
  assert.equal(state.recruits[state.current], 1);
  const next = endPhase(state);
  assert.deepEqual([next.phase, next.current, next.played], ['cards', 'B', 0]);
});

test('points banked by an Offensive order are lost when the strike ends; other suits keep theirs for their phase', () => {
  const offensive = play(duel(3, 3), 'S', 5, 'cards');
  assert.equal(endPhase(offensive).active.points, 4, 'still there in the strike');
  assert.equal(endPhase(endPhase(offensive)).active, null, 'gone in the move phase');
  const logistics = play(duel(3, 3), 'D', 5, 'cards');
  assert.ok(endPhase(endPhase(endPhase(logistics))).active.points > 0, 'Logistics points are still there in the build phase');
  const trenches = endPhase(endPhase(play(duel(3, 3), 'C', 5, 'cards')));
  assert.equal(trenches.active.mode, null, 'no trenching before the build phase');
  assert.equal(endPhase(trenches).active.mode, 'trench');
  assert.deepEqual(eligibleStacks(trenches), []);
});

test('walking onto a friendly stack merges it, for free', () => {
  const state = createGame(
    {
      cols: 9,
      rows: 5,
      terrain: {},
      capitals: { A: { col: 0, row: 0 }, B: { col: 8, row: 4 } },
      stacks: [
        { owner: 'A', col: 1, row: 2, men: 1 },
        { owner: 'A', col: 3, row: 2, men: 2 },
        { owner: 'A', col: 5, row: 2, men: 1 },
        { owner: 'B', col: 8, row: 2, men: 3 },
      ],
    },
    config,
  );
  assert.deepEqual(legalMerges(state, 'A1').map((s) => s.id), ['A2'], 'two hexes away is in range; three is not');
  const merged = mergeStacks(state, 'A1', 'A2');
  assert.deepEqual(merged.stacks.filter((s) => s.owner === 'A').map((s) => [s.id, s.men]), [['A2', 3], ['A3', 1]]);
  assert.equal(merged.active, null, 'no points are spent');
  assert.deepEqual(legalMerges(merged, 'A2'), [], 'the merged stack has walked its 2 hexes');
  assert.throws(() => mergeStacks(at(state, 'strike'), 'A1', 'A2'), /Illegal merge/);
});

test('each turn draws two cards', () => {
  const state = createRaw(map, config, 1);
  const open = { ...state, mobilization: null, phase: 'build' };
  const handBefore = open.hands.A.length;
  const next = endTurn(open);
  assert.equal(next.current, 'B');
  assert.equal(next.hands.A.length, handBefore + 2, 'the player who ends the turn draws two');
});
