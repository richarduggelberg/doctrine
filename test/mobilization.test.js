import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  beginMobilization, callEnd, createGame, donePlacing, endTurn, finishStep, fortSites, lateMove, lateMoveSites,
  mobilizationLevels, musterRecruit, musterSites, nextRound, placeFort, placeGear, placeMen, placeSites,
  placementZone, stackAt, territoryOf, countryAt, supplyScan,
} from '../js/engine.js';
import { distance, key, neighbors } from '../js/hex.js';
import { autoMobilize } from '../js/autosetup.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const map = read('../data/map.json');
const config = read('../data/cards.json');
// A: Logistics 2 (places last), Offensive 3, Defensive 1. B: Logistics 1, Defensive 3, Willingness 2.
config.doctrine = {
  A: { cards: { aggressive: 3, reorganizational: 2, defensive: 1, willingness: 0 } },
  B: { cards: { defensive: 3, willingness: 2, reorganizational: 1, aggressive: 0 } },
};

const begin = (cfg = config, seed = 1) => beginMobilization(createGame(map, cfg, seed));

function withDoctrine(owner, cards) {
  const cfg = structuredClone(config);
  Object.assign(cfg.doctrine[owner].cards, cards);
  return cfg;
}

// The current placer puts all of this round's men on the first legal hexes and passes.
function autoplace(state) {
  let s = state;
  while (s.mobilization.left.men > 0) {
    const [site] = placeSites(s);
    if (!site) break;
    s = placeMen(s, site.col, site.row);
  }
  return donePlacing(s);
}

const playRound = (state) => autoplace(autoplace(state));

function toWar(state) {
  let s = state;
  while (s.mobilization) s = s.mobilization.phase === 'between' ? callEnd(s, 'A') : finishStep(s);
  return s;
}

const men = (state, owner) => state.stacks.filter((s) => s.owner === owner).reduce((sum, s) => sum + s.men, 0);

test('begin: no stacks, the first round has 10 men, and the higher Logistics player places last', () => {
  const s = begin();
  assert.equal(s.stacks.length, 0);
  const m = s.mobilization;
  assert.deepEqual([m.phase, m.round, m.order, m.actor, s.current], ['place', 0, ['B', 'A'], 'B', 'B']);
  assert.deepEqual(m.left, { men: 10, recruits: 2, forts: 3, moves: 0, gear: 0 });
  assert.deepEqual(mobilizationLevels(s, 'A'), { height: 7, forts: 1, recruits: 0, moves: 2, gear: 3 });
  assert.deepEqual(mobilizationLevels(s, 'B'), { height: 4, forts: 3, recruits: 2, moves: 1, gear: 0 });
});

test('equal Logistics: the player who places last alternates every round', () => {
  const s0 = begin(withDoctrine('B', { reorganizational: 2 }));
  const first = s0.mobilization.order;
  assert.deepEqual([...first].sort(), ['A', 'B']);
  const s1 = nextRound(playRound(s0));
  assert.deepEqual(s1.mobilization.order, [...first].reverse());
});

test('placement is limited to own territory, supply and hexes outside enemy zones', () => {
  const s = begin();
  const sites = placeSites(s);
  assert.ok(sites.length > 0);
  assert.ok(sites.every((h) => territoryOf(s, h.col, h.row) === 'B'));
  const { reach } = supplyScan(s, 'B');
  const unsupplied = [];
  for (let row = 0; row < s.rows; row++) {
    for (let col = 0; col < s.cols; col++) {
      if (territoryOf(s, col, row) === 'B' && !reach.has(key(col, row))) unsupplied.push({ col, row });
    }
  }
  assert.ok(unsupplied.length > 0, 'the map has French hexes beyond the supply range');
  assert.throws(() => placeMen(s, unsupplied[0].col, unsupplied[0].row), /cannot place/i);
  const belgian = [...Array(s.rows * s.cols).keys()].map((i) => ({ col: i % s.cols, row: Math.floor(i / s.cols) }))
    .find((h) => countryAt(s, h.col, h.row) === 'E');
  assert.throws(() => placeMen(s, belgian.col, belgian.row), /cannot place/i);
});

test('no placement on a hex touching the border, and the towns beside Lorraine are clear of it', () => {
  const s = begin();
  for (const owner of ['A', 'B']) {
    for (const hex of placementZone(s, owner)) {
      const [col, row] = hex.split(',').map(Number);
      assert.ok(neighbors(col, row).every((n) => territoryOf(s, n.col, n.row) === owner || countryAt(s, n.col, n.row) === '~' || countryAt(s, n.col, n.row) === null));
    }
  }
  // Metz and Thionville are German with no French neighbour.
  for (const name of ['Metz', 'Thionville']) {
    const town = s.towns.find((t) => t.name === name);
    assert.equal(territoryOf(s, town.col, town.row), 'A');
    assert.ok(neighbors(town.col, town.row).every((n) => territoryOf(s, n.col, n.row) !== 'B'));
  }
  const edge = neighbors(18, 18).find((n) => territoryOf(s, n.col, n.row) === 'A' && neighbors(n.col, n.row).some((m) => territoryOf(s, m.col, m.row) === 'B'));
  assert.ok(!placementZone(s, 'A').has(key(edge.col, edge.row)));
  assert.throws(() => placeMen(structuredClone(s), edge.col, edge.row), /cannot place/i);
});

test('a stack holds at most 4 men plus one per Offensive level', () => {
  const s0 = begin();
  const [hex] = placeSites(s0);
  assert.throws(() => placeMen(s0, hex.col, hex.row, 5), /at most 4/i);
  const s1 = placeMen(s0, hex.col, hex.row, 4);
  assert.equal(stackAt(s1, hex.col, hex.row).men, 4);
  assert.throws(() => placeMen(s1, hex.col, hex.row), /cannot place/i);
  const sA = autoplace(s1);
  const [siteA] = placeSites(sA);
  assert.throws(() => placeMen(sA, siteA.col, siteA.row, 8), /at most 7/i);
  assert.equal(stackAt(placeMen(sA, siteA.col, siteA.row, 7), siteA.col, siteA.row).men, 7);
});

test('a round needs its full quota, then passes to the other player; the end is called between rounds', () => {
  const s0 = begin();
  assert.throws(() => donePlacing(s0), /place all 10/i);
  assert.throws(() => nextRound(s0), /between/i);
  const s1 = autoplace(s0);
  assert.deepEqual([s1.mobilization.actor, s1.mobilization.left.men, men(s1, 'B')], ['A', 10, 10]);
  const s2 = autoplace(s1);
  assert.equal(s2.mobilization.phase, 'between');
  const s3 = nextRound(s2);
  assert.deepEqual([s3.mobilization.round, s3.mobilization.actor, s3.mobilization.left.men], [1, 'B', 8]);
});

test('the rounds place 10, 8, 6, 4 and 2 men, and the last round repeats until someone ends mobilization', () => {
  let s = begin();
  for (let round = 0; round < 5; round++) {
    s = playRound(s);
    assert.equal(s.mobilization.phase, 'between');
    s = nextRound(s);
  }
  assert.deepEqual([men(s, 'A'), men(s, 'B')], [30, 30]);
  assert.deepEqual([s.mobilization.round, s.mobilization.left.men], [5, 2], 'round 6 is another 2');
  s = nextRound(playRound(s));
  assert.equal(s.mobilization.left.men, 2, 'and so is round 7');
  assert.deepEqual([men(s, 'A'), men(s, 'B')], [32, 32]);
  s = callEnd(playRound(s), 'B');
  assert.deepEqual([men(s, 'A'), men(s, 'B')], [34, 34]);
  assert.equal(s.mobilization.caller, 'B');
  assert.equal(s.mobilization.phase, 'moves');
});

test('forts: 1 permanent chip per fort, one fort per Defensive level each turn, on or next to a settlement, surviving on an empty hex', () => {
  const s0 = begin();
  // autoplace uses the first sites, so the forts go on the last ones and stay empty
  const sites = fortSites(s0).reverse();
  const towns = s0.towns.filter((t) => t.home === 'B');
  assert.ok(sites.every((h) => towns.some((t) => distance(t, h) <= 1)));
  const forts = sites.slice(0, 3).reduce((s, h) => placeFort(s, h.col, h.row), s0);
  const [first] = sites;
  assert.equal(forts.defense[key(first.col, first.row)], 1);
  assert.equal(forts.mobilization.left.forts, 0);
  assert.throws(() => placeFort(forts, sites[3].col, sites[3].row), /no forts/i);
  const war = toWar(playRound(forts));
  assert.equal(stackAt(war, first.col, first.row) ?? null, null);
  assert.equal(endTurn(war).defense[key(first.col, first.row)], 1);
});

test('a hex holds at most Defensive level + 1 fort chips', () => {
  const s0 = begin(); // B: Defensive 3, so 4 chips per hex
  const [h] = fortSites(s0).reverse();
  const k = key(h.col, h.row);
  const stocked = structuredClone(s0);
  stocked.defense[k] = 3;
  stocked.forts[k] = 3;
  const full = placeFort(stocked, h.col, h.row);
  assert.equal(full.forts[k], 4);
  assert.ok(!fortSites(full).some((x) => x.col === h.col && x.row === h.row), 'the hex is at the limit');
  assert.throws(() => placeFort(full, h.col, h.row), /Cannot place a fort/);
});

test('Willingness recruits: 1-man stacks on empty home towns, one per level each round', () => {
  const s0 = begin();
  const sites = musterSites(s0);
  assert.ok(sites.length > 0);
  const s1 = musterRecruit(musterRecruit(s0, sites[0].col, sites[0].row), sites[1].col, sites[1].row);
  assert.equal(stackAt(s1, sites[0].col, sites[0].row).men, 1);
  assert.equal(s1.mobilization.left.recruits, 0);
  assert.throws(() => musterRecruit(s1, sites[2].col, sites[2].row), /no recruits/i);
  assert.ok(!musterSites(s1).some((h) => h.col === sites[0].col && h.row === sites[0].row));
});

test('calling the end forfeits unplaced chips; late moves and gear go non-caller first, caller moves first in the war', () => {
  const s0 = playRound(begin());
  assert.throws(() => callEnd(begin(), 'A'), /between/i);
  let s = callEnd(s0, 'B');
  assert.throws(() => callEnd(s, 'A'), /between/i);
  assert.deepEqual([s.mobilization.phase, s.mobilization.actor, s.mobilization.left.moves], ['moves', 'A', 2]);
  assert.deepEqual([men(s, 'A'), men(s, 'B')], [10, 10]);

  const [a1, a2] = s.stacks.filter((x) => x.owner === 'A');
  const [dest] = lateMoveSites(s, a1.id);
  s = lateMove(s, a1.id, dest.col, dest.row);
  assert.equal(stackAt(s, dest.col, dest.row).id, a1.id);
  const [dest2] = lateMoveSites(s, a2.id);
  s = lateMove(s, a2.id, dest2.col, dest2.row);
  assert.deepEqual(lateMoveSites(s, a1.id), []);
  s = finishStep(s);
  assert.deepEqual([s.mobilization.phase, s.mobilization.actor, s.mobilization.left.moves], ['moves', 'B', 1]);
  s = finishStep(s);
  assert.deepEqual([s.mobilization.phase, s.mobilization.actor, s.mobilization.left.gear], ['gear', 'A', 3]);
  for (let i = 0; i < 3; i++) s = placeGear(s, a1.id);
  assert.equal(stackAt(s, dest.col, dest.row).gear, 3);
  assert.throws(() => placeGear(s, a1.id), /no gear/i);

  s = finishStep(s);
  assert.equal(s.mobilization, null);
  assert.deepEqual([s.current, s.turn], ['B', 1]);
  assert.deepEqual([s.phase, s.recruits.B, s.played], ['cards', 0, 0], 'the war opens with the cards phase; recruits come last');
  const next = endTurn(endTurn(s));
  assert.deepEqual([next.current, next.turn], ['B', 2]);
});

test('a doctrine without Logistics or Offensive levels skips those steps', () => {
  let cfg = withDoctrine('A', { reorganizational: 0 });
  cfg = (() => { const c = structuredClone(cfg); c.doctrine.B.cards.reorganizational = 0; c.doctrine.A.cards.aggressive = 0; return c; })();
  const s = callEnd(playRound(begin(cfg)), 'A');
  assert.equal(s.mobilization, null);
});

test('a late move that would cut a chain-supplied stack off from supply is refused', () => {
  const s0 = begin({ ...config, supplyRange: 2 });
  const before = placementZone(s0, 'B', null, true);
  let s = null;
  let extra = null;
  for (const site of placeSites(s0)) {
    const t = placeMen(s0, site.col, site.row);
    extra = [...placementZone(t, 'B', null, true)].find((h) => !before.has(h));
    if (extra) { s = t; break; }
  }
  assert.ok(extra, 'a hex that is only supplied through the first stack');
  const y = extra.split(',').map(Number);
  // A stack of the kind a late move can create: supplied only through its neighbour.
  s.stacks.push({ id: 'B99', owner: 'B', col: y[0], row: y[1], men: 1, gear: 0, moved: 0, motor: 0, halted: false, stalled: false, fought: false, cut: 0 });
  const x = s.stacks.find((st) => st.id !== 'B99');
  s.mobilization.phase = 'moves';
  s.mobilization.actor = 'B';
  s.mobilization.left = { men: 0, recruits: 0, forts: 0, moves: 1, gear: 0 };
  s.mobilization.moved = [];
  s.mobilization.queue = [];
  s.mobilization.caller = 'A';
  const far = lateMoveSites(s, x.id).sort((p, q) => distance(q, { col: y[0], row: y[1] }) - distance(p, { col: y[0], row: y[1] }))[0];
  assert.throws(() => lateMove(s, x.id, far.col, far.row), /cut off/i);
});

test('men go only on or next to a settlement; a late move may use any hex of the zone, front line included', () => {
  const s = begin();
  const towns = s.towns.filter((t) => t.home === 'B');
  const sites = placeSites(s);
  assert.ok(sites.length > 0);
  assert.ok(sites.every((h) => towns.some((t) => distance(t, h) <= 1)));
  const open = [...placementZone(s, 'B')].map((k) => k.split(',').map(Number)).find(([c, r]) => !towns.some((t) => distance(t, { col: c, row: r }) <= 1));
  assert.throws(() => placeMen(s, open[0], open[1]), /cannot place/i);

  let w = playRound(s);
  w = callEnd(w, 'A');
  const mover = w.mobilization.actor;
  const stack = w.stacks.find((x) => x.owner === mover);
  const front = lateMoveSites(w, stack.id).filter((h) => neighbors(h.col, h.row).some((n) => territoryOf(w, n.col, n.row) !== mover && countryAt(w, n.col, n.row) !== '~'));
  assert.ok(front.length > 0, 'the late move reaches hexes on the border');
  assert.ok(!placementZone(w, mover).has(key(front[0].col, front[0].row)));
});

test('the map has no preset armies: a new game is a mobilization with 30 chips to place per side', () => {
  const s = createGame(map, config, 1);
  assert.equal(s.stacks.length, 0);
  assert.equal(beginMobilization(s).mobilization.phase, 'place');
});

test('the standard setup places both armies at once and starts the war', () => {
  const s = autoMobilize(begin());
  assert.equal(s.mobilization, null);
  assert.deepEqual([s.turn, s.phase], [1, 'cards']);
  for (const owner of ['A', 'B']) assert.ok(men(s, owner) >= 30, `${owner} has its mobilized army`);
  assert.ok(s.stacks.every((x) => x.men <= 4 + (x.owner === 'A' ? 3 : 0)));
});

test('the standard setup covers the frontier towns of both sides', () => {
  const s = autoMobilize(begin());
  for (const name of ['Toul', 'Nancy', 'Luneville', 'Epinal']) {
    const town = s.towns.find((t) => t.name === name);
    const near = s.stacks.filter((x) => x.owner === town.home && distance(x, town) <= 1).reduce((n, x) => n + x.men, 0);
    assert.ok(near >= 3, `${name} has ${near} men beside it`);
  }
});