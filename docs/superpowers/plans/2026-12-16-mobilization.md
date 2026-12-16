# Mobilization Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Players place their armies alternately in a mobilization phase before the war, with one placement feature per doctrine (design.txt M24).

**Architecture:** `beginMobilization(state)` turns a created game into a placement game (stacks cleared, `state.mobilization` set); the 1914 preset stays the default of `createGame`, so existing tests and `tools/simulate.mjs` are untouched. Every placement action is a pure `state -> state` function in `js/engine.js`; legal hexes come from one `placementZone` helper (own territory, in supply, outside enemy zones). The UI adds a panel and a "Place armies" header checkbox.

**Tech Stack:** plain ES modules, `node --test`.

**Spec:** `design.txt` section M24.

## Global Constraints

- 30 men chips per side, rounds `[10, 8, 6, 4, 2]` (`mobilization.rounds` in `data/cards.json`).
- Stack cap while placing: 4 + Offensive level (`aggressive`). The cap applies only in mobilization.
- Per round and per level: Defensive = forts (2 permanent chips each), Willingness = extra 1-man stacks on empty home towns (on top of the 30).
- Higher Logistics (`reorganizational`) level places last in a round; a tie alternates, round 1 decided by seed.
- The end may be called only between rounds; unplaced chips of both are forfeited; the caller moves first in the war. After the last round the end is called for the player who placed FIRST in that round (my call, to note in design).
- After the call: Logistics moves (non-caller, then caller), then Offensive gear (non-caller, then caller).
- Forts: strippable by grind/shell only when a defender stands there; survive the empty-hex trim; outside the per-hex trench limit.

## Review Focus

- Two end calls in the same round: only the first is accepted (state leaves `between`).
- A placement that cuts an own or enemy stack off from supply is rejected.
- Level 0 doctrines skip their step (no empty "0 moves" screen).
- Unplaced chips with no legal hex must not deadlock `donePlacing`.
- Starting the war with `endTurn`, hands and recruits behaves as in a normal game.

---

### Task 1: Engine

**Files:** Modify `js/engine.js`, `data/cards.json`; Create `test/mobilization.test.js`.

**Interfaces:**
- Produces: `beginMobilization(state): state`, `mobilizationLevels(state, owner): {height, forts, recruits, moves, gear}`, `placementZone(state, owner, ignoreId?): Set<string>`, `placeSites(state)`, `placeMen(state, col, row, count?)`, `musterSites(state)`, `musterRecruit(state, col, row)`, `fortSites(state)`, `placeFort(state, col, row)`, `donePlacing(state)`, `nextRound(state)`, `callEnd(state, owner)`, `lateMoveSites(state, id)`, `lateMove(state, id, col, row)`, `gearTargets(state)`, `placeGear(state, id)`, `finishStep(state)`.
- State: `state.mobilization = {phase: 'place'|'between'|'moves'|'gear', round, order, placer, left: {men, recruits, forts, moves, gear}, caller, queue, moved}`; `state.forts: {hexKey: chips}`.

- [ ] Write failing tests (real map and config): order by Logistics and tie alternation; zone rules (territory, supply, enemy zone); cap 4 + level; quota and `donePlacing`; forts survive the trim after the war starts and do not count against the trench limit; recruits only on empty home towns; `callEnd` only between rounds and forfeits; move/gear queues non-caller first and skip level 0; normal play works after the end.
- [ ] Run `npm test`, see them fail.
- [ ] Implement in `js/engine.js`: `state.forts` records the fort part of `state.defense`; `trimTrenches` keeps `max(EMPTY_HEX_TRENCHES, floor + forts)` and clamps forts to the defence left; the trench pool limit compares `defense - forts`. Guard `playIssue`, `endTurn`, `discardCard`, `legalMoves` and `recruitSites` while `state.mobilization` is set.
- [ ] Run `npm test`: all green.

### Task 2: UI

**Files:** Modify `index.html`, `js/main.js`, `js/render.js`, `css/style.css`.

- [ ] Header checkbox "Place armies" (default on) used by `newGame`; panel `#mobilize` with the phase text, chip counters, mode buttons (men, recruit, fort) and the step buttons (Done placing, Next round, Call end A/B, Done).
- [ ] Hand and End turn hidden during mobilization; board clicks place chips (shift-click fills), select a stack for a late move, or add gear.
- [ ] Render fort chips (own class) under men on empty hexes.
- [ ] Verify through a local static server by playing a round.

### Task 3: Docs

- [ ] design.txt M24: mark as built, note the post-last-round call.
