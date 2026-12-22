import {
  applyPool, applyToStack, attack, cardIssue, cardText, chooseMode, createGame, discardCard,
  endPhase, modePhase,
  doctrineLevel, eligibleStacks, endOrder, endTurn, getStack, IMPROVISED_RANK, improvise, improviseIssue, inEnemyZoc, isCutOff,
  isDirectOrder, legalAttacks, legalPrepared, PREPARED_SAVING, ASSAULT_COST,
  legalMerges, legalMoves, legalSplits, mergeStacks, moveStack, needsTarget, orderInfo, setIssue, playCard,
  rankLabel, recruitSites, resolveRetreat, retreatOptions, shell, shellTargets, splitStack, strength, terrainBonus, featuresAt, assaultInfo,
  placeRecruit, orderRecruit, orderRecruitSites, supplyScan, wallOf, deficit, isRuined,
  beginMobilization, callEnd, donePlacing, finishStep, fortSites, gearTargets, lateMove, lateMoveSites, mobilizationLevels,
  musterRecruit, musterSites, nextRound, placeFort, placeGear, placeMen, placeSites, placementZone, roundMen,
} from './engine.js';
import { renderBoard } from './render.js';
import { autoMobilize } from './autosetup.js';

const $ = (id) => document.getElementById(id);

// e.g. "Verdun hills+river+fortress (+4 terrain)" for the selection info.
function describeTerrain(col, row) {
  const features = featuresAt(state, col, row);
  if (!features.length) return 'open ground';
  return `${features.join('+')} (+${terrainBonus(state, col, row)} terrain)`;
}
const svg = $('board');
const turnLabel = $('turn');
const infoPanel = $('info');
const logList = $('log');
const endTurnButton = $('end-turn');
const endPhaseButton = $('end-phase');
const decisionPanel = $('decision');
const decisionText = $('decision-text');
const orderPanel = $('order');
const orderText = $('order-text');
const modesEl = $('modes');
const endOrderButton = $('end-order');
const statusLine = $('status');
const meterEl = $('meter');
const handEl = $('hand');
const handTitle = $('hand-title');
const improviseEl = $('improvise');
const setEl = $('set-bar');
const overPanel = $('over');

const INSTRUCTIONS = {
  attack: 'Strike phase: select a highlighted stack, then click a red-dashed adjacent enemy: an assault if you have more strength (you pay 2 men, and must keep 1), otherwise a grind (you lose 1 man; a trench chip goes first, then men of the defender). Each attack costs 1 point. A prepared assault costs 3 points and only 1 man, and wins like any assault. Or use Shell: select a stack next to the target. Any number of stacks may strike; points left when the phase ends are lost.',
  'defend:shell': 'Strike phase: select a highlighted stack, then click a red-dashed adjacent enemy to shell it: a trench chip off its hex, or a man if none are left (never its last one). One shell per stack. Points not spent now stay banked for trenches in the build phase.',
  'defend:trench': 'Click a highlighted stack to add a trench chip to its hex.',
  defend: 'Choose what to spend points on.',
  'logistics:motor': 'Click a highlighted stack to motorize it (before it walks): it gets a double move (two walks, the walking rules apply to each), and its whole reach is shown at once, so you just click the destination.',
  'logistics:rally': 'Click a highlighted stack to give it 1 gear.',
  'logistics:split': 'Select a highlighted stack, then an empty adjacent hex to send half of it there.',
  logistics: 'Choose what to spend points on.',
  'homefront:recruit': 'Click a highlighted empty home town to raise a new 1-man stack there, or a home town with your stack on it (below the men cap, once per stack per turn) to add a man to it.',
  homefront: 'Choose what to spend points on.',
};

const MODE_LABELS = {
  trench: 'Trench', shell: 'Shell', motor: 'Motorize', rally: 'Rally +1 gear', split: 'Split',
  relief: 'Relief', recruit: 'Recruit',
};

const PHASE_NAMES = { cards: 'cards phase', strike: 'strike phase', move: 'move phase', build: 'build phase' };

let map;
let config;
let state;
let selectedId = null;
// What clicking an adjacent enemy does under an Offensive order: 'attack' (assault or grind), 'prepared' (a prepared
// assault) or 'shell'.
let attackMode = 'attack';
// Cards picked from the hand to be played together as one set (all of one suit).
let setUids = [];
// Cards picked for improvising (up to two of one suit).
let improviseUids = [];
// What a click places during mobilization: 'men', 'recruit' or 'fort'.
let placeMode = 'men';
const mobilizeEl = $('mobilize');

const TUNABLE = ['routPush', 'cityRuin', 'bigRuin'];
const TUNING_KEY = 'doctrine.surrender.v2';

// Rout and ruin points can be adjusted in the UI; the choice is kept in localStorage and applies to the config.
function loadTuning() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(TUNING_KEY)) ?? {}; } catch { /* no saved values */ }
  for (const name of TUNABLE) {
    if (Number.isInteger(saved[name]) && saved[name] >= 0) config.surrender[name] = saved[name];
  }
}

function syncTuning() {
  for (const input of document.querySelectorAll('[data-tune]')) input.value = state.surrender[input.dataset.tune];
  for (const el of document.querySelectorAll('[data-surrender]')) el.textContent = state.surrender[el.dataset.surrender];
}

async function start() {
  [map, config] = await Promise.all([
    fetch('data/map.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('data/cards.json', { cache: 'no-store' }).then((r) => r.json()),
  ]);
  loadTuning();
  newGame();
}

function resetPicks() {
  selectedId = null;
  setUids = [];
  improviseUids = [];
}

// The legend's net table, built from the config so it always matches the rules: each action's total marker move, in
// the attacker's favour (+) or against it (-).
function drawNetTable() {
  syncTuning();
  const { manPush: man, routPush: rout } = state.surrender;
  const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : '0');
  const assault = rout - ASSAULT_COST * man;
  const prepared = rout - (ASSAULT_COST - PREPARED_SAVING) * man;
  const rows = [
    ['Assault won, loser pays 1 gear to retreat', sign(assault)],
    ['Assault won, loser pays 1 man to retreat', sign(assault + man)],
    ['Prepared assault won, loser pays gear', sign(prepared)],
    ['Prepared assault won, loser pays a man', sign(prepared + man)],
    [`Assault destroys a stack (no retreat)`, `${sign(assault)} + its men`],
    ['Grind while the hex has a trench chip', sign(-man)],
    ['Grind with no chips left', sign(0)],
    ['Shell a trench chip', sign(0)],
    ['Shell a man', sign(man)],
    ['Cut-off stack, no gear left (per turn)', `${sign(man)} to its enemy`],
    [`First capture of a home city (ruin)`, `wall \u2212${state.surrender.cityRuin}`],
    [`First capture of a home big city (ruin)`, `wall \u2212${state.surrender.bigRuin}`],
  ];
  $('net-table').querySelector('tbody').replaceChildren(...rows.map(([what, net]) => {
    const tr = document.createElement('tr');
    for (const text of [what, net]) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    return tr;
  }));
}

// The standard game starts with the armies already placed (the bot setup of the simulator); `custom` opens the
// mobilization phase so the players place everything themselves.
function newGame(custom = false) {
  const begun = beginMobilization(createGame(map, structuredClone(config), Math.floor(Math.random() * 2 ** 31)));
  state = custom ? begun : autoMobilize(begun);
  placeMode = 'men';
  resetPicks();
  drawNetTable();
  draw();
}

// While mobilizing: the hexes the active player can click for the current step.
function mobilizeTargets() {
  const m = state.mobilization;
  if (m.phase === 'place') return placeMode === 'recruit' ? musterSites(state) : placeMode === 'fort' ? fortSites(state) : placeSites(state);
  if (m.phase === 'moves' && selectedId) return lateMoveSites(state, selectedId);
  return [];
}

// Stacks the active player can pick in the moves and gear steps.
function mobilizeStacks() {
  const m = state.mobilization;
  if (m.phase === 'moves') return state.stacks.filter((s) => lateMoveSites(state, s.id).length > 0);
  if (m.phase === 'gear') return gearTargets(state);
  return [];
}

const mobilizeStep = (m) => `Player ${m.actor}`;

function drawMobilize() {
  const m = state.mobilization;
  mobilizeEl.hidden = !m;
  if (!m) return;
  const levels = mobilizationLevels(state, m.actor);
  const buttons = [];
  let text;
  if (m.phase === 'place') {
    if (placeMode === 'recruit' && m.left.recruits <= 0 || placeMode === 'fort' && m.left.forts <= 0) placeMode = 'men';
    text = `Mobilization, round ${m.round + 1}: ${mobilizeStep(m)} places ${m.left.men} more men chips (a stack holds at most ${levels.height}; shift-click fills a hex). ` +
      `Own soil in supply and outside enemy zones only, on or next to one of your settlements, and not touching the border.` +
      `${levels.recruits ? ` Willingness: ${m.left.recruits} recruit(s) on empty home towns, on top of the round.` : ''}` +
      `${levels.forts ? ` Defence: ${m.left.forts} fort chip(s), on or next to a settlement.` : ''}`;
    const mode = (id, label, on, off) => `<button data-mmode="${id}" class="${placeMode === id ? 'on' : ''}" ${off ? 'disabled' : ''}>${label}</button> `;
    buttons.push(mode('men', `Men (${m.left.men})`, true, false));
    if (levels.recruits) buttons.push(mode('recruit', `Recruit (${m.left.recruits})`, true, m.left.recruits <= 0 || musterSites(state).length === 0));
    if (levels.forts) buttons.push(mode('fort', `Fort (${m.left.forts})`, true, m.left.forts <= 0));
    buttons.push(`<button data-mact="done">Done placing</button>`);
  } else if (m.phase === 'between') {
    text = `Round ${m.round + 1} placed. Either player may end mobilization now (unplaced chips of both are forfeited and the caller moves first), or the next round begins. The last round (${roundMen(state, Infinity)} men) repeats until someone ends it.`;
    buttons.push(`<button data-mact="next">Next round (${roundMen(state, m.round + 1)} men)</button> `);
    for (const p of ['A', 'B']) buttons.push(`<button data-mact="call-${p}">Player ${p} ends mobilization</button> `);
  } else if (m.phase === 'moves') {
    text = `${mobilizeStep(m)} (Logistics ${levels.moves}): move up to ${m.left.moves} more stack(s) anywhere in your zone, the front line included. Click a stack, then an empty highlighted hex.`;
    buttons.push(`<button data-mact="finish">Done moving</button>`);
  } else {
    text = `${mobilizeStep(m)} (Offensive ${levels.gear}): place ${m.left.gear} more gear chip(s). Click a highlighted stack.`;
    buttons.push(`<button data-mact="finish">Done with gear</button>`);
  }
  $('mobilize-text').textContent = text;
  $('mobilize-buttons').innerHTML = buttons.join('');
}

function targetsFor(id) {
  if (state.active?.kind === 'defend' && state.active.mode === 'shell' && !state.pending) {
    return { hexes: [], enemies: id ? shellTargets(state, id) : [], friends: [] };
  }
  if (state.active?.kind === 'attack' && !state.pending && attackMode !== 'attack') {
    const pick = attackMode === 'shell' ? shellTargets : legalPrepared;
    return { hexes: [], enemies: id ? pick(state, id) : [], friends: [] };
  }
  if (!id || state.pending) return { hexes: [], enemies: [], friends: [] };
  return {
    hexes: [...legalMoves(state, id), ...legalSplits(state, id)],
    enemies: legalAttacks(state, id),
    friends: legalMerges(state, id),
  };
}

function enemyZone() {
  const zone = new Set();
  if (!$('show-zoc').checked || state.over) return zone;
  for (let row = 0; row < state.rows; row++) {
    for (let col = 0; col < state.cols; col++) {
      if (inEnemyZoc(state, state.current, col, row)) zone.add(`${col},${row}`);
    }
  }
  return zone;
}

function draw() {
  const pending = state.pending;
  const mob = state.mobilization;
  const t = targetsFor(selectedId);
  const mover = state.phase === 'move' && !pending && !state.over && !mob;
  const picks = mob ? new Set(mobilizeStacks().map((s) => s.id)) : null;
  renderBoard(svg, state, {
    selectedId,
    targets: mob ? mobilizeTargets() : pending ? retreatOptions(state) : [...t.hexes, ...recruitSites(state), ...orderRecruitSites(state)],
    farFrom: state.move,
    zoc: mob ? new Set() : enemyZone(),
    supply: $('show-supply').checked && !state.over ? supplyScan(state, state.current).routes : [],
    supplyOwner: state.current,
    front: $('show-front').checked && !state.over,
    movable: new Set(mover ? state.stacks.filter((s) => legalMoves(state, s.id).length > 0).map((s) => s.id) : []),
    enemyTargets: new Set(t.enemies.map((s) => s.id)),
    friendTargets: new Set(t.friends.map((s) => s.id)),
    eligible: picks ?? new Set(eligibleStacks(state).map((s) => s.id)),
    loserId: pending?.loserId,
  });
  turnLabel.textContent = mob
    ? `Mobilization - Player ${state.current}`
    : `Turn ${state.turn} - Player ${state.current} - ${PHASE_NAMES[state.phase]}`;
  turnLabel.className = `owner-${state.current}`;
  endTurnButton.disabled = Boolean(pending) || Boolean(state.over) || Boolean(mob);
  endPhaseButton.disabled = endTurnButton.disabled;
  endPhaseButton.textContent = { cards: 'To strike phase', strike: 'To move phase', move: 'To build phase', build: 'End turn' }[state.phase] ?? 'Next phase';
  drawMobilize();
  drawInfo();
  drawStatus();
  drawOrder();
  drawDecision();
  drawHand();
  drawOver();
  logList.innerHTML = state.log
    .slice(-12)
    .reverse()
    .map((line) => `<li>${line}</li>`)
    .join('');
}

const menText = (n) => `${n} ${n === 1 ? 'man' : 'men'}`;

function canShell() {
  return state.stacks.some((s) => s.owner === state.current && shellTargets(state, s.id).length > 0);
}

function canPrepare() {
  return state.stacks.some((s) => s.owner === state.current && legalPrepared(state, s.id).length > 0);
}

function drawInfo() {
  if (state.mobilization) {
    const stack = selectedId && getStack(state, selectedId);
    infoPanel.textContent = stack
      ? `${stack.id}: ${menText(stack.men)} + ${stack.gear} gear at (${stack.col},${stack.row}).`
      : 'Mobilization: the highlighted hexes are where the current player may act.';
    return;
  }
  const stack = selectedId && getStack(state, selectedId);
  const muster = state.phase === 'build' && state.recruits[state.current] > 0 && !state.over
    ? ` ${state.recruits[state.current]} recruit(s) to muster: click a highlighted empty home town (${recruitSites(state).length} available).` : '';
  if (!stack) {
    infoPanel.textContent = {
      cards: 'Cards phase: play at most one order (a card, a set or an improvisation), or press "To strike phase" to skip.',
      strike: 'Strike phase: assaults, grinds and shelling from where the stacks stand, paid with Offensive points (Defence points can shell too, and keep the rest for trenches). No limit on how many stacks strike.',
      move: `Move phase: every stack may walk ${state.move} hexes (dotted halo); entering an enemy zone is free but ends the walk. Walk onto a friendly stack to merge into it. Logistics points: motorize or split a stack before it walks.`,
      build: `Build phase: trenches, rally, relief and Home Front recruits.${muster || ''} Press "End turn" when done.`,
    }[state.phase];
    return;
  }
  const lines = [
    `${stack.id}: ${stack.men} men chips${state.menPerChip ? ` (~${(stack.men * state.menPerChip).toLocaleString('en-US')} soldiers)` : ''} + ${stack.gear} gear on ${describeTerrain(stack.col, stack.row)} ` +
      `(${stack.col},${stack.row}). Defends at ${strength(state, stack, true)}.` +
      `${stack.halted ? ' Halted in an enemy zone.' : stack.stalled ? ' Stopped on rough or fortified ground.' : stack.moved ? ` Walked ${stack.moved} hex(es) this turn.` : ''}` +
      `${stack.motor ? ` Motorized: click any highlighted hex, up to ${2 * state.move} hexes away (darker hexes lie beyond the first ${state.move}).` : ''}` +
      `${isCutOff(state, stack) ? ' OUT OF SUPPLY: no route of up to ' + state.supplyRange + ' hexes to a depot or a supplied stack. It can do nothing but walk back into supply, and it bleeds a gear chip, then a man, every turn.' : ''}`,
  ];
  if (state.active?.kind === 'attack') {
    const prepared = legalPrepared(state, stack.id);
    for (const target of legalAttacks(state, stack.id)) {
      const info = assaultInfo(state, stack, target);
      lines.push(info.wins
        ? `Assault ${target.id}: ${info.attackStrength} vs ${info.defenseStrength}. You lose ${menText(info.cost)}` +
          `${prepared.some((t) => t.id === target.id) ? ` (prepared: ${state.active.preparedCost} points, ${menText(info.cost - PREPARED_SAVING)})` : ''}, ` +
          `it must retreat (or is destroyed if it cannot).`
        : `Grind ${target.id}: ${info.attackStrength} vs ${info.defenseStrength} is no win, so you lose 1 man and nobody moves; the hex loses a trench chip, or if it has none the defender loses 1 man.`);
    }
  }
  infoPanel.innerHTML = lines.map((line) => `<div>${line}</div>`).join('');
}

function doctrineText(owner) {
  const { cards } = state.doctrine[owner];
  return Object.entries(cards)
    .map(([suit, n]) => `${config.symbols[suit]}${n}${n > state.maxLevel ? ` (L${state.maxLevel})` : ''}`)
    .join(' ');
}

function drawStatus() {
  const other = state.current === 'A' ? 'B' : 'A';
  statusLine.textContent =
    `Doctrine ${state.current}: ${doctrineText(state.current)} | Doctrine ${other}: ${doctrineText(other)} | Plays this turn: ${state.played}/1 | ` +
    `Deck: ${state.decks[state.current].length} | ` +
    `Player ${other} holds ${state.hands[other].length} cards | ` +
    `Men lost A ${state.casualties.A}, B ${state.casualties.B} | ` +
    `Ruined towns: A ${ruinedCount('A')}, B ${ruinedCount('B')}`;
  drawMeter();
}

const ruinedCount = (owner) => state.towns.filter((t) => t.home === owner && isRuined(state, t.col, t.row)).length;

// The tug of war: one cell per point between the two walls; the marker sits where A's score less B's puts it, and
// ruined towns turn the cells behind a nation's wall into wall.
function drawMeter() {
  const margin = state.surrender.margin;
  const wall = { A: wallOf(state, 'A'), B: wallOf(state, 'B') };
  const lead = -deficit(state, 'A');
  const mark = Math.max(-margin, Math.min(margin, lead));
  const cells = [];
  for (let v = -margin; v <= margin; v++) {
    const kind = v <= -wall.A ? ' wall wall-A' : v >= wall.B ? ' wall wall-B' : '';
    cells.push(`<i class="cell${kind}${v === mark ? ' mark' : ''}${v === 0 ? ' mid' : ''}"></i>`);
  }
  const text = lead === 0 ? 'level' : `${lead > 0 ? 'A' : 'B'} ahead by ${Math.abs(lead)}`;
  meterEl.innerHTML =
    `<div class="meter-line"><b class="owner-A">A breaks at -${wall.A}</b><span>Tug of war: ${lead > 0 ? '+' : ''}${lead} (${text})</span><b class="owner-B">B breaks at +${wall.B}</b></div>` +
    `<div class="meter-track">${cells.join('')}</div>`;
}

function drawOrder() {
  const active = state.active;
  orderPanel.hidden = !active;
  modesEl.hidden = true;
  if (!active) {
    attackMode = 'attack';
    return;
  }
  if (active.kind !== 'attack' || attackMode === 'shell' && !canShell() || attackMode === 'prepared' && !canPrepare()) attackMode = 'attack';
  const pool = Boolean(active.menu);
  const here = Object.entries(active.menu ?? {}).filter(([mode]) => modePhase(mode) === state.phase);
  const left = ` (${active.points} points left)`;
  const key = pool && active.mode ? `${active.kind}:${active.mode}` : active.kind;
  orderText.textContent = state.phase === 'cards'
    ? `${active.name}${left}: banked for the ${[...new Set(Object.keys(active.menu ?? { x: 0 }).map(modePhase))].join(' / ') || 'strike'} phase.`
    : `${active.name}${left}: ${INSTRUCTIONS[key] ?? INSTRUCTIONS[active.kind]}`;
  if (pool && here.length && here.length > 1) {
    modesEl.hidden = false;
    modesEl.innerHTML = here.map(([mode, cost]) =>
      `<button data-mode="${mode}" class="${mode === active.mode ? 'on' : ''}" ${active.points < cost ? 'disabled' : ''}>` +
      `${MODE_LABELS[mode]} (${cost})</button>`).join(' ');
  }
  if (active.kind === 'attack' && state.phase === 'strike' && !state.pending && active.points > 0) {
    modesEl.hidden = false;
    modesEl.innerHTML =
      `<button data-attack="attack" class="${attackMode === 'attack' ? 'on' : ''}">Assault / grind</button> ` +
      `<button data-attack="prepared" class="${attackMode === 'prepared' ? 'on' : ''}" ${canPrepare() || attackMode === 'prepared' ? '' : 'disabled'}>` +
      `Prepared assault (${active.preparedCost} points, you lose 1 man)</button> ` +
      `<button data-attack="shell" class="${attackMode === 'shell' ? 'on' : ''}" ${canShell() || attackMode === 'shell' ? '' : 'disabled'}>` +
      `Shell (${active.shellCost} points: a trench chip, or a man if none are left)</button>`;
  }
  endOrderButton.hidden = state.phase !== 'cards';
  endOrderButton.disabled = Boolean(state.pending) || active.acted;
}

function drawDecision() {
  const pending = state.pending;
  decisionPanel.hidden = !pending;
  if (!pending) return;
  const loser = getStack(state, pending.loserId);
  const retreatCost = loser.gear === 0 && loser.men < 2 ? 'free' : `lose ${loser.gear > 0 ? '1 gear' : '1 man'}`;
  decisionText.textContent = `Player ${loser.owner}: ${loser.id} is overpowered. Click a highlighted hex to retreat (${retreatCost}).`;
}

function drawOver() {
  const over = state.over;
  overPanel.hidden = !over;
  if (!over) return;
  $('over-title').textContent = `Player ${over.loser} is defeated - Player ${over.winner} wins`;
  $('over-reason').textContent = over.reason;
  const rows = ['A', 'B']
    .map((p) => `<tr><td>Player ${p}</td><td>${p === 'A' ? over.marker : -over.marker}</td><td>${over.walls[p]}</td></tr>`)
    .join('');
  const doctrines = ['A', 'B']
    .map((p) => `<tr><td>Player ${p}</td><td colspan="2">${doctrineText(p)}</td></tr>`)
    .join('');
  $('over-table').innerHTML =
    `<tr><th></th><th>Behind by</th><th>Wall</th></tr>${rows}` +
    `<tr><th></th><th colspan="2">Doctrine</th></tr>${doctrines}`;
}

function drawHand() {
  const hand = state.hands[state.current];
  handEl.hidden = handTitle.hidden = Boolean(state.mobilization);
  if (state.mobilization) {
    improviseEl.hidden = setEl.hidden = true;
    return;
  }
  const [impA, impB] = improviseUids.map((uid) => hand.find((c) => c.uid === uid));
  const suitName = (card) => state.orders[card?.suit]?.name ?? '';
  const picked = setUids.map((uid) => hand.find((c) => c.uid === uid)).filter(Boolean);
  handTitle.textContent = picked.length
    ? `Player ${state.current}'s hand - building a set of ${suitName(picked[0])} cards: click more of the same suit to add them, a picked card to remove it`
    : impB
      ? `Player ${state.current}'s hand - improvising with two ${suitName(impA)} cards: choose the order to play (click a picked card to cancel)`
      : impA
        ? `Player ${state.current}'s hand - pick a second ${suitName(impA)} card to discard with it (or click the first again to cancel)`
        : `Player ${state.current}'s hand`;
  improviseEl.hidden = !impB;
  setEl.hidden = !picked.length;
  if (picked.length) {
    const info = orderInfo(state, state.current, picked);
    const issue = picked.length < 2 ? 'Pick at least two cards' : setIssue(state, picked);
    setEl.innerHTML =
      `<button data-play-set="1" ${issue ? 'disabled' : ''} title="${issue ?? ''}">Play set of ${picked.length}: ` +
      `${info.def.name}${info.values.points !== undefined ? `, ${info.values.points} points` : ''}</button> ` +
      `<button data-play-set="0">Cancel</button>`;
  }
  if (impB) {
    improviseEl.innerHTML = Object.entries(state.orders).map(([suit, def]) => {
      const issue = improviseIssue(state, impA, impB, suit);
      const { values } = orderInfo(state, state.current, [{ suit, rank: IMPROVISED_RANK }]);
      return `<button data-improvise-suit="${suit}" class="suit-${suit}" ${issue ? 'disabled' : ''} title="${issue ?? ''}">` +
        `${def.symbol} ${def.name} (${values.points} points)</button>`;
    }).join(' ');
  }
  handEl.innerHTML = hand
    .map((card) => {
      const { def, values } = orderInfo(state, state.current, [card]);
      let issue = cardIssue(state, card);
      if (picked.length) {
        issue = picked.some((p) => p.uid === card.uid) ? null : card.suit !== picked[0].suit ? 'Pick a card of the same suit' : null;
      }
      if (impA) {
        const isPicked = card.uid === impA.uid || card.uid === impB?.uid;
        issue = isPicked ? null : impB ? 'Choose the order to play above' : card.suit !== impA.suit ? 'Pick a card of the same suit' : null;
      }
      const picking = picked.length || impA;
      const canPair = !picking && hand.some((c) => c.uid !== card.uid && setIssue(state, [card, c]) === null);
      const mate = hand.find((c) => c.uid !== card.uid && c.suit === card.suit);
      const canImprovise = !picking && mate && Object.keys(state.orders).some((s) => improviseIssue(state, card, mate, s) === null);
      return (
        `<div class="card-wrap">` +
        `<button class="card suit-${card.suit}${setUids.includes(card.uid) || card.uid === impA?.uid || card.uid === impB?.uid ? ' picked' : ''}" data-uid="${card.uid}" ${issue ? 'disabled' : ''} ` +
        `title="${issue ?? 'Play this card'}">` +
        `<span class="card-rank">${rankLabel(card.rank)}<span class="card-pip">${def.symbol}</span></span>` +
        `<span class="card-name">${def.name}</span>` +
        `<span class="card-suit">${values.points} points · L${doctrineLevel(state, state.current, card.suit)}</span>` +
        `<span class="card-text">${cardText(state, state.current, [card])}</span></button>` +
        `<span class="card-actions">` +
        `<button class="pair" data-pair="${card.uid}" ${canPair ? '' : 'disabled'} title="Start a set: play several cards of one suit together">Set</button>` +
        `<button class="improvise" data-improvise="${card.uid}" ${canImprovise ? '' : 'disabled'} ` +
        `title="Discard this and another ${def.name} card to play a rank-2 order of any suit">Improvise</button>` +
        `<button class="discard" data-discard="${card.uid}" ${state.pending || picking ? 'disabled' : ''}>` +
        `Discard</button></span></div>`
      );
    })
    .join('');
}

function attempt(action) {
  try {
    state = action();
  } catch (error) {
    state = { ...state, log: [...state.log, `Not allowed: ${error.message}`] };
  }
  resetPicks();
  draw();
}

function inList(list, col, row) {
  return list.some((h) => h.col === col && h.row === row);
}

function mobilizeClick(event) {
  const m = state.mobilization;
  const stackEl = event.target.closest('[data-stack]');
  const hexEl = event.target.closest('[data-col]');
  if (m.phase === 'gear') {
    if (stackEl) return attempt(() => placeGear(state, stackEl.dataset.stack));
    return;
  }
  if (m.phase === 'moves' && stackEl && !(selectedId && inList(mobilizeTargets(), ...stackHex(stackEl.dataset.stack)))) {
    selectedId = selectedId === stackEl.dataset.stack ? null : stackEl.dataset.stack;
    return draw();
  }
  const at = hexEl ? [Number(hexEl.dataset.col), Number(hexEl.dataset.row)] : stackEl ? stackHex(stackEl.dataset.stack) : null;
  if (!at || !inList(mobilizeTargets(), ...at)) return;
  const [col, row] = at;
  if (m.phase === 'moves') {
    const id = selectedId;
    return attempt(() => lateMove(state, id, col, row));
  }
  if (placeMode === 'recruit') return attempt(() => musterRecruit(state, col, row));
  if (placeMode === 'fort') return attempt(() => placeFort(state, col, row));
  const room = mobilizationLevels(state, m.actor).height - (state.stacks.find((s) => s.col === col && s.row === row)?.men ?? 0);
  attempt(() => placeMen(state, col, row, event.shiftKey ? Math.max(1, Math.min(m.left.men, room)) : 1));
}

const stackHex = (id) => {
  const s = getStack(state, id);
  return [s.col, s.row];
};

mobilizeEl.addEventListener('click', (event) => {
  const mode = event.target.closest('[data-mmode]');
  if (mode) {
    placeMode = mode.dataset.mmode;
    return draw();
  }
  const act = event.target.closest('[data-mact]')?.dataset.mact;
  if (!act) return;
  if (act === 'done') attempt(() => donePlacing(state));
  else if (act === 'next') attempt(() => nextRound(state));
  else if (act === 'finish') attempt(() => finishStep(state));
  else if (act.startsWith('call-')) attempt(() => callEnd(state, act.slice(5)));
});

svg.addEventListener('click', (event) => {
  if (state.mobilization) return mobilizeClick(event);
  if (state.pending) {
    const hexEl = event.target.closest('[data-col]');
    if (hexEl) {
      const col = Number(hexEl.dataset.col);
      const row = Number(hexEl.dataset.row);
      if (inList(retreatOptions(state), col, row)) attempt(() => resolveRetreat(state, col, row));
    }
    return;
  }

  const stackEl = event.target.closest('[data-stack]');
  if (stackEl) {
    const id = stackEl.dataset.stack;
    const t = targetsFor(selectedId);
    if (t.enemies.some((s) => s.id === id)) {
      const from = selectedId;
      if (attackMode === 'shell' || state.active?.kind === 'defend') return attempt(() => shell(state, from, id));
      return attempt(() => attack(state, from, id, attackMode === 'prepared'));
    }
    const canUse = eligibleStacks(state).some((s) => s.id === id);
    const ordering = canUse && isDirectOrder(state) && getStack(state, selectedId)?.motor !== 2;
    if (!ordering && t.friends.some((s) => s.id === id)) return attempt(() => mergeStacks(state, selectedId, id));
    const onto = getStack(state, id);
    if (onto && inList(orderRecruitSites(state), onto.col, onto.row)) return attempt(() => orderRecruit(state, onto.col, onto.row));
    if (canUse && isDirectOrder(state)) {
      const motorizing = state.active?.mode === 'motor';
      attempt(() => applyToStack(state, id));
      if (motorizing && getStack(state, id)?.motor === 2) {
        selectedId = id;
        draw();
      }
      return;
    }
    selectedId = selectedId === id ? null : id;
    draw();
    return;
  }

  const hexEl = event.target.closest('[data-col]');
  if (hexEl && selectedId) {
    const col = Number(hexEl.dataset.col);
    const row = Number(hexEl.dataset.row);
    const id = selectedId;
    if (inList(legalSplits(state, id), col, row)) return attempt(() => splitStack(state, id, col, row));
    if (inList(legalMoves(state, id), col, row)) return attempt(() => moveStack(state, id, col, row));
  }
  const orderSite = hexEl && inList(orderRecruitSites(state), Number(hexEl.dataset.col), Number(hexEl.dataset.row));
  if (orderSite) {
    const col = Number(hexEl.dataset.col);
    const row = Number(hexEl.dataset.row);
    return attempt(() => orderRecruit(state, col, row));
  }
  if (hexEl && inList(recruitSites(state), Number(hexEl.dataset.col), Number(hexEl.dataset.row))) {
    const col = Number(hexEl.dataset.col);
    const row = Number(hexEl.dataset.row);
    return attempt(() => placeRecruit(state, col, row));
  }
  resetPicks();
  draw();
});

handEl.addEventListener('click', (event) => {
  const play = event.target.closest('[data-uid]');
  const pair = event.target.closest('[data-pair]');
  const discard = event.target.closest('[data-discard]');
  const improvising = event.target.closest('[data-improvise]');
  if (improvising && !improvising.disabled) {
    improviseUids = [improvising.dataset.improvise];
    draw();
  } else if (pair && !pair.disabled) {
    setUids = [pair.dataset.pair];
    draw();
  } else if (play && !play.disabled && improviseUids.length) {
    const uid = play.dataset.uid;
    improviseUids = improviseUids.includes(uid) ? [] : [...improviseUids, uid];
    draw();
  } else if (play && !play.disabled && setUids.length) {
    const uid = play.dataset.uid;
    setUids = setUids.includes(uid) ? setUids.filter((u) => u !== uid) : [...setUids, uid];
    draw();
  } else if (play && !play.disabled) attempt(() => playCard(state, play.dataset.uid));
  else if (discard && !discard.disabled) attempt(() => discardCard(state, discard.dataset.discard));
});

setEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-play-set]');
  if (!button || button.disabled) return;
  const uids = [...setUids];
  if (button.dataset.playSet === '1') attempt(() => playCard(state, ...uids));
  else {
    setUids = [];
    draw();
  }
});

modesEl.addEventListener('click', (event) => {
  const attackButton = event.target.closest('[data-attack]');
  if (attackButton) {
    if (!attackButton.disabled) {
      attackMode = attackButton.dataset.attack;
      draw();
    }
    return;
  }
  const button = event.target.closest('[data-mode]');
  if (!button || button.disabled) return;
  const mode = button.dataset.mode;
  attempt(() => {
    const next = chooseMode(state, mode);
    return needsTarget(mode) ? next : applyPool(next, mode);
  });
});
$('show-zoc').addEventListener('change', draw);
$('show-front').addEventListener('change', draw);
$('show-supply').addEventListener('change', draw);
$('tuning').addEventListener('change', (event) => {
  const input = event.target.closest('[data-tune]');
  if (!input) return;
  const name = input.dataset.tune;
  const value = Math.max(0, Math.min(99, Math.round(Number(input.value))));
  if (!Number.isFinite(value)) return;
  config.surrender[name] = value;
  localStorage.setItem(TUNING_KEY, JSON.stringify(Object.fromEntries(TUNABLE.map((n) => [n, config.surrender[n]]))));
  state = { ...state, surrender: { ...state.surrender, [name]: value } };
  drawNetTable();
  draw();
});
improviseEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-improvise-suit]');
  if (button && !button.disabled) {
    const [a, b] = improviseUids;
    attempt(() => improvise(state, a, b, button.dataset.improviseSuit));
  }
});
endOrderButton.addEventListener('click', () => attempt(() => endOrder(state)));
endTurnButton.addEventListener('click', () => attempt(() => endTurn(state)));
endPhaseButton.addEventListener('click', () => attempt(() => endPhase(state)));
$('over-new').addEventListener('click', () => newGame());
$('new-game').addEventListener('click', () => newGame());
$('custom-game').addEventListener('click', () => newGame(true));
$('copy-board').addEventListener('click', async () => {
  const button = $('copy-board');
  const json = JSON.stringify(state, (_, v) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v), 1);
  let label = 'Copied!';
  try {
    await navigator.clipboard.writeText(json);
  } catch {
    const area = document.createElement('textarea');
    area.value = json;
    document.body.append(area);
    area.select();
    label = document.execCommand('copy') ? 'Copied!' : 'Copy failed';
    area.remove();
  }
  button.textContent = label;
  setTimeout(() => { button.textContent = 'Copy board'; }, 1500);
});

start();

