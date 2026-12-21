// Bot-vs-bot balance check: node tools/simulate.mjs [games] [maxTurns] [slackPerExhaustion]
import { readFileSync } from 'node:fs';
import {
  applyPool, applyToStack, assaultInfo, attack, cardIssue, chooseMode, createGame, deficit, discardCard, eligibleStacks,
  endPhase, endTurn, fortification, getStack, improvise,   improviseIssue, legalAttacks, legalMerges, legalMoves,
  mergeStacks, moveStack, setIssue, placeRecruit, orderRecruit, orderRecruitSites, playCard, recruitSites, resolveRetreat, retreatOptions, shell,
  shellTargets, shellHit, HIT_FLOOR, legalPrepared, beginMobilization, donePlacing, finishStep, fortSites, gearTargets,
  mobilizationLevels, musterRecruit, musterSites, nextRound, callEnd, placeFort, placeGear, placeMen, placeSites, stackAt,
} from '../js/engine.js';
import { distance, key } from '../js/hex.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const map = read('../data/map.json');
const config = read('../data/cards.json');
// MARGIN=n overrides the tug-of-war wall; MAN=n and ROUT=n the marker push per man lost and per rout; RELIEF=n the base relief of a Home Front card; MIRROR=1 gives both nations the doctrine of A.
if (process.env.MARGIN) config.surrender.margin = Number(process.env.MARGIN);
if (process.env.MAN) config.surrender.manPush = Number(process.env.MAN);
if (process.env.ROUT) config.surrender.routPush = Number(process.env.ROUT);
if (process.env.DESTROY) config.surrender.destroyPush = Number(process.env.DESTROY);
if (process.env.CITYRUIN) config.surrender.cityRuin = Number(process.env.CITYRUIN);
if (process.env.BIGRUIN) config.surrender.bigRuin = Number(process.env.BIGRUIN);
if (process.env.SUPPLY) config.supplyRange = Number(process.env.SUPPLY);
if (process.env.BASE) config.mobilization.baseStack = Number(process.env.BASE);
if (process.env.GEAR) config.mobilization.gearLimit = Number(process.env.GEAR);
if (process.env.RELIEF) config.orders.willingness.relief = Number(process.env.RELIEF);
if (process.env.MIRROR) config.doctrine.B = structuredClone(config.doctrine.A);
// DOCA / DOCB=aggressive:1,defensive:3,... override a nation's doctrine cards. PREPARE=0 stops the bots preparing assaults.
for (const side of ['A', 'B']) {
  const spec = process.env[`DOC${side}`];
  if (spec) config.doctrine[side].cards = Object.fromEntries(spec.split(',').map((p) => [p.split(':')[0], Number(p.split(':')[1])]));
}
const games = Number(process.argv[2] ?? 300);
const maxTurns = Number(process.argv[3] ?? 80);
const SLACK_PER_EXHAUSTION = Number(process.argv[4] ?? 3);
// Plays tried per turn before the bot gives up and just walks (the rules allow only one play a turn).
const MAX_ORDERS = Number(process.env.MAX_ORDERS ?? 40);

const enemyOf = (state) => state.stacks.filter((s) => s.owner !== state.current);
const nearestEnemy = (state, hex) => Math.min(...enemyOf(state).map((e) => distance(hex, e)));
const isFront = (state, stack) => nearestEnemy(state, stack) <= 2;

// The beaten defender of a pending battle retreats toward home (a pocketed one never gets here: it is destroyed at once).
function decide(state) {
  const loser = getStack(state, state.pending.loserId);
  const home = state.capitals[loser.owner];
  const best = retreatOptions(state).sort((a, b) => distance(a, home) - distance(b, home))[0];
  return resolveRetreat(state, best.col, best.row);
}

const ownAdjacent = (state, target) => state.stacks.filter((s) => s.owner === state.current && distance(s, target) === 1);

// Plan an attack order: assault where the odds are already good (cheapest ground first); otherwise shell a target
// that one assaulter could then beat, using other adjacent stacks as shooters; otherwise grind a weaker enemy.
function attackStep(state) {
  const a = state.active;
  const stacks = eligibleStacks(state);
  let win = null;
  for (const stack of stacks) {
    for (const target of legalAttacks(state, stack.id)) {
      const info = assaultInfo(state, stack, target);
      if (!info.wins) continue;
      const score = -info.cost * 10 + target.men - info.attackStrength + info.defenseStrength;
      if (!win || score > win.score) win = { stack, target, score };
    }
  }
  if (win) {
    const prepared = process.env.PREPARE !== '0' && legalPrepared(state, win.stack.id).some((t) => t.id === win.target.id);
    const next = attack(state, win.stack.id, win.target.id, prepared);
    return next.pending ? decide(next) : next;
  }
  if (process.env.SHELL !== '0') {
    let plan = null;
    for (const stack of stacks) {
      for (const target of legalAttacks(state, stack.id)) {
        const info = assaultInfo(state, stack, target);
        const chips = state.defense[key(target.col, target.row)] ?? 0;
        const men = Math.max(0, target.men - HIT_FLOOR);
        const need = info.defenseStrength - info.attackStrength + 1;
        const cost = need * a.shellCost;
        if (need > chips + men || cost + a.attackCost > a.points || stack.men <= 1) continue;
        const shooter = ownAdjacent(state, target).find((s) => s.id !== stack.id && shellTargets(state, s.id).some((t) => t.id === target.id));
        if (shooter && (!plan || cost < plan.cost)) plan = { shooter, target, cost };
      }
    }
    if (plan) return shell(state, plan.shooter.id, plan.target.id);
  }
  // Grind the enemy that is not stronger in men.
  if (a.points >= a.attackCost) {
    for (const stack of stacks) {
      const target = legalAttacks(state, stack.id).filter((t) => t.men <= stack.men).sort((x, y) => y.men - x.men)[0];
      if (target && stack.men >= 3) return attack(state, stack.id, target.id);
    }
  }
  return null;
}

// A Defence order shells enemy men (never just trench chips, which the defender has no use stripping) while it can
// still keep a point back for trenches.
function defenceShell(state) {
  if (process.env.DEFENCE_SHELL === '0' || state.active.points <= state.active.shellCost) return null;
  for (const shooter of eligibleStacks(state)) {
    const target = shellTargets(state, shooter.id).find((t) => shellHit(state, t) === 'man');
    if (target) return shell(state, shooter.id, target.id);
  }
  return null;
}

// One step of a pool card: spend points on the most useful menu entry, or null if nothing is worth it.
function poolStep(state) {
  const a = state.active;
  const owner = state.current;
  const menu = a.menu;
  const front = (s) => isFront(state, s);
  if (a.kind === 'defend') {
    if (state.phase !== 'build') return null;
    for (const mode of ['trench']) {
      if (a.points < menu[mode]) continue;
      const choosing = chooseMode(state, mode);
      const target = eligibleStacks(choosing)
        .filter(front)
        .sort((x, y) => fortification(state, x.col, x.row) - fortification(state, y.col, y.row) || y.men - x.men)[0];
      if (target) return applyToStack(choosing, target.id);
    }
    return null;
  }
  if (a.kind === 'logistics') {
    if (state.phase === 'move' && a.points >= menu.motor) {
      const motorizing = chooseMode(state, 'motor');
      const target = eligibleStacks(motorizing).filter((s) => nearestEnemy(state, s) >= 4).sort((x, y) => y.men - x.men)[0];
      if (target) return applyToStack(motorizing, target.id);
    }
    if (state.phase === 'build' && a.points >= menu.rally) {
      const rallying = chooseMode(state, 'rally');
      const target = eligibleStacks(rallying).filter(front).sort((x, y) => y.men - x.men)[0];
      if (target) return applyToStack(rallying, target.id);
    }
    return null;
  }
  // Home front: relief when the marker is against us, otherwise a recruit when there is spare strength to add.
  if (state.phase !== 'build') return null;
  if (deficit(state, owner) > 0 && a.points >= menu.relief) return applyPool(state, 'relief');
  if (a.points >= menu.recruit) {
    const recruiting = chooseMode(state, 'recruit');
    const site = orderRecruitSites(recruiting).sort((p, q) => Math.abs(nearestEnemy(state, p) - 3) - Math.abs(nearestEnemy(state, q) - 3))[0];
    if (site) return orderRecruit(recruiting, site.col, site.row);
  }
  return null;
}

// Use the active order sensibly; null if nothing is worthwhile.
function act(state) {
  return state.active.kind === 'attack' ? attackStep(state) : poolStep(state);
}

// Reserves walk toward the enemy (or its capital); small stacks merge into a friend nearer the front. Trenched
// stacks only leave their trench when the hand holds an offensive card to follow up.
function freeMoves(state) {
  const enemyCap = state.capitals[state.current === 'A' ? 'B' : 'A'];
  const offensive = state.hands[state.current].some((c) => c.suit === 'aggressive');
  const goal = (hex) => (nearestEnemy(state, hex) <= 4 ? nearestEnemy(state, hex) : distance(hex, enemyCap));
  for (const { id } of state.stacks.filter((s) => s.owner === state.current)) {
    for (let step = 0; step < state.move * 2; step++) {
      const stack = getStack(state, id);
      if (!stack) break;
      if (fortification(state, stack.col, stack.row) > 0 && !(offensive && stack.men >= 3)) break;
      if (stack.men <= 2) {
        const friend = legalMerges(state, id).filter((t) => t.men + stack.men <= 10 && goal(t) <= goal(stack)).sort((a, b) => goal(a) - goal(b))[0];
        if (friend) {
          state = mergeStacks(state, id, friend.id);
          break;
        }
      }
      const best = legalMoves(state, id).sort((a, b) => goal(a) - goal(b))[0];
      if (!best || goal(best) >= goal(stack)) break;
      state = moveStack(state, id, best.col, best.row);
    }
  }
  return state;
}

const PRIORITY = ['aggressive', 'defensive', 'reorganizational', 'willingness'];

// Candidate plays: a pair of same-suit number cards (strongest first) or single cards by suit then rank.
function candidates(state) {
  const hand = state.hands[state.current];
  const singles = hand
    .filter((c) => cardIssue(state, c) === null)
    .sort((a, b) => PRIORITY.indexOf(a.suit) - PRIORITY.indexOf(b.suit) || b.rank - a.rank)
    .map((c) => [c.uid]);
  const pairs = [];
  for (const x of process.env.PAIRS === '0' ? [] : hand) {
    for (const y of hand) {
      if (x.uid < y.uid && x.suit === y.suit && setIssue(state, [x, y]) === null) {
        pairs.push([x.uid, y.uid]);
      }
    }
  }
  return [...pairs.filter(([u]) => state.hands[state.current].find((c) => c.uid === u).suit === 'aggressive'), ...singles];
}

// Muster recruits in the empty home towns that sit about three hexes behind the enemy front.
function musterRecruits(state) {
  while (process.env.RECRUIT !== '0' && recruitSites(state).length) {
    const site = recruitSites(state).sort((a, b) => Math.abs(nearestEnemy(state, a) - 3) - Math.abs(nearestEnemy(state, b) - 3))[0];
    state = placeRecruit(state, site.col, site.row);
  }
  return state;
}

// Improvisations (IMPROVISE=0 turns them off): pairs of the same suit, from the suit held most, turned into any playable order.
function improvisations(state) {
  if (process.env.IMPROVISE === '0') return [];
  const hand = state.hands[state.current];
  const options = [];
  const suits = [...new Set(hand.map((c) => c.suit))]
    .sort((a, b) => hand.filter((c) => c.suit === b).length - hand.filter((c) => c.suit === a).length);
  for (const from of suits) {
    const [x, y] = hand.filter((c) => c.suit === from).sort((a, b) => a.rank - b.rank);
    if (!y) continue;
    for (const to of PRIORITY) if (improviseIssue(state, x, y, to) === null) options.push([x.uid, y.uid, to]);
  }
  return options;
}

// A whole turn with one play (or none): the strike phase spends Offensive points, then the reserves walk (after any
// motorize), and the build phase spends the rest and musters the recruits. `did` says whether the play was worth it.
function fullTurn(state, open) {
  let s = open ? open(state) : state;
  const start = s.active?.points ?? 0;
  s = endPhase(s);
  while (s.active?.kind === 'attack' && !s.over) {
    const next = act(s);
    if (!next) break;
    s = next;
  }
  while (s.active?.kind === 'defend' && s.phase === 'strike' && !s.over) {
    const next = defenceShell(s);
    if (!next) break;
    s = next;
  }
  if (s.over) return { state: s, did: true };
  let did = s.active ? s.active.points < start : false;
  s = endPhase(s);
  while (s.active?.kind === 'logistics' && !s.over) {
    const next = poolStep(s);
    if (!next) break;
    s = next;
  }
  s = freeMoves(s);
  s = endPhase(s);
  while (s.active && s.active.kind !== 'attack' && !s.over) {
    const next = poolStep(s);
    if (!next) break;
    s = next;
  }
  s = musterRecruits(s);
  did = did || (s.active ? s.active.points < start : false);
  return { state: s, did };
}

// Try the plays in order of priority and take the first one that is put to use; otherwise just walk and recruit.
function takeTurn(state) {
  const opens = [
    ...candidates(state).map((uids) => (s) => playCard(s, ...uids)),
    ...improvisations(state).map((args) => (s) => improvise(s, ...args)),
  ];
  for (const open of opens.slice(0, MAX_ORDERS)) {
    const trial = fullTurn(state, open);
    if (trial.did) return trial.state;
  }
  return fullTurn(state, null).state;
}

// Mobilization bot: tall stacks (and recruits, forts) on the legal hexes nearest the enemy capital, Logistics moves
// skipped, gear on the biggest stacks, and every round placed until the end is called automatically.
function mobilize(state) {
  const towardEnemy = (s) => {
    const cap = s.capitals[s.mobilization.actor === 'A' ? 'B' : 'A'];
    return (a, b) => distance(a, cap) - distance(b, cap);
  };
  while (state.mobilization) {
    const m = state.mobilization;
    const closer = towardEnemy(state);
    if (m.phase === 'place') {
      const recruit = musterSites(state).sort(closer)[0];
      const fort = fortSites(state).sort(closer)[0];
      const site = placeSites(state).sort(closer)[0];
      if (recruit && m.left.recruits > 0) state = musterRecruit(state, recruit.col, recruit.row);
      else if (fort && m.left.forts > 0) state = placeFort(state, fort.col, fort.row);
      else if (site && m.left.men > 0) {
        const room = mobilizationLevels(state, m.actor).height - (stackAt(state, site.col, site.row)?.men ?? 0);
        state = placeMen(state, site.col, site.row, Math.min(room, m.left.men));
      } else state = donePlacing(state);
    } else if (m.phase === 'between') {
      state = m.round + 1 >= state.mobilizationRules.rounds.length ? callEnd(state, m.order[0]) : nextRound(state);
    }
    else if (m.phase === 'gear' && m.left.gear > 0 && gearTargets(state).length) {
      state = placeGear(state, gearTargets(state).sort((x, y) => y.men - x.men)[0].id);
    } else state = finishStep(state);
  }
  return state;
}

const results = [];
for (let seed = 1; seed <= games; seed++) {
  let state = mobilize(beginMobilization(createGame(map, config, seed)));
  while (!state.over && state.turn <= maxTurns) {
    state = takeTurn(state);
    if (state.over) break;
    state = endTurn(state);
  }
  results.push({
    winner: state.over?.winner ?? 'none',
    reason: state.over?.reason ?? 'turn limit',
    turns: state.turn,
    casualties: { ...state.casualties },
    marker: state.marker,
    routs: state.log.filter((l) => l.includes('shaken by the rout')).length,
    destroyed: state.log.filter((l) => l.includes('destroyed')).length,
    loserWall: state.over ? state.over.walls[state.over.loser] : null,
    ruined: Object.keys(state.ruined).length,
    log: state.log,
  });
}

// STATS=1 prints how often each kind of event occurred across all games.
if (process.env.STATS) {
  const kinds = ['moved', 'Trench built', 'digs in', 'rallies', 'merges', 'splits', 'motorized', 'relief',
      'recruit', 'retreats', 'pocketed', 'assaults', 'grinds down', 'shells the trenches', ': -1 man', 'advances'];
  const lines = results.flatMap((r) => r.log);
  console.log(Object.fromEntries(kinds.map((k) => [k, lines.filter((l) => l.includes(k)).length])));
}

const avg = (xs) => (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1);
const count = (f) => results.filter(f).length;
console.log(`${games} games, turn cap ${maxTurns}`);
console.log('winner A/B/none:', count((r) => r.winner === 'A'), count((r) => r.winner === 'B'), count((r) => r.winner === 'none'));
const reasons = {};
for (const r of results) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
console.log('reasons:', reasons);
console.log('avg turns:', avg(results.map((r) => r.turns)));
console.log('avg casualties A/B:', avg(results.map((r) => r.casualties.A)), avg(results.map((r) => r.casualties.B)));
console.log('avg final marker |A behind|:', avg(results.map((r) => Math.abs(r.marker))));
console.log('avg ruined towns:', avg(results.map((r) => r.ruined)));
console.log('avg routs / destroyed stacks per game:', avg(results.map((r) => r.routs)), avg(results.map((r) => r.destroyed)));
console.log('avg loser wall at the end:', avg(results.filter((r) => r.loserWall != null).map((r) => r.loserWall)));
