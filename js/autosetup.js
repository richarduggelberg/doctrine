import {
  callEnd, donePlacing, finishStep, fortSites, gearTargets, mobilizationLevels, musterRecruit, musterSites, nextRound,
  placeFort, placeGear, placeMen, placeSites, stackAt, territoryOf,
} from './engine.js';
import { distance } from './hex.js';

// A home town this close to enemy soil is exposed, and the standard setup keeps COVER men within a hex of it before
// anything else is stacked up toward the enemy capital.
const EXPOSED = 5;
const COVER = 3;

// The owner's exposed home towns, the ones closest to enemy soil first.
function exposedTowns(state, owner) {
  const enemy = [];
  for (let row = 0; row < state.rows; row++) {
    for (let col = 0; col < state.cols; col++) {
      const side = territoryOf(state, col, row);
      if (side && side !== owner) enemy.push({ col, row });
    }
  }
  return state.towns
    .filter((t) => t.home === owner)
    .map((t) => ({ town: t, gap: Math.min(...enemy.map((h) => distance(h, t))) }))
    .filter((t) => t.gap <= EXPOSED)
    .sort((a, b) => a.gap - b.gap)
    .map((t) => t.town);
}

// The next men to put on an exposed town that is short of cover: a legal site on or beside it, and how many men.
function coverOrder(state, sites, exposed, closer) {
  const left = state.mobilization.left.men;
  for (const town of exposed) {
    const covered = state.stacks
      .filter((s) => s.owner === state.mobilization.actor && distance(s, town) <= 1)
      .reduce((sum, s) => sum + s.men, 0);
    if (covered >= COVER) continue;
    const site = sites.filter((h) => distance(h, town) <= 1).sort((a, b) => distance(a, town) - distance(b, town) || closer(a, b))[0];
    if (site) return { site, count: Math.min(COVER - covered, left) };
  }
  return null;
}

// The standard setup, also the one the bot simulator plays from: the exposed home towns covered first, then tall
// stacks (and recruits, forts) on the legal hexes nearest the enemy capital, Logistics moves skipped, gear on the
// biggest stacks, and every round placed until the end is called automatically. Takes a game in mobilization and
// returns it with the armies in place.
export function autoMobilize(state) {
  const towardEnemy = (s) => {
    const cap = s.capitals[s.mobilization.actor === 'A' ? 'B' : 'A'];
    return (a, b) => distance(a, cap) - distance(b, cap);
  };
  const exposed = {};
  while (state.mobilization) {
    const m = state.mobilization;
    const closer = towardEnemy(state);
    exposed[m.actor] ??= exposedTowns(state, m.actor);
    if (m.phase === 'place') {
      const recruit = musterSites(state).sort(closer)[0];
      const fort = fortSites(state).sort(closer)[0];
      const sites = placeSites(state).sort(closer);
      const cover = m.left.men > 0 ? coverOrder(state, sites, exposed[m.actor], closer) : null;
      if (recruit && m.left.recruits > 0) state = musterRecruit(state, recruit.col, recruit.row);
      else if (fort && m.left.forts > 0) state = placeFort(state, fort.col, fort.row);
      else if (cover) state = placeMen(state, cover.site.col, cover.site.row, cover.count);
      else if (sites[0] && m.left.men > 0) {
        const site = sites[0];
        const room = mobilizationLevels(state, m.actor).height - (stackAt(state, site.col, site.row)?.men ?? 0);
        state = placeMen(state, site.col, site.row, Math.min(room, m.left.men));
      } else state = donePlacing(state);
    } else if (m.phase === 'between') {
      state = m.round + 1 >= state.mobilizationRules.rounds.length ? callEnd(state, m.order[0]) : nextRound(state);
    } else if (m.phase === 'gear' && m.left.gear > 0 && gearTargets(state).length) {
      state = placeGear(state, gearTargets(state).sort((x, y) => y.men - x.men)[0].id);
    } else state = finishStep(state);
  }
  return state;
}
