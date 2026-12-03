# Fable QA sweep ledger (0.14.0 on staging c8a29e66, 2026-11-13)

Four Fable lanes, read-only (user: "Full sweep, 4 lanes"). Each lane's findings are recorded as reported; CONFIRMED means
proved by a scratch test or precise trace. Fixes follow the normal flow; design questions go to the user.

## Lane 3: expeditions, ground ops, relics, completion

Critical: none.
Important:
- I1 CONFIRMED: Recall/Resume re-pays scan event rewards (expedition.ts ~2947 heldBodies resets an unfinished body's
  scan; ~2977 openResumedWindow; ~2225 rollStepBoundary). Seed 0x1001: a won ship battle's salvage paid on three runs.
  Unbounded loop. Fix: keep the cut-short body's rolled boundaries or paid event ids on HeldSystem; skip them on resume.
- I2 CONFIRMED: a system's identity is not stable (expedition.ts ~728 tierCandidateSystems, ~610 generateBodies seeded
  by slot; completion.ts ~205/~219 key on systemId + body index). A real star's bodies differ per visit, so "Visited
  N%" can be false and a new planet at 100% pays 0 rolls. 104 of 1,197 Tier I slots were real stars. Fix: seed a real
  star's bodies from its id, or key records by system + seed. (User question 1.)
- I3 CONFIRMED: instant recall rerolls the candidate list for free (expedition.ts ~1614, ~3066); contradicts Help. (User
  question 2.)
Minor:
- M1 CONFIRMED: anomaly haul repeats on a held candidate (expedition.ts ~2433; HeldSystem candidate lacks the flag).
- M2 CONFIRMED: claim log overstates deposits at a full warehouse (expedition.ts ~2641 vs App.svelte ~6626).
- M3 SUSPECTED: unbounded growth (systemRecords, culture planets lists; systemRows recomputed every state change).
QA-list gaps: 14 lines (in the lane report: recall/resume reward checks, real-star revisit, instant recall, two
explorers on one held system, abandon while flying home, short-reach resume, skip-all body bonus, warehouse cap log,
medical bay at claim, Lab III lanes, short-range relic, migrated in-flight save, offline across recall).
User questions: (1) real stars the same system every visit? (2) recall-to-reroll acceptable? (3) planet bonus for
planets finished by skips alone or with no objectives (Tier VII scan-and-skip farms 3 to 5 Augmented+ blanks)?
(4) expedition hauls over the warehouse cap discarded while Field Kits come home over cap: same rule? (5) recalling
every run keeps the training run forever: acceptable? (6) boarders take 10% of found credits: still wanted?

## Lane 1: economy and crafting

Critical: none (Overtime determinism and mid-Overtime save round trips held).
Important:
- I1 CONFIRMED: ice to canister to Sell pays about 60x the planned early income (model.ts ~10641 ice 4 cr, ~10655
  Deuterium Canister 450 cr, ~10493 10 ice -> 1 canister in 20 ticks, ~540 Cometary Ice Harvest at level 1). One
  freighter cycle -> 6 canisters -> 2,700 cr; ~55,000 to 60,000 cr per ship-hour vs 700 to 1,100 planned. The credit
  measurement did not model this source. (User question 1.)
- I2 CONFIRMED: salvage refund has no ceiling; late Museum bonuses push the fraction to 0.93 to 1.16, so build then
  salvage is profitable (salvage.ts ~835-838, ~446-452, ~208). Fix: a bounded curve like effectiveHazardResist.
  (User question 2.)
- I3 CONFIRMED: a free lane never joins a running order; no production code creates a CraftOrder
  (tick.ts ~10138 joinFreeLanesToRunningOrders, ~10466 startLine). Present since 0.13.4. (User question 3.)
Minor:
- M1 CONFIRMED: Overtime sells a step that saves no whole tick (processSpeed.ts ~160; jobOvertimeDisplay.ts ~129).
- M2 CONFIRMED: Warehouse rungs 5 to 7 (and T2 rung 5) cost 12000000.000000002, unbuyable with exactly the listed ore.
- M3 CONFIRMED: Refining Help "each upgrade unlocks another line" is false (lines 1, 2, 3, 3; level 4 is speed).
- M4 SUSPECTED: lifetime refined stat ignores the Refiner's extra batch (tick.ts ~12944 vs ~12961).
- M5 SUSPECTED: secondary loot discarded silently at cap (addToInventory clamps; Storage Help says producers pause).
- M6 SUSPECTED: over-cap deposits (salvage refunds, returned kits) trimmed on next load (clampInventoryToCaps).
- M7 SUSPECTED: Sell can sell stock a queued order reserved (quartermaster.ts ~793 canSell checks total, not Free).
QA-list gaps: 12 lines (canister sell math, ice economy, two-line refine order, Overtime last seconds, Overtime then
close, salvage refund ceiling, Warehouse exact ore, storage at cap, research queue, Fuel Depot range, telescope card,
Purchase refusals).
User questions: (1) canister prices vs 4 cr ice: retune now, stop selling craftable canisters, or 0.16.0? (2) salvage
recovery ceiling below 100%? (3) lane join: wire for 0.14.0 or log as known? (4) Sell respects reservations? (5)
over-cap deposits: keep (never trim) or refuse/hold at the source?

## Lane 4: combat, patrols, gear wear, Overtime

Critical: none (save/reload mid-run, replay == live over 101 cycles, Overtime in pauses all clean).
Important:
- I1 CONFIRMED (measured): veteran Repeat patrols spend most time paused to repair (tick.ts ~4285-4291 waits for every
  combat piece to reach full; gearWear.ts ~127-132 battle rows [PROVISIONAL], ~148 home rate 40). 30,000 s Repeat
  Sweep, Balanced, torpedoes on: destroyer 91% paused, carrier 92%, battleship 73%. Design consequence. (User q1.)
- I2 CONFIRMED: a first patrol left on Repeat farms floor-strength enemies forever (tick.ts ~3950; runDifficulty.ts
  nextPatrolCycleDifficulty). Fresh save, 20,000 s: 595 routes, 30,439 cr, captain level 14, ramp still 0. (User q2.)
- I3 CONFIRMED: enemy torpedoes make the "any warship can win" Sweep losable (helpTopics.ts ~1181; combatRules.ts ~114):
  veteran destroyer lost 3 of 4 seeds, carrier 1 of 4; 0 of 16 with torpedoes off. (User q4.)
Minor:
- M4 CONFIRMED (not player-visible): chunked calls break byte parity when a patrol ends in defeat mid-call
  (gearWearEngine.ts ~1025-1075 trackGearRepairJobs; hull repair auto-start known-legacy tick.ts ~5902-5918).
  Production steps 1 s, so real offline equals live. Add a parity test for a mid-call defeat.
- M5 CONFIRMED outcomes: Aggressive and Balanced fight identically on Standard-Issue warships (resolveBattle.ts ~545-559
  stanceHoldDistance; cause suspected: kits' firepower at short reach). The release QA line about stance logs will fail
  for that pair. (User q5.)
- M6 CONFIRMED: a paused-patrol Overtime step costs 1 cr more than docked (491 vs 490; processSpeed.ts ~251 prices the
  pause incl. the one-tick margin from tick.ts ~4290); the patrol idles one tick after gear is full.
- M7 CONFIRMED: Combat Patrols Help never mentions the Repeat repair pause.
- M8 CONFIRMED diff, cause unknown (crew lane): a carrier's complement buckets differ by chunking during Repeat (from
  5,000 s); destroyer and battleship clean.
QA-list gaps: 9 lines (paused share on Repeat, training patrol on Repeat, Repeat until defeat, Overtime then Repeat
pause length, pause vs docked price, Aggressive vs Balanced logs, close after defeat, carrier buckets offline, Help).
User questions: (1) 73 to 92% paused share intended? (resume when the projection no longer breaks, retune wear rows,
or 0.16.0) (2) should a Repeat run that began as training, or at any ramp step, ever climb or scale loot? (3) should
Repeat fly a cycle whose pristine projection is a defeat? (4) fix the "any warship can win" text now or tune the
chance? (5) should Aggressive and Balanced be guaranteed to differ on default kits?

## Lane 2: crew, complement, refugees

Critical:
- C1 CONFIRMED (measured), RELEASE BLOCKER: a production 0.13.x (v54) save freezes on its first 0.14.0 tick and
  floods crew. save.ts ~2326 (migration 54 sets lastTransportWindow ?? 0; nothing later updates it); crewOverlay.ts
  ~1348 crewTransportsDue; transports.ts deliverDueTransports copies the pool per window (quadratic). Prod advances
  gameTimeSeconds, so the first economyTick delivers every window since the save began: 30 days = 3.7 s and 17,250
  crew; 180 days = 64.6 s and 103,650 crew (+531 KB); 365 days = 167 s and 210,210 crew (+768 KB). Fix: on a save
  migrating from below v55 stamp lastTransportWindow = transportWindowIndex(gameTimeSeconds) (or a bounded welcome
  backlog: user's call), and make deliverDueTransports build one batch map instead of copying per window.
Important:
- I1 CONFIRMED: the Mentor / Legendary Captain lift on an Earth-born officer's Crew Effectiveness is displayed but does
  nothing (crewOverlay.ts ~512-526 officerEffectivenessRacials uses bridgeOfficerMultiplier only; the display uses
  officerOutputMultiplier incl. captainOfficerOutputMult). Fix: use officerOutputMultiplier there.
- I2 CONFIRMED by trace: a waiting echo refugee can leave on a Refugee Relocation and is gone for the save (Help says
  so; no user answer found). (User question.)
Minor:
- M1 SUSPECTED: very old saves keep thousands of reserve groups in localStorage (reserve unbounded by design).
- M2 SUSPECTED doc drift: Recruiter is a flat +1 (best captain) in code; a CP-19 plan line says D23 curve. (User q.)
Clean: crew conservation fuzz 12 seeds x 500 mixed actions (nothing lost or duplicated, caps respected, save round trip
byte-equal); lane UI text rules.
QA-list gaps: 10 lines (load a real PRODUCTION save, export size, Mentor on Earth-born, Crew Effectiveness acts, echo
on relocation, notable cap, roster apply pool then reserve, retire pinned XO, 375 reserve with 100+ groups, 4-day
offline crew math).
User questions: (1) waiting echo exempt from Refugee Relocation? (2) prod saves on first 0.14.0 load: transports from
"now", or a bounded welcome backlog? (3) Recruiter flat +1 final?

## USER ANSWERS (2026-11-13/14) on the sweep's design questions

- Prod save crew backlog (C1): "A welcome batch to fill the fleet (Recommended)": enough transports to fill every open
  berth once, then normal transports from the update on. The freeze is fixed regardless.
- Canisters (lane 1 I1): "Price near input value (Recommended)": canister sell price close to its ice value plus a
  small refining margin.
- Salvage ceiling (lane 1 I2): "Curve below 100% (Recommended)": diminishing curve approaching but never reaching 100%.
- Repeat repair pause share (lane 4 I1): "Resume when safe (Recommended)": resume as soon as the next cycle's
  projection no longer breaks gear, not at full.
- Training patrol on Repeat (lane 4 I2): "Climb every N routes (Recommended)".
- Instant recall reroll (lane 3 I3): "Recalled launch keeps the list (Recommended)". (Lane 3 I1 re-pay fixed regardless.)
- Real stars (lane 3 I2): "Same system every visit (Recommended)": bodies seeded from the star.
- Sweep vs torpedoes (lane 4 I3): "Fix the Help text (Recommended)"; tune in 0.16.0.
- Doomed Repeat cycle (lane 4 q3): "Stop and explain (Recommended)".
- Skip farming the planet roll (lane 3 q3): "Roll needs a real objective (Recommended)": skips still count for the %.
- Over cap (lane 1 q5, lane 3 q4): "Never discard (Recommended)": deliveries may sit over the cap, nothing trimmed on
  load, logs show what landed.
- Echo on relocation (lane 2 q1): "Exempt echoes (Recommended)".
- Lane join (lane 1 I3, 2026-11-15): "Wire it in 0.14.0 (Recommended)": a free lane joins the running order.
- Sell vs reservations (lane 1 M7): "Sell only free stock (Recommended)".
- Recruiter (lane 2 M2): "Keep flat +1 (Recommended)": fix the CP-19 plan line, no curve.
- Aggressive vs Balanced (lane 4 M5): "Log for 0.16.0 (Recommended)": fix the QA line; Help says the difference shows
  with longer-reach gear.
- Boarders (lane 3 q6): "Keep 10% (Recommended)".
- Recall keeps the training run (lane 3 q5): "Acceptable (Recommended)".
- Ships roster sort, view, search (R6-3): "Remember them (Recommended)": persist across reloads like favorites.
- Offline catch-up on phones: "Measure first (Recommended)": time a 4-day catch-up under phone-speed CPU throttling
  (plus a real phone by the user or Codex), then bring numbers and options.
- Minigame scale (2026-11-14): cut the top to e1,000, LOGGED FOR 0.16.0 (roadmap doc section).
- 2026-11-14 user report: staging "Completely unresponsive" (screenshot: Command Home on phone, Fleet Prestige 2
  achievement just shown). Prime suspect: C1.

## Automated QA run (2026-11-14): FAILs

Two automated runs over the full QA sheet (docs/qa/2026-11-14-0140-full-qa.html) on feat/crew-0.14.0 @ c2232ad5.
Part A (202 checks): 114 PASS, 4 FAIL, 62 NEEDS_HUMAN, 22 KNOWN_ISSUE (every KNOWN_ISSUE is a ledger item above with no
src fix since the ledger). Part B (92 checks): 75 PASS, 6 FAIL, 11 NEEDS_HUMAN. Every result is badged on its row in the
sheet. Row ids are section plus 1-based row number. Line numbers are approximate (taken at c2232ad5).

Part A (0.14.0 changes):

- A1-2, welcome batch fills totals but not ships. Total crew equals berths (8,340 / 8,340), yet explorers sit half
  empty (Eir 291/900, Aurora 351/750, Orion 555/750; late freighters and prospectors 20/30 and 20/50) and the Homeworld
  reserve holds about 1,316 (browser) to 1,760 (engine) crew, thousands not tens, with 0 Science. After 4 more days:
  7,494 / 8,340 seated. Repro: migrate a v54 save (365 d, 25 ships) and tick 3600 (scratch a1.qa.test.ts and
  a1b.qa.test.ts), or import it in the browser and open the Eir and Aurora Complement and the Crew Pool. Cause:
  welcomeTransportCount (src/lib/game/transports.ts ~159, used at crewOverlay.ts ~1374-1380) sizes the welcome by
  TOTAL berths, but transports roll random divisions and ranks; the per-division and per-rank caps
  (commandStructure.ts remainingCapacityForSignature) reject the mismatch and the surplus is swept to the reserve.
- A4-26, retiring a captain leaves the consumed XO pinned in a saved roster. After retireCaptain,
  seatAssignments still reads {executive: "officer-xo"} while officers is empty, also after save and reload. Repro
  (scratch gaps.qa.test.ts): assignSeat(roster, executive, XO), then retireCaptain. Cause: captainRetirement.ts consumes
  the XO via fireOfficer (seniorStaff.ts ~652), which filters state.officers only and never scrubs
  personnelRosters[].seatAssignments; the roster panel select (PersonnelRostersPanel.svelte ~470) is then bound to an
  id with no option.
- A2-7, the Personnel Rosters facility card uses an emoji glyph. The 375 layout itself holds (no sideways scroll on any
  fresh-save tab). Repro: Facilities tab, the Personnel Rosters card. Cause: src/App.svelte ~11628
  fpane("personnelRosters", emoji, ...), new in 0.14.0; needs an SVG icon in icons.ts.
- A0-1, About still reads "Version 0.13.11.3". Expected until the release wiring bumps APP_VERSION
  (src/lib/patchNotes.ts:18). Repro: System window, About, on the 0.14.0 build.

Part B (regression):

- R2-1, Home's time left for refines and crafts ignores time already spent. Repro: Refine x100 Polysilicate Wafer at
  1x; the Home row reads 33:00 for a whole 20 s item while the Refinery console reads 32:52. Cause: craftQueue.ts
  ~511-513 etaTicks = (remaining + 1) * durationTicks ignores the in-flight job's remainingTicks, so the Home ETA
  overstates and steps per item.
- R3-1, locked captain slots lack their requirements. Repro: fresh save, Crew, Captain Roster: slots 2 to 4 read only
  "Locked / Recruit via Homeworld Talents -> Fleet Logistics"; no Fleet Admiral level or talent cost shown. Code:
  App.svelte ~18030-18031.
- R5-2, no continuous refine order in the UI. Repro: Refinery, Production, configure a line: only Qty (batch) exists.
  App.svelte ~8933-8934 notes continuous is engine-supported but not surfaced. Confirm-first, live status and Cancel
  worked.
- R6-3, Ships roster sort, view and search reset on reload. Repro: sort Name and By class, reload: sort reverts to
  Attention, the filter to All, the search clears; only favorites persist. Documented as intentional (App.svelte
  ~2089-2094 marks these non-persisted), so this is a sheet versus design call.
- R8-6, While You Were Away has no auto-salvage section. The engine runs auto-salvage offline (salvage.test ~4338
  parity), but OfflineSummary (offlineSummary.ts ~92-105) carries only missions, credits, XP, materials, repairs and
  relics. Repro: Debug +1h, the recap lists nothing taken.
- R11-4, While You Were Away has no section for queued orders that started or upgrades that finished. The engine does
  both offline (craftQueue offline parity tests); the recap shows only captain XP and materials (offlineSummary.ts
  ~92-105).

Not counted as FAILs (observations from passing rows):

- Sheet lines that do not match the app: A16-1 the Wiring tab's owned sources on a fresh save are 24 (Ship 16 from
  Standard Issue plus 8 pre-granted facility rung-1 sources: Mission Control, Lab, Fabricator, Telescope, Personnel
  Rosters), while the sheet names only Standard Issue and the complement. R1-4 there is no header currency order
  control (fixed order by design, App.svelte ~2977-2991), and tapping a currency opens a description popover, not a
  numeric breakdown.
- R2-5 Statistics: "Fleet Admiral XP Awarded" equals Captain XP and excludes the Fleet Admiral XP from finite work
  (upgrades, research, crafting): tick.ts ~5637-5638 adds that process XP without a lifetimeStats fold.

## User report 2026-11-15: Faster Than Light band (FIXED, 0c2a4eb7)

Staging on an Android phone (Brave), after the tab sat in the background: a solid magenta vertical band at two
thirds of the screen width (and a matching horizontal one at two thirds height, mostly behind panels). Cause: the
browser reset the canvas context while hidden, dropping the 1.5x pixel-ratio transform; ftlRenderer set it only on
resize, so frames drew into the top-left 1/1.5 of the canvas and streaks that crossed that edge were never faded.
Fix: every frame re-applies the scale; FasterThanLight.svelte re-measures on return to visible and on
`contextrestored`. Regression test fails on the old renderer; a real-browser canvas check after a forced reset
left 0 stuck pixels past two thirds.

## Emoji in shipped UI (found 2026-11-15 from the same screenshot)

The SVG-only rule (icons.ts) is broken in more places than A2-7: ship rows (🚀), the profile portrait (🖼️), every
facility card glyph, empty-state glyphs, lock glyphs (🔒/🔓), captain portraits (🎖️), Equipment tooltip system glyphs,
job-kind glyphs. Most predate the rule. Line-by-line list: docs/qa/2026-11-15-emoji-inventory.txt (comment lines
with ⚠️ are code notes, not UI). User answer (2026-11-16): "All of them in 0.14.0 (Recommended)": every UI emoji becomes an SVG glyph (icons.ts,
reuse where one exists), each reviewed at 16/28/56 px, in this fix round.

## Fix round FR-E (2026-11-16): lanes 3 and 4 (expeditions, completion, patrols)

Fixed: lane 3 I1 (recall/resume never re-pays rolled scan boundaries: HeldSystem.scanStepsRolled), M1 (charted anomaly
kept: HeldSystem.anomalyCharted, Expedition.anomalyMet), I3 (a recall that returns its system to the candidates
restores the list its launch drew), I2 (a real star's bodies are seeded from the star), q3 (the planet roll needs a real
objective). Lane 4 I1 (a repair pause ends once the next route is safe), I2 (Repeat climbs one step every 20 routes,
[PROVISIONAL]), q3 (Repeat stops "outmatched" before a route it would lose fully repaired), I3/M5/M7 (Help), M6 (a
pause's Overtime priced like docked), M4 (parity test added). Switches: src/lib/game/fixRoundESwitch.fixture.ts.
Measured (30,000 s veteran Repeat Sweep, 1 s steps, round on vs off): destroyer paused 90% vs 92% (ends "outmatched" at
13,725 s instead of a defeat at 17,052 s), carrier 87% vs 93% (ends "outmatched" at 1,783 s instead of a defeat at
3,501 s), battleship 74% vs 73%. Resuming early means flying worn, so the pauses come back sooner: the paused share
barely moves; the wear rows and home rate decide it (a tuning call).
Not fixed: lane 4 M8. Cause found: it is M4's. The carrier's Repeat run ends mid-call (a defeat before the round, an
"outmatched" stop now), and the passive crew fill (crewOverlay.ts resolveCrew) and the Shipyard repair job start at the
END of the economyTick call, so a call that spans the end fills from a pool holding later transports. Production always
steps one tick per call, so players never see it; a chunk-invariant fix needs the crew engine to fill at the unlock
instant (crew lane, crewOverlay.ts).

## Offline catch-up with Repeat patrols (found 2026-11-16, M8 review then a profiling pass)

Fleet: 11 ships, 5 combat hulls on Repeat Crimson-Reaver Sweep (Standard Issue gear, full crew), 6 idle; production
`tick()` in 1 s steps, desktop Ryzen 9 5900X; phones assumed 3x to 6x slower.
- 0.14.0 (c8793c36): about 1,744 us per step; a 4-day catch-up about 8 to 10 minutes desktop (phones 25 to 60 minutes,
  effectively a hang); about 6 s per hour away. Same freeze class as the 2026-11-14 staging freeze.
- PROD 0.13.11.3 (eaf1fb8): about 112 us per step; a 4-day catch-up about 31 to 48 s desktop, 1.5 to 5 minutes on a
  phone (half that for 2 days). The 0.13.11.3 cap raise (2 to 4 days) doubled the worst case. Prod hot spot: per-step
  `foldedPlayerDefense` -> `shipToCombatant` (21%), `resolveBattle` (19%), `shipDerivedStats` (9%).
- 0.14.0 hot spots: relaunch-only inputs built every step in economyTick's patrol arm (about 69%, crew rollup inside
  each); FR-E projections (about 11%, 86% of battles resolved are projections); per-step cycle setup.
- Exact fixes (byte-identical, no rule change): lazy relaunch inputs (prototype proven: 1,744 -> 494 us), trimmed and
  cached projections, per-cycle setup cache, optional quiet-second fast path. Perf slice building 2026-11-16.
- Non-exact or UX options (user decisions): larger catch-up chunks (7x to 8x cheaper but loot differs with a real rng
  stream); asynchronous catch-up over frames or a worker with a progress bar (identical results by construction; turns
  the freeze into a visible wait on prod and 0.14.0).
- Side finding: on prod, `tick(3600)` with a constant rng does not equal 997 s economyTick chunks (0.14.0 matches).
- Investigator's harness and prototype: C:/Users/berga/AppData/Local/Temp/hl-perf-patrol (scratch, not durable).
- 2026-11-16 status: the exact speedups are MERGED (cf39128c, tag slice/patrol-perf, on staging): lazy relaunch
  inputs, probe-mode projections, per-cycle setup cache, allocation-free movement reads. Five Repeat patrols: about 260
  to 330 us per step (was about 1,800 to 2,300); a real 4-day catch-up 38 s desktop (was 187 s on unoptimized feat;
  prod about 31 to 48 s). Phones still minutes in the worst case: async catch-up (user question 13) and the remaining
  FR-E safe-repair search cost (about 26%, a design change) are open. Parity pinned against base c4c1d89c hashes.

## USER ANSWERS (2026-11-17) on the fix-round questions

- Q13 prod catch-up freeze: "Both". Hotfix prod (0.13.11.4, hotfix branch off main) with (a) the exact per-cycle
  setup cache and (b) an asynchronous catch-up with a progress bar (identical results). (b) also goes into 0.14.0.
- Q14 bigger catch-up steps: "No, keep exact". Offline equals live, byte for byte.
- Q12 mission secondary finds past the cap: "Stop at the cap". A capped secondary find does not land (matches Help).
- Q6 Overtime during a repair pause: "Price the actual pause". Overtime costs only the pause's remaining repair.
- Q7 lane join Cancel: "Release only that lane". Cancel on a helper lane frees that lane; the order continues in its
  own lane. Cancel on the order's own lane still stops the whole order.
- Q8 never discard: "Keep it wide" (all deposits, craft output and grants included).
- Q9 welcome batch leftovers: "OK, keep in reserve".
- Q10 Sell Free excludes queued salvage units: "Keep, align tooltip" (Warehouse tooltip says the same).
- Q1 repair pause share: "In 0.16.0 balancing".
- Q2 climb every 20 routes: "Keep 20, tune in 0.16.0" (stays [PROVISIONAL]).
- Q3 catalog-named systems: "Yes, same every visit".
- Q4 outmatched stop scope: "Second route on".
- Q11 placeholders (canister 50 cr / margin 1.25, salvage knee 0.5): "Keep, tune in 0.16.0".
- Q5 carrier crew count: done earlier (merged).
- Q15 outmatched stop pace (2026-12-03): "Keep it, tune in 0.16.0". Repeat patrols that stop "outmatched" (3 of 5 in
  the Standard-Issue fixture within 30 h) are working as designed; the pace (climb every 20 routes, wear, gear) is a
  0.16.0 balancing item. Q16 phone catch-up (2026-12-03): E1, the exact crew-rollup cache (options doc).
- Q17 text symbols (2026-12-03, verbatim): "Symbols like that are fine. I would just prefer to not use emoji and the
  like." Text glyphs (◈ ✦ ☆ ★ ⓘ × chevrons ✕ −) stay as text; the rule is only: no emoji (they become SVG icons).
- Q18 research hidden-count line (2026-12-03): "Make the line a toggle". The "N researched blueprints hidden" note
  becomes a small button that shows them in place (and hides them again); the Settings switch stays as the default.
- Q19 blank cue (2026-12-03): "Count badge on Crafted Blanks". A count of uninspected blanks on Logistics and on the
  Crafted Blanks section, gone once inspected.
- BUILT (2026-12-03): Q16 E1 crew-rollup cache (b4d7c1f9, merged eb273026): about 315 to 273 us a step on the patrol
  perf fixture; 9 new tests incl. a deep-freeze guard and cache on/off whole-state equality; one fresh review found
  nothing significant; its scratch 4-day check (12 crewed ships, 7 patrols, Standard-Issue on) gave equal hashes for
  997 s chunks and for the sliced async tick job vs 1 s steps. Q18 research reveal button + Q19 uninspected blank count
  badge (ced8c27c, merged de21ca96): browser-checked at 375 px on a save with 2 blanks (badge 2, then 1, then gone;
  "Show 6 researched blueprints" / "Hide researched blueprints"; console clean).
  - Observation (not a player path): a SINGLE economyTick(4 days) call did not finish within 55 minutes in the review's
    scratch test (a 1 h single call took about 4 s), so one huge call slows sharply on long spans. Production catch-up
    steps 1 s at a time and no UI path makes one big call (checked 2026-12-03), so players never hit it. Worth a look
    in Fable pass 2 lane 4 (performance as stability) if a future path ever batches.

## User request 2026-11-17: Research screen cleanup

User, verbatim: "One thing we should add in as well. A way to clean up the research screen. It's hard to keep track
of things in there. Either a redesign of how we present it is in order, or at the very least, a search function to
only show the ones we want. A search/filter option."
Facts: the Research Lab's Research tab is one long list of every blueprint, grouped by tier (Away-Team Gear / Implants
shelves inside a tier), researched ones included, each card with recipe, cost and time, state and queue button. The
catalog grew from about 36 blueprints on prod 0.13.11.3 to about 85+ on 0.14.0. Status: brainstorming (scope and
release not decided yet).
User follow-up (2026-11-17): "For now, we can use the search/filter option for research, and I can ask the players if
they'd find another option better to use, like a tech tree similar to our talent trees. I'm starting to lean toward
that a bit." Decision: search/filter now; a research TECH TREE (like the talent trees) is a candidate for later,
pending player feedback.

## User report 2026-11-17: new ships built without Sensor Suite / Bridge Module / Crew Quarters

User: "Also, ships are not building with their sensor/bridge/crew quarters set up."
Cause found: by construction, not a crash. A shipBuild completion seeds Standard-Issue only for the four economy slots
(seedStandardIssueForShip reads DEFAULT_EQUIPMENT_VARIETY: cargoBay, ftlDrive, reactorCore, specUtility) plus the
combat set on combat hulls. The 0.14.0 slots bridge, quarters and sensor have no Standard-Issue variety and are
allow-empty, so every ship (new or old) starts with them empty until a crafted module is installed. No design doc
found that says a ship comes with them. Prod is unaffected (the slots are 0.14.0-only). Awaiting the user's call.

## Prod hotfix 0.13.11.4 (2026-11-17): built on hotfix/catchup-0.13.11.4 (cb5026b7), in review

Exact per-cycle patrol setup: 92 us to 35 us per step (5 Repeat patrols, 11 ships); 4 days about 32 s to about 12 s
desktop. Async catch-up: resumable tick job, 14 ms slices over MessageChannel, overlay when the estimate is over 1 s.
User answers (2026-11-17): closing mid-catch-up "Start over" (last save untouched, the next load redoes it once);
Discord post "No emoji". Patch note wording still needs the user's approval before main.

## 0.14.0 fix-round answers batch (2026-11-17): built 6ce76698, in review

User confirmations on the builder's calls (2026-11-17): after a Release the order stays closed to new helpers ("Stay
closed"); the helper lane's button reads "Release" ("Release"); the cap pause applies to mission extra finds only
("Missions only"); the Salvage Bay and the Refinery / Fabricator / Shipyard requirement "free" rows keep counting the
way their own Start gate checks ("Leave them").
Review of the batch (2026-11-17): no blockers; fix pass running. User answers: catalog-named systems are the SAME PLACE
too (distance, bearing, enemy territory follow the name; "Same place too"); the pre-existing Refinery / Fabricator
Free and Start-gate double count of joined helper lanes gets fixed now ("Fix it now"); docked Overtime that carries
into a pause keeps its docked price ("Leave it"). Q6 recall leak (pause price carried into dock) is being fixed.
Prod 0.13.11.4 RELEASED 2026-11-17 @ 26cc922e (tag release/0.13.11.4), verified live on crystalisoft.com.
2026-11-17 status: the fix-round answers batch is MERGED (8ba07aa2, tag slice/fix-round-answers; user confirmed pause
Overtime ends on recall) and prod 0.13.11.4 is MERGED into 0.14.0 (824f477d, tag slice/hotfix-0.13.11.4-merged: async
catch-up overlay ported, 0.14.0's own patrol perf kept; overlay verified in a browser on 0.14.0). Gates: 12,473 tests,
check 0 errors, perf 7/7, release gate 202. STAGING = 824f477d. Building next: research filter + Standard-Issue crew
modules (docs/superpowers/plans/2026-11-17-research-filter-and-crew-standard-issue.md).

## Research filter + Standard-Issue crew modules (2026-11-17): both built, in review

User answers on the builders' calls: research "Can research" means REQUIREMENTS met (lab level, discovery); busy slots
or low credits do not make a blueprint Locked ("Requirements only"). Free crew modules keep their hull-family bonus
("Keep it"); the Quartermaster also hands out the free Sensor Suite / Bridge Module / Crew Quarters ("Yes, add them");
ships out on a mission at load get the set as built ("OK as built").
Open: the builder reports `npm run test:sweep:patrol` already fails on 824f477d (generalFreighter, prospectorHauler,
destroyer, orion, eir rows); being checked in review.
2026-11-17 status: research filter MERGED (269ed752, tag slice/research-filter; browser-checked desktop and 375 px) and
Standard-Issue crew modules MERGED (36354b39, tag slice/crew-module-si; save v72; Quartermaster issues them). Gates on
e2391677: 13,607 tests, check 0 errors, perf 7/7, release gate 202, patrol sweep 51/51 (table re-pinned: stale since
a0f32e8c plus the free set). 0.16.0 notes logged (early expeditions with the free array; patrol odds with the set).

## Automated browser QA (2026-11-17, local dev server = staging 0f6956bc)

15 PASS, 1 FAIL (fixed), 3 NOT REACHED; no app console errors; the 375 px width held in every section. PASS:
catch-up overlay (desktop and phone), Research search / chips / Can research when busy or broke / hidden count /
empty state / remembered view / Settings toggle, free crew modules on all ships (berths +12), uninstall leaves the slot
empty, Quartermaster issues the three (one-spare limit), Help texts, Storage Help extra-finds pause, catalog systems
same distance across lists, no emoji / em dashes / British spellings across 79 screens. The sheet
docs/qa/2026-11-17-delta-qa.html tags these rows "auto-checked".
FIXED same day (d. QA fixes commit): a researched card said "craftable once the Fabricator is online" while the
Fabricator was built (now "Researched, craft it at the Fabricator"); the tooltip showed a "+0" signature line on the
free crew modules (zero lines hidden) and cut "Standard-Issue" to "Standar..." at 375 px (names wrap on phones).
NOT REACHED (needs a built Refinery / helper lanes / sellable stock): Release on a helper lane, Refinery Free vs Start,
Warehouse Free vs Sell Free. They stay on the sheet for the user.
Notes for the user (not fixed, their call): text glyphs that are not emoji still render as characters (credits ◈
about 296 places, Admin Points ✦, favorite ☆, info ⓘ, chevrons ⌄ ›, close ✕ ×, stepper −); the Crew Quarters tile says
injured crew recover 14.8% faster (quality-0 scaling) while Hull bonuses Help says 15%; an install comparison can show
"×0.71 → ×0.71 (+0.1 pts)" (rounding); the recap repeats "~4d" twice when away longer than the cap.

## Codex read-only QA rounds (2026-11-17 onward)

Setup: AGENTS.md (rules, report format, focus areas in section 6) and docs/qa/qa-agent-setup.md. Codex works only in the
clone F:/Windows Folders/Documents/hl-qa (push disabled), read-only mode set in the Codex app under Configuration >
user config; the write test was refused and the copy stayed clean.

- Round 1 (commit 56aae282): area 2, saves and migrations (chosen by Codex; the kickoff focus line was still a
  placeholder, now replaced by area numbers). NO FINDINGS. Codex read as fine: the v72 Standard-Issue migration adds
  missing Sensor Suite, Bridge Module and Crew Quarters, skips occupied slots, runs once via the versioned chain;
  malformed top-level shapes are rejected; local load catches migration errors into corrupt-save recovery. Not covered:
  running migrations on real legacy saves, damaged-save cases beyond the paths read, playtesting.
- Round 2 (commit 1cc80503, same code as 56aae282): area 1, offline catch-up and determinism. NO FINDINGS. Codex read
  as fine: sync tick() and sliced catch-up share the tick job; the live loop blocks polling and saves during a run; an
  async poll saves its pre-poll state with the matching paid-through time, so a reload redoes the gap once; the overlay
  makes the game inert. Its "known fractional-tail" note matches M4 (chunked-call parity, not player-visible). Both
  reports were thin, so AGENTS.md now requires traced functions and at least eight walked scenarios for a no-findings
  round.
- Round 3 (commit ad03c4ba): area 2 again, saves and migrations, with the stricter report rules. ONE FINDING.
  - CX-1 CONFIRMED by Claude (S1 per Codex): a save from a NEWER version loads in an older build. deserialize checks only
    that version is an integer (save.ts ~3286); migrate's `while (MIGRATIONS[version])` simply does nothing for an
    unknown future version (~3186); serialize then stamps the build's own SAVE_VERSION (~3250), erasing the real one.
    The same gap is in PROD (release/0.13.11.4 save.ts L2187, SAVE_VERSION 54). Real path: a player exports a staging
    0.14.0 save (v72) and imports it on the live game (v54). Prod loads a v72-shaped state with v54 code, the autosave
    relabels it v54, and when 0.14.0 ships the v54 label makes migrations 54 to 71 run a SECOND time on an
    already-migrated state. Also bites any rollback. Fix shape and prod hotfix: user decision pending.
- CX-1 FIXED on feat (user: "0.14.0 only", prod not hotfixed): load and import refuse a save whose version is above
  SAVE_VERSION (save.ts rawSaveNewerVersion); the import names why; a stored newer save opens the recovery modal with
  its own text, kept byte for byte, never autosaved over.
- Calibration round (blind, Luna, commit ca70ac65 = just before a5991f92, docs/ and git history banned): focus
  "expedition recall then resume or relaunch". Planted, all fixed in a5991f92: lane 3 I1 (Important, recall/resume
  re-pays scan event rewards, unbounded), M1 (anomaly haul repeats on a held candidate), I3 (recall loses the list),
  I2 (real star's bodies differ per visit). RESULT: found M1 exactly (its F1, right mechanism, right lines, S2
  EXPLOIT). MISSED I1, and listed its exact mechanism under "Checked and fine" ("unfinished scans are reset" at
  heldBodies ~2942-2965) without seeing the re-pay. Reading: Codex finds real bugs and its findings are credible,
  but its "Checked and fine" is NOT a clearance. Rerun the same prompt on Sol for comparison.
- Round 4 (commit f1392ba0, Luna): area 3, crew and the free Standard-Issue modules. NO FINDINGS, with ten traced
  scenarios (the new depth rule worked): fresh-save seeding, built ships (mintBuiltShip), captain-slot grants, the v72
  migration and its malformed-pool edges, resolveCrew capacity and auto-fill, crew rollups, the sensor/science sheet,
  uninstall leaves the slot empty, Quartermaster crew-module spares. Not covered: selling or scrapping a free module,
  runtime. Per the calibration, a clean round is "nothing obvious", not a clearance.
- Round 5 (commit f1392ba0, Luna): area 4, combat, patrols and gear wear. NO FINDINGS, eight traced scenarios (pause
  countdown, safe-resume target, pause Overtime, recall stops relaunch, outmatched stop, wear-driven pause, defeat not
  counted as a win, the climb every 20 routes). Several items leaned on "existing regression coverage", so AGENTS.md
  now says a test is not proof. Correctly treated the paused share as a 0.16.0 balance item.
- Round 6 (commit 6b79ad06, Luna): area 5, economy. NO FINDINGS, nine traced items (shared-order inputs counted once,
  queued reservations, enqueue affordability, Sell vs reservations, warehouse rows, promotion handoff, helper-lane
  Release, never-discard over-cap, refinery and fabricator completion). It raised and dismissed one suspicion itself:
  canReserveOrder's parameter type omits craftOrders. Claude checked: its only caller (tick.ts ~12295) passes the full
  state, so that is right, not a bug.
- Round 7 (commit 17c7b760, Luna, run from the phone app): area 6, text against numbers. ONE finding:
  - CX-2 CONFIRMED (Codex S2 MISMATCH, Claude rates it S3: the card showed LONGER than real, the player's favor): the
    Research card's duration (App.svelte, museumResearchDurationTicks(base, museum+refugee speed)) omitted the
    family's banked data boosts, which startResearch spends at start (tick.ts GG-5, / (1 + researchBoostSpeed(n))).
    Claude also found a second, smaller gap Codex did not: the card ignored the Research Lab refugee CARRY that
    startResearch pays back (researchDurationCarried), so it could show one tick too many.
  - CX-2 FIXED on feat: one pure reader, tick.ts researchStartTiming(state, bp, museumSpeed) -> { ticks, carry },
    used by BOTH startResearch and the card (math bit for bit as before). Tests in refugeeBuffs.test.ts "CX-2": a
    40-start chain with and without an off-match Scholar, every other start boosted, shown == started each time;
    boosts shorten only their own family; the App anchor.
  - Its checked-and-fine list (research filter status, AND-combined filters, masked cards hide family, malformed
    view preference falls back) is consistent with the code. Not covered: staging play, a full Help/tooltip audit.
- Round 8 (commit 17c7b760, Luna, phone app): area 7, exploits and fairness. ONE finding, no normal-play exploit:
  - Its F1 (S2 SECURITY, "Likely"): an exported save can be hand-edited (credits, inventory) and imported; import
    checks only parse and version. Claude: TRUE, and KNOWN BY DESIGN for a client-only game (nothing to protect yet;
    the owner's online plan keeps the 0.15.1 cloud save a dumb blob and puts the authoritative economy later). Not a
    0.14.0 fix. It is already in scope for Fable pass 2 lane 2 (the online threat model: what the client decides that
    a server must not trust) and feeds the 0.14.1 design. Codex itself noted no online endpoint exists.
  - Its checked-and-fine list was spot-checked: trustedTime.ts initTrustState / ceiling / readTrusted /
    withServerTime / trustedNow, accountExtras.ts redeemGift, and expedition claim and recall paths exist where it
    says. Not covered: runtime play, every purchase and refund path.
- FIRST FULL CODEX PASS DONE (all seven areas on Luna, free tier): CX-1 (newer-version saves) and CX-2 (research card
  duration) found and fixed, plus the related one-tick carry gap Claude found while checking CX-2. Next: the model
  calibration ladder (Terra, Sol, Astra on the same calibration prompt), the browser playtest
  (docs/qa/playtest-agent-guide.md), Fable pass 2.

## Browser playtest (ChatGPT agent, free tier) on staging 3fd5c980

- Session 1 (2026-11-18), theme 9 (full playthrough), time-only Debug (Offline sim +8h x2, +1h x2), no grants.
  NO FINDINGS. Reached simulated day 1 (Career Play Time about 18h40m).
  - Milestones (approximate): first mission about 2 min; Refinery built and first refining done before the first
    skip; first research (Frame Segment, Power Coupling, 1 min each, matched real time) at about 8h (started just
    before the skip); second General Freighter built at about 18h40m, arrived with its Standard-Issue modules.
    Not reached: crew hire, patrol, expedition, relic, a new ship type.
  - Checked and fine (its words, consistent with the code): first mission auto-repeats; refinery batch of 4 gives 4;
    crafted parts consumed by the freighter build; reload mid-mission kept the mission, no double payout.
  - Its observation: switched to a blank tab for 3 minutes, came back, credits 120 to 180, NO recap. Claude: the code
    raises the recap past 120 s paid while hidden (App.svelte AWAY_SUMMARY_MIN_SECONDS, welcomeBack via
    onVisibilityChange). Credits kept rising at the live rate, which fits an agent browser that never reports the
    tab as hidden (so the game simply ran live, nothing lost). NOT A FINDING as reported; the guide now asks for a
    real absence by CLOSING the tab (the reload path, recap past 60 s) and for the Log's "Welcome back" line as proof
    on a tab switch. A real tab switch on a normal browser is still worth one manual check.
  - Process gaps fixed in the guide: it skipped Export Save, citing "read-only instructions" (it likely mixed in
    AGENTS.md); the guide now makes Export Save an explicit, required step at the end of each session and says
    what to report if the browser blocks downloads.
  - Version: About shows 0.13.11.4 on staging because APP_VERSION is bumped only at release. QUESTION for the owner:
    should staging show a dev label (for example "0.14.0-dev") so testers can tell staging from prod at a glance?
- Session 2 (2026-11-18), theme 9, same save (about 18h52m), no Debug. Ran on the Codex app's browser after the
  AGENTS.md fix (its hl-qa copy had been cut off at line 27 by a paste from a collapsed diff view; Claude restored it).
  - The tab-switch return worked this time: "Welcome back. Advanced 714s while away." with a matching recap (5
    Gathering missions, +150 credits, +714 FA XP).
  - Its F1 (S1 BUG): closed the tab, reopened the staging URL in a NEW tab, got a fresh level 1 game ("Advanced 11s
    offline", so a 11 s old starter save was loaded, not a damaged one). Claude: NOT A GAME BUG. Reproduced the exact
    flow on the local build in a normal browser (+200K credits marker, Save now, opened a new tab, closed the old one,
    loaded the game in the new tab): the save loaded intact. The agent's browser gives each new tab its own storage, so
    the original save lived only in the closed tab and is lost. Guide fixed: export first, then do the absence in the
    SAME tab via about:blank; never close the tab or move the playthrough to a new tab; stop on any fresh game.
  - It exported the fresh starter save, not the playthrough one; it could not see a filename or confirmation.
- Restarted session 1 (2026-11-18), theme 9, fresh save, 1x, no Debug. Reached FA 2, 300 credits, 10 missions, Play
  Time 2h25m, Refinery L1. Milestones: first Local Asteroid about 2 min (30 credits), Refinery about 5 min. The
  starter freighter had its Standard-Issue modules. PAUSED itself because Export Save produced no file in the Codex
  browser (no clipboard export exists; the download is a blob link). Claude: the guide's "export before each Offline
  sim" gate was too strict (Offline sim never unloads the page; a same-tab reload kept the save in session 1). Guide
  and AGENTS.md now say: report a missing export once and keep playing.
  - OPEN, to check with the agent: 10 missions in 2h25m of Play Time (game time, offline included) is far fewer than a
    repeating 2-minute run would give (about 70). Either the repeat stopped (why, and was the player told?) or the
    agent's browser froze the page. Ask it for the captain's status and the Log around the 10th mission.
- Check-in (2026-11-18, commit 157cbb4c in its copy; staging still 3fd5c980), time-only Debug (Offline sim +8h, Speed
  10x). NO FINDINGS. Play Time 29h04m (day 2). +8h recap: 163 gathering missions, 6.52K credits, Research Lab to L2.
  Second General Freighter built at about 29h with its Standard-Issue modules at full condition. First patrol
  (Crimson-Reaver Sweep) done during an overnight catch-up. Mission Control: 202 Local Asteroid, 340 Cometary Ice
  Harvest runs, which fits a captain repeating all along (the earlier "10 missions in 2h25m" was likely a misread at the
  restart; not pursued). Not reached by day 2: a crew hire, an expedition, a relic, a new hull. Export still produces no
  file in the Codex browser; guide now says to skip the about:blank test in a browser without exports.
- Continuation (2026-11-19, commit f6eb983c in its copy; staging still 3fd5c980), time-only Debug (Offline sim +1h, six
  times). Reached: Class II Drive Blueprint researched (2,400 credits), wafers refined and Power Couplings fabricated,
  the Class II drive crafted, a Tier II Survey Mineral Anomaly run (13 cycles) and its recall, Museum identification of
  31 relic blanks.
  - PF-1 (agent F1, "completed Class II drive leaves no drive to install"): NOT an engine bug. A finished gear craft
    deposits an UNINSPECTED blank (ITEM LIFECYCLE 0.13.6), and the agent never inspected it. The real finding is TEXT /
    FRICTION: the ship install picker's empty state (ShipSystemsPanel) said "No spare FTL Drive systems in storage.
    Fabricate one, or uninstall from another ship." and never named the inspect step, so a finished craft read as
    lost. (App.svelte's older swap modal already said "Inspect blanks under Logistics, Crafted Blanks".) FIXED: when
    blanks that would fill the open picker exist, it now says "You have N uninspected <slot> blank(s). Inspect it/them
    under Logistics, Crafted Blanks to roll a system you can install."; every other empty state names the inspect step
    (pickerBlanks.ts + test). Not touched: the expedition gate line "Needs a Class II drive to reach the <region>."
    Tell the agent: inspect the drive blank under Logistics, Crafted Blanks, install it, and carry on to Tier II.
- Checkpoint (2026-11-19, f6eb983c, Offline sim +2h only). NO FINDINGS. First Tier I expedition (LB-6585): scan plus
  all four ground objectives done, every fight won; Orion on the return leg. Agent's own usage reading: 1% of the
  5-hour and 1% of the weekly window (Luna, PAID tier by this point, per the user). PF-1 drive blank not yet rechecked (inspect tip relayed or pending).
- Checkpoint (2026-11-20, f6eb983c, Offline sim +1h about ten times). Tier I expeditions LB-4527 (7/7 objectives) and
  Alpha Centauri (6/6) done and claimed; FA EXP Lv 14, Craft Lv 7, 118K credits. Usage: 4% of 5-hour, 2% weekly (Luna,
  paid tier).
  - PF-2 (agent candidate "Research Lab shows no Class II drive blueprint"): NOT A BUG. The agent researched Class II
    earlier (2,400 credits, previous continuation); researched blueprints are hidden by default (Settings > Show
    completed research, off) and the list says "N researched blueprints hidden". The crafted Class II drive is still
    an uninspected blank (PF-1): inspect it under Logistics, Crafted Blanks, then install it. Friction note only:
    the agent missed both the hidden-count line and the blank, so both cues may be quiet; no change proposed.
- Report (2026-11-20, f6eb983c): PF-1 drive blank inspected and installed; four Tier II expeditions done (OR-6364 with
  reinforcements and a wipe that resumed, OR-2904, Polaris, OR-4512). Then the save was lost.
  - PF-3 (agent F1 "Importing the verified save returns to a fresh game", S1): the import is FINE; the real bug is
    **two open tabs of the game overwrite each other's save, silently**. CONFIRMED by Claude, and it is IN PROD
    (release/0.13.11.4 App.svelte L3633, same 30 s autosave, no tab guard).
    - Evidence: Claude decoded the agent's export (F:/Windows Folders/Downloads/fleet-admiral-save-1795185490230.json,
      read-only): version 72, created_at 2026-11-18T15:04:56Z, last_saved_at 2026-11-20T14:37:53Z, FA Lv 1, 0
      credits, one ship, no research, no expeditions, game_time 171,177 s = EXACTLY the wall time since created_at.
      The real playthrough had many hours of Debug Offline sim, so its game time is far above wall time: the file is
      a SECOND, untouched game instance (an old tab left open since 2026-11-18), not the FA Lv 15 checkpoint. A
      no-save load would stamp created_at = now (App.svelte L1500), so it is not a storage wipe either.
    - Mechanism: every game tab autosaves its own in-memory state every 30 s (setInterval(doSave, 30000)) and on
      unload, to the one localStorage key, with no cross-tab check (no BroadcastChannel, storage event, or Web Lock).
      Last writer wins. Export Save (downloadRawSave) copies the STORED raw, not the live game, so an export from the
      active tab can hold the other tab's game. That explains all three symptoms: the fresh export, the fresh game
      after the about:blank absence (the idle tab wrote over the agent's unload save within 30 s), and the "failed"
      import (it faithfully restored a fresh file). Likely also session 2's "lost save" (2026-11-18).
    - Reproduced locally (dev server, 2026-11-20 15:01 to 15:04 UTC): tab A idle (captain awaiting orders); tab B
      dispatched Captain 1 (stored save showed the mission at 15:03:04); B navigated away; tab A's autosave at
      15:03:42 stored mission null; B came back to "1 needs orders, 0 running". Progress lost with no warning.
    - Real-player reach: anyone with the game open in two tabs or windows (a forgotten tab, a phone browser keeping
      old tabs) can silently lose progress. Fix shape and prod hotfix: user decision pending.
    - USER ANSWERS (2026-11-20): **prod hotfix** (0.13.11.5 off main, then merged into feat). Behavior (verbatim): "If
      you open a new tab, the old one should die in a way that doesn't lose you experience. You should only be allowed
      to be logged in in one single place. That'll be more easily handled within 0.14.1 I imagine as we can help to
      engineer this more effectively when setting up the online backend." So: the NEWEST tab wins; the old tab hands
      over its latest progress and then stops for good (no saving, no ticking); one-place login is the 0.14.1
      account-level version of the same rule (roadmap).
    - BUILT (2026-11-20) on hotfix/two-tab-0.13.11.5 off prod 26cc922e: 26dc65bd + review fixes 5d7802a9 (backed up,
      NOT on origin). src/lib/tabGuard.ts + TabHandoffOverlay.svelte; App boots the game only after the tab claims it;
      every save write (main save, secret game, trusted clock) checks the owner mark; Export saves first; APP_VERSION
      0.13.11.5. One fresh review (2 Important: bfcache restore resumed stale state; two simultaneous claims could both
      retire; plus minors: handover/save ordering, older-build tabs at deploy, stuck catch-up window, visible fresh
      game while claiming, trusted-clock write, guard state) ALL fixed: claims ordered by start time, handover carries
      a save fingerprint, heartbeat mark (stale after 3 min costs no wait), bfcache reloads, older-build writes are
      detected (owner re-saves at once and asks the player to close that tab). Gates: 135 files / 3288 tests green,
      svelte-check 0 errors (prod has no RELEASE_GATE files). Browser (local, 2 tabs): handover, no write from the
      retired tab after 45 s, "Play here instead" brings the newer progress back, simulated older-build write
      restored within 600 ms with the notice, console clean. Patch note wording: DRAFT, awaiting the user.
- REBUILT SAVE for the playthrough (2026-11-20, user "build the save that brings them back"): the FA Lv 15 checkpoint
  was unrecoverable (PF-3), so Claude built an ENGINE-MADE save: F:/Windows Folders/Downloads/
  fleet-admiral-save-rebuilt-FA15.json (save v72, 38,220 chars). Made by a temporary script (kept out of the repo) that
  played freshState through engine actions only, time through tick() with a seeded rng, looking every 10 game minutes:
  Captain 1 on repeating Local Asteroid; Fleet Logistics hub + "Recruit Captain (2nd slot)" (Captain 2 + a General
  Freighter); refinery L2, Research Lab L2, Fabricator L2, Shipyard founded, fuel storage, salvage bay; researched
  frame segment, power coupling, structural assembly, Orion hull, Balanced Drive, Class II drive; crafted the Orion's
  components and built it; Captain 2 moved to the Orion; Security + Science hired and kitted from the Quartermaster;
  ONE Class II drive crafted, inspected (Balanced Drive, Standard, Q0, as the agent's) and installed while docked;
  3 Tier I + 4 Tier II expeditions launched and claimed. Ran until FA 15. Only Debug-style help: one +50K credits.
  Result: FA 15, Craft 7, 179K credits, 10 Admin Points, game time 193 h (Play Time will read about 8 days, more than
  the agent's), 73 unidentified relics in the vault, the old Class I drive in storage. Stamped saved at build time
  (never in the future). Verified on the local dev server (= staging code): loads clean, header FA 15 / Craft 7 /
  179K / 10 AP, Orion docked with the Class II drive, Captain 2 awaiting orders. Pacing from this save is NOT a
  balance signal (built, not played).
- PF-3 FOLLOW-UP (2026-11-20 evening, agent on staging 4fed129e): "Opening your fleet" for about 5 s, then "Another
  game tab is open" (the older-build notice), returning after "Got it" (when opening Save Data). The agent closed
  its only visible staging tab and opened one fresh tab; the notice persisted. Claude's read: the guard is WORKING.
  The notice fires only on a storage event for the exact key fleet_admiral_save (tabGuard.ts onStorageKey, e.key ===
  key), and storage events come only from ANOTHER document on the same site in the same browser profile, so a hidden
  pre-hotfix staging page is still running in the agent's browser and autosaving every 30 s. Almost certainly the
  same idle game found in PF-3 (born 2026-11-18 15:04 UTC, FA 1), invisible in the tab list (another thread or
  background webview). Risk: whenever no guarded tab is open, that ghost overwrites the save within 30 s. Remedy:
  fully quit and restart the agent's browser/app, open one staging tab, re-import the rebuilt save if it shows FA 1,
  and confirm no notice for about 2 minutes. Observation only (no change proposed): a player cannot always find the
  "other tab" the notice names; the notice repeats every 30 s by design while it writes.
  - Agent export after the restore: fleet-admiral-save-1795206826436.json (38,324 bytes) decoded read-only by Claude:
    same created_at as the rebuilt save (2026-11-12T16:03:01Z), FA 15, Craft 7, 181,576 credits, game time +12,045 s
    over the rebuilt file (= the catch-up since its stamp). Real lineage, nothing lost. Restore from this file next.
- PF-4 (Claude, 2026-11-20, from the user's "could this happen to a real player?"; S1, Likely by code reading, in PROD
  0.13.11.5): a FROZEN guarded tab can still write stale progress over a newer tab's. Steps: play in tab A; A goes to
  the background and the browser FREEZES it (phones freeze background tabs; desktop Energy Saver too); open tab B (it
  claims, gets no answer, takes the game after 1.2 s); play in B; close B normally (release() DELETES the owner mark,
  so the mark is null); return to A. A thaws: its queued claim message runs the handover (flushSave, and mayWrite()
  allows a write when the mark is null, tabGuard.ts L206-210), or its 30 s autosave fires first (same check). Either
  way A writes its pre-B state over B's progress, then may show "Playing in another tab" for a tab that is gone.
  Fix idea: release() leaves a tombstone carrying its claim time instead of deleting the mark, and mayWrite() refuses
  any tab whose claim is older than the mark's. Not affected: crash or killed tab (it cannot write; at most the last
  30 s since the autosave, as before), discarded tabs (they reload and claim fresh), live background tabs (they get the
  claim at once). Minor: a device clock jumped forward 3+ min makes a live owner look stale, so the new tab skips the
  handover wait and can miss up to 30 s. No service worker exists, so a stale cached build cannot be served.
  - USER ANSWER (2026-11-20): **prod hotfix 0.13.11.6**, with the caveat (a requirement): it must never make saves
    fail intermittently or save the wrong file. Asked about 2, 3 or 50 tabs: live tabs hand over through the channel
    (no storage needed), so only the newest runs.
  - BUILT (2026-11-20) on hotfix/frozen-tab-0.13.11.6 off prod 0fb854cd: 7aeba376 (local + backup until the user's
    push go; merged into feat as 289b9046). release() writes "released:<id>" instead of deleting the mark; a given-back
    mark is never live; mayWrite() allows only no mark, its own mark, or its own given-back mark. Test written first
    and seen failing (the woken tab wrote its older progress). One fresh review: no Critical/Important; minors fixed (a
    page that survives its unload re-takes the mark at its next save; claim-time tie compares the real id). Added for
    the user's caveat: FAIL OPEN, if the browser refuses a tab's mark (storage full), the guard steps aside and saves
    work as before the guard, never stopping the only tab. Gates: 135 files / 3297 tests, svelte-check 0 errors.
    Browser (local, 0.13.11.6): handover, newer tab closed then "Play here instead" (about 1.2 s wait, expected),
    reload left "released:<id>" and the new page claimed in 0.35 s, console clean. Patch note: shown to the user as a
    draft ("once we're ready we can push"). Rollout notes: a still-open 0.13.11.5 tab closing still deletes the mark
    (fades as old tabs close); a frozen 0.13.11.5 tab is protected by the new mark too.
