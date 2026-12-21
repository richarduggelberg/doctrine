import {
  callEnd, donePlacing, finishStep, fortSites, gearTargets, mobilizationLevels, musterRecruit, musterSites, nextRound,
  placeFort, placeGear, placeMen, placeSites, stackAt,
} from './engine.js';
import { distance } from './hex.js';

// The standard setup, also the one the bot simulator plays from: tall stacks (and recruits, forts) on the legal
// hexes nearest the enemy capital, Logistics moves skipped, gear on the biggest stacks, and every round placed until
// the end is called automatically. Takes a game in mobilization and returns it with the armies in place.
export function autoMobilize(state) {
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
    } else if (m.phase === 'gear' && m.left.gear > 0 && gearTargets(state).length) {
      state = placeGear(state, gearTargets(state).sort((x, y) => y.men - x.men)[0].id);
    } else state = finishStep(state);
  }
  return state;
}
