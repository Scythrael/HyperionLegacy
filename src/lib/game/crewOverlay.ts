// Crew 0.14.0 ("CREW GOES LIVE"): the SINGLE crew -> ship-stat overlay + the per-tick crew engine.
//
// This is the parity-critical wiring layer that finally makes the (previously dormant) crew stack
// affect the game. It has ONE job split three ways, and it is the ONE source of truth for every one:
//
//   1. effectiveShipStats(state, ship): the crew-boosted derived stats. It computes the PURE
//      shipDerivedStats(ship, equippedFor(state, ship)) fold and then layers the ship's crew
//      contribution on top as an OVERLAY (the folded stats overlaid on the hull's static def, the
//      way the reach gates read them). shipDerivedStats itself stays crew-free + pure; the crew fold
//      lives here so LIVE, OFFLINE, PATROL, and the fuel/range gates all read ONE crew-boosted number.
//      Every consumer of a ship's derived stats routes through this, so crew is applied consistently
//      (inconsistent application across sites is the top bug risk this module exists to prevent).
//
//   2. shipCrewContribution(state, ship): a ship's combined crew modifier map, keyed by the crew.*
//      stat vocabulary (crewBuffs.ts CREW_STAT_KEYS). It sums the COMPLEMENT rollup (rollupBuckets over
//      ship.complement) and every assigned OFFICER's two bonuses + racial into one { crew.*: number }.
//
//   3. resolveCrew(state): the per-tick crew engine. It delivers due transport batches into the pool
//      and auto-crews PASSIVE ships within the command-structure caps. Called ONCE per whole tick from
//      economyTick (the one seam tick()'s offline loop and App.svelte's live loop both drive at
//      economyTick(_,1) cadence), so offline catch-up and live play stay identical BY CONSTRUCTION.
//
// ⚠️ PARITY IS PARAMOUNT. Every crew mutation and every crew-derived stat is deterministic: the
// underlying crew logic is seeded + gameTimeSeconds-window based, and NOTHING here reads Date.now() or
// Math.random. Transports key on a game-time window ACCUMULATOR (deliverDueTransports), so one big
// offline catch-up delivers the exact backlog the equivalent live ticks would; auto-crew is RNG-free
// and deterministic in (pool order, caps). See docs/plans/2026-09-22-crew-0.14.0-plan.md
// ("Engine seams" 1/4/5).

import type { EquipmentInstance, GameState, ShipInstance, ShipDerivedStats, ShipSpec, SeniorStaffOfficer, CrewSignature, CrewBucket, CrewProfession, OfficerCombatMods, SeniorStaffSeat, PromotionObjectiveKind } from "./model";
import { equipmentStatMods, shipDerivedStats, MASS_SPEED_DRAG, SHIP_TYPES, CREW_HOURS_MS_SWITCH, HULL_SENSORS_SWITCH } from "./model";
import { combatSpeedFor, newCombatRulesStamp, type CombatRulesStamp } from "./combat/combatRules";
import { powerSupplyPercent } from "./combat/power";
import { equippedFor } from "./equipmentQueries";
import { CREW_PROFESSION_BUFFS, CREW_STAT_KEYS, SECOND_LEVEL_EXCLUSIVE, TRANSIT_SPEED_KEY } from "./crewBuffs";
import { CREW_RACES } from "./crewRaces";
import { coalesceBuckets, contributionForSignature, notableSignature, removeFromBucketList, rollupBuckets, signatureKey, totalCrew } from "./crew";
import { shipCrewLocked } from "./crewLock";
import { captainRacialBonus, officerCrewHoursMs, officerRacialBonus, officerRankMagnitudeFactor } from "./seniorStaff";
import { getSeniorStaffBonusById } from "./seniorStaffBonuses";
import {
  WELCOME_SEAT_SWITCH,
  crewTransportsDue,
  deliverDueTransports,
  foldTransportBatch,
  takesWelcomeBatch,
  transportBatchSize,
  transportWindowIndex,
  TRANSPORT_WINDOW_SECONDS,
  welcomeSeatBatch,
  welcomeTransportCount,
  welcomeTransportMarker,
} from "./transports";
import { autoCrewShip } from "./autoCrew";
import { seatCrewOnHand } from "./welcomeSeating";
// Homeworld reserve (user 2026-11-12): the surplus sweep and the reserve list (imports crew, commandStructure and
// crewModules only, so no cycle).
import { HOMEWORLD_RESERVE_SWITCH, NO_RESERVE, homeworldReserveOf, sweepSurplusToReserve, withHomeworldReserve } from "./homeworldReserve";
import { CREW_PROFESSIONS, commandStructureWithBonus, complementTotalCap, hullLeanDivisions, type CommandStructure } from "./commandStructure";
import {
  installedQuartersModule,
  installedBridgeModule,
  quartersProfessionMultiplier,
  bridgeOfficerMultiplier,
  quartersCapacityBonus,
  hullSpecOf,
  hullFamilyBridgeLines,
  type HullFamilyBridgeLines,
} from "./crewModules";
// Exploration 0.14.0 (Phase E4b): the account-level MUSEUM bonuses (relics.ts). relics.ts imports only
// TYPES from model.ts + the leaf PRNG, so this import adds no cycle.
import { museumBonuses, type MuseumStat } from "./relics";
// E-CREW 0.14.0 (Task 21): the officer stat facets (pure; imports no crew overlay code, so no cycle).
import { constitutionRamp, departmentFacet, departmentStrengthMultipliers, seatFacet, DEPARTMENT_OF_SEAT } from "./officerStats";
// WR-5a (0.14.0): the commanding captain's secondary-tree ship-stat lifts (pure; imports only model.ts).
import { captainShipLifts, commandingCaptain, type CaptainShipLifts } from "./captainSecondaryEffects";
import { diminishing } from "./diminishing";
// E-MOD EM-4: the reactor surplus drive lift's curve (a leaf: imports only diminishing.ts).
import { REACTOR_LIFT_SWITCH, reactorSurplusSpeedLift } from "./reactorSurplus";
// WR-5c (0.14.0): the commanding captain's explorer secondary nodes (pure; imports only model.ts, so no cycle).
import { captainComplementMult, captainOfficerOutputMult, captainSensorsMult } from "./captainExplorerEffects";

// ============================================================================
// crew.* -> ship-stat mapping (FIRST-PASS, TUNABLE)
// ============================================================================
//
// The crew rollup + officer fold produce a { crew.*: number } modifier map (fractional bonuses, e.g.
// 0.02 == +2%). applyCrewOverlay reads ONLY the keys that have a REAL consumer today and folds them
// onto ShipDerivedStats; every other crew.* key (surveyAptitude, sensors, boardingDefense,
// awayTeamProtection, craftDuplicateChance, preventCrewLoss, counterInfiltration, droneHandling,
// rareFindChance, reducedCrewLosses, triage, endurance, ...) is a NO-OP here: its system
// has not landed (or it is read off the map by its own consumer, listed below), so it
// maps to NOTHING and lies dormant until it does. (rareFindChance is no ship stat but is not dormant: the
// expedition snapshots it at dispatch for the relic roll, E-CREW Task 15, and survey missions read it for
// their rare-drop odds, Task 20. reducedCrewLosses is read at claim for injury recovery, Task 16.) The
// mapping table:
//
//   crew.transitOutSpeed                         -> transitOutLegMult  (the outbound leg only; CP-2, OC-E5)
//   crew.transitBackSpeed                        -> transitBackLegMult (the return leg only; CP-2, OC-E5)
//   crew.rangeEfficiency  + crew.fuelEfficiency  -> engineEfficiency   (0-based additive fuel-burn bonus)
//   crew.effectiveCargo                          -> cargoCapacity      (multiplicative)
//   crew.extractionYield                         -> extractionYieldMult (multiplicative)
//   crew.unloadSpeed                             -> unloadSpeedMult    (divides unloadTicks in effectiveMissionDef)
//   crew.missionTurnaround                       -> unloadSpeedMult    (x (1 + t), its unload half; CP-2)
//   crew.powerEfficiency                         -> powerDraw          (the net draw, E-MOD EM-1: netPowerDraw)
//
// CP-2 (Complement and Acquisition plan): the keys read OFF this map by a direct consumer, not folded here:
//   crew.hullRepairRate + crew.missionTurnaround -> the repair speed-up (crewRepairSpeedBonus: Shipyard + field repair)
//   crew.crewOutputMult                          -> the mission output share (crewMissionOutputBonus)
//   crew.crewEffectiveness                       -> every OTHER complement key x crewEffectivenessMultiplier (inside
//                                                   rawShipCrewContribution, so every consumer inherits it)
// The inert racials go live (0.14.0, user "everything wired" 2026-10-20), read off this map at dispatch:
//   crew.droneHandling (Deck Handling + Belter)  -> the patrol cycle's drone replenish rate (shipDeckHandling, frozen
//                                                   on PatrolMissionState.deckHandling; OC-1 "Faster drone replenish");
//                                                   below half hull plus the Flight Deck's Integrity x its OWN share,
//                                                   CP-4's rest (shipFlightDeckIntegrityDeckHandling, frozen on
//                                                   PatrolMissionState.deckHandlingSteady)
//   crew.surveyAptitude (Survey Aptitude + Vael and Outer-Colony) -> the expedition's scanSpeedBonus (shipSurveyAptitude,
//                                                   frozen at dispatch; OC-4 "Faster scans")
// and the Spacer racial rides OFFICER_TRANSIT_KEY (the sweeping transit speed, both legs and the voyage).
// CP-3 (the Ground Ops complement consumers), read off this map at Ground Ops dispatch and frozen on the run:
//   crew.awayTeamProtection -> Security max HP; crew.counterInfiltration -> the squad's debuff resist;
//   crew.triage -> the run's squadTriage; crew.preventCrewLoss -> the bay's injury care (see shipAwayTeamProtection).
// The combat keys still map to NOTHING on purpose: combat power stays on installed combat gear so crew never
// DOUBLE-DIPS weapons/shields (locked design, D12). All magnitudes above are first-pass; retuning happens in a
// later balance phase.
//
// E-CREW 0.14.0 (Task 20, "officer bonuses go live", design 6.1 + D12): two OFFICER-ONLY keys ride this
// same map so the ship-stat readout's per-source split (ShipSystemsPanel) and the museum's crewBonuses
// amplification treat them like every other officer bonus:
//   officer.allStatsMult         (Inspiring Leader)  -> x (1 + b) on cargo, FTL speed, extraction yield,
//                                                       sensors, range (fuelCapacity) and unload speed
//   officer.missionTurnaroundCut (Veteran Instincts) -> unloadSpeedMult x (1 + b) (the unload half of
//                                                       turnaround; the repair half is officerRepairSpeedBonus)
// They are deliberately NOT the Complement's crew.crewOutputMult / crew.missionTurnaround keys: those
// exclusive-pool buffs have their own consumers (CP-2), and sharing a key would count the officer twice.
//
// E-CREW 0.14.0 (Task 21, officer stat facets, officerStats.ts): the Operations department's CONSTITUTION
// facet (its share of a shorter turnaround) also rides officer.missionTurnaroundCut, and the STRENGTH facet
// multiplies each complement bucket's contribution by its department's 1 + facet inside the rollup below.

// E-CREW 0.14.0 (Task 20): the officer-only pass-through keys (see the mapping-table note above).
export const OFFICER_ALL_STATS_KEY = "officer.allStatsMult";
export const OFFICER_TURNAROUND_KEY = "officer.missionTurnaroundCut";
// Complement and Acquisition CP-2 (OC-E5): the Pilot's sweeping transit cut, both legs (transitSpeedMult). It used to
// ride crew.transitOutSpeed, which now lifts the outbound leg only, so the officer keeps its own pass-through key.
// 0.14.0 (user 2026-10-20 "+Transit speed"): the Spacer racial (officer, captain and per-head complement) rides it too
// (crewBuffs.ts TRANSIT_SPEED_KEY), so the mission legs and the expedition voyage pick it up with no new consumer.
export const OFFICER_TRANSIT_KEY = TRANSIT_SPEED_KEY;

// CP-2 (OC-3 answered 2026-10-16 "Boosts other buffs"): Crew Effectiveness (the Medical buff crew.crewEffectiveness
// plus the Earth-born racial) multiplies every OTHER complement buff on the ship by 1 + diminishing(e, knee) (D23: a
// concave curve, never a cap). [PROVISIONAL] the knee, one constant.
export const CREW_EFFECTIVENESS_KNEE = 0.2;

// The multiplier a summed Crew Effectiveness `e` gives the ship's other complement buffs. Exactly 1 at e <= 0. Pure.
export function crewEffectivenessMultiplier(e: number): number {
  return e > 0 ? 1 + diminishing(e, CREW_EFFECTIVENESS_KNEE) : 1;
}

// E-MOD EM-1 (user P4 2026-10-19 "Cuts net draw (Recommended)"): power efficiency (Reactor Overdrive, Power
// Discipline, the Martian racial: all crew.powerEfficiency) cuts the ship's NET power draw on a D23 curve,
// draw / (1 + diminishing(e, knee)), rounded up to a whole point (the budget is integer). The knee 0.25 (user confirmed
// 2026-10-20): a single Overdrive officer (0.1) cuts about 8%, a heavily Martian bridge with Power Discipline crew
// (0.5) about 24%, and no amount reaches zero draw.
export const POWER_EFFICIENCY_KNEE = 0.25;

// A ship's net power draw: `gross` cut by a summed power efficiency `e`. Exactly `gross` at e <= 0 or with nothing
// drawing. Pure.
export function netPowerDraw(gross: number, e: number): number {
  if (e <= 0 || gross <= 0) return gross;
  return Math.ceil(gross / (1 + diminishing(e, POWER_EFFICIENCY_KNEE)) - 1e-9);
}

// E-CREW 0.14.0 (Task 20): every officer bonus statKey has a live consumer EXCEPT these, whose system lands
// later in this same release. The Task 22 "no dead stats" standing test reads this as its allow-list and
// fails once the named phase lands and the entry is still here. Key -> the phase that brings it live.
// E-MOD EM-1: empty. Reactor Overdrive (the last entry) went live with the power budget (netPowerDraw).
export const OFFICER_BONUSES_PENDING_IN_RELEASE: Readonly<Record<string, string>> = {};

// Maps an OFFICER bonus's own broader `officer.*` stat vocabulary (seniorStaffBonuses.ts) onto the
// crew.* key it corresponds to, so officer bonuses and complement buffs accumulate into ONE map. A
// value of null means "not through this map": since Task 20 every such bonus is read DIRECTLY by its
// consumer (officerBonusTotal; listed below). Unknown officer statKeys are treated as null (defensive).
const OFFICER_STATKEY_TO_CREW: Record<string, string | null> = {
  "officer.transitTimeCut": OFFICER_TRANSIT_KEY, // a sweeping transit cut == a speed lift on both legs (CP-2, OC-E5)
  "officer.effectiveCargoMult": CREW_STAT_KEYS.effectiveCargo,
  "officer.extractionYieldMult": CREW_STAT_KEYS.extractionYield,
  "officer.unloadTimeCut": CREW_STAT_KEYS.unloadSpeed,
  "officer.rangeMult": CREW_STAT_KEYS.rangeEfficiency,
  // Reactor Overdrive: shares the Engineering division's crew.powerEfficiency key (E-MOD EM-1: the net power draw).
  "officer.powerEfficiencyMult": CREW_STAT_KEYS.powerEfficiency,
  // Discovery Instinct: no ship stat; read off crew.rareFindChance by the expedition relic roll at dispatch
  // (E-CREW Task 15, Expedition.crewRareFind) and by survey missions' rare-drop odds (Task 20, economyTick).
  "officer.rareFindMult": CREW_STAT_KEYS.rareFindChance,
  // Inspiring Leader + Veteran Instincts: officer-only pass-through keys folded by applyCrewOverlay (Task 20).
  "officer.allStatsMult": OFFICER_ALL_STATS_KEY,
  "officer.missionTurnaroundCut": OFFICER_TURNAROUND_KEY,
  // The rest are read DIRECTLY by their consumers (officerBonusTotal), never through this map, so a
  // Complement key that shares the theme can go live on its own later (Task 23) without counting an
  // officer twice:
  //   Rapid Recovery   -> injury recovery (injuries.ts, Task 16) + Shipyard repair (officerRepairSpeedBonus)
  //   Command Presence -> mission output (economyTick: extraction / survey / transport deliveries + patrol loot)
  //   Fleet Triage     -> away-team in-battle healing + first-aid cures (Expedition.squadTriage)
  //   Morale Anchor    -> away-team Fear resist (Expedition.squadFearResist)
  //   Evasive Command  -> expedition encounter chance (Task 14) + ship-battle evasion (officerCombatMods)
  //   Weapons Command / Shield Command -> ship-battle weapon damage / shields (officerCombatMods). D12: an
  //     EXEMPTION for officers only; the Complement still never feeds weapons or shields.
  "officer.repairRateMult": null,
  "officer.shipOutputMult": null,
  "officer.crewLossPrevention": null,
  "officer.crewRetention": null,
  "officer.evasion": null,
  "officer.weaponEffectivenessMult": null,
  "officer.shieldEffectivenessMult": null,
};

// ============================================================================
// The overlay (pure)
// ============================================================================

// Fold a ship's combined crew modifier map onto its base (hull + equipment) derived stats. PURE. The
// crew map is what shipCrewContribution produces; base is what shipDerivedStats produces.
//
// ADDITIVE-NEUTRAL: with no MAPPED crew contribution (an empty complement + no assigned officers, or
// only contributions to dormant keys) every mapped sum is 0 and this returns the SAME base object
// unchanged, so a crew-free ship's stats are byte-identical to today. Only when a mapped key is
// non-zero does it return a fresh, overlaid object.
export function applyCrewOverlay(base: ShipDerivedStats, crew: Record<string, number>): ShipDerivedStats {
  // CP-2 (OC-E5): the sweeping transit cut (the officer's, both legs) rides transitSpeedMult; the complement's
  // Fast Departure and Fast Return each lift their own leg (applyLegLifts).
  const transit = crew[OFFICER_TRANSIT_KEY] ?? 0;
  const outLeg = crew[CREW_STAT_KEYS.transitOutSpeed] ?? 0;
  const backLeg = crew[CREW_STAT_KEYS.transitBackSpeed] ?? 0;
  const range = (crew[CREW_STAT_KEYS.rangeEfficiency] ?? 0) + (crew[CREW_STAT_KEYS.fuelEfficiency] ?? 0);
  const cargo = crew[CREW_STAT_KEYS.effectiveCargo] ?? 0;
  const extraction = crew[CREW_STAT_KEYS.extractionYield] ?? 0;
  const unload = crew[CREW_STAT_KEYS.unloadSpeed] ?? 0;
  // CP-2: the complement's Mission Turnaround, the unload half (its repair half is crewRepairSpeedBonus).
  const crewTurnaround = crew[CREW_STAT_KEYS.missionTurnaround] ?? 0;
  // E-CREW Task 20: the officer-only lifts (Inspiring Leader, Veteran Instincts' unload half).
  const lift = crew[OFFICER_ALL_STATS_KEY] ?? 0;
  const turnaround = crew[OFFICER_TURNAROUND_KEY] ?? 0;
  // E-MOD EM-1 (P4): power efficiency cuts the net draw. Nothing drawing, or no efficiency, folds nothing.
  const power = base.powerDraw > 0 ? crew[CREW_STAT_KEYS.powerEfficiency] ?? 0 : 0;

  // Neutral fast path: nothing mapped -> identity (same reference), the byte-identical guarantee.
  if (
    power <= 0 &&
    transit === 0 &&
    outLeg === 0 &&
    backLeg === 0 &&
    range === 0 &&
    cargo === 0 &&
    extraction === 0 &&
    unload === 0 &&
    crewTurnaround === 0 &&
    lift === 0 &&
    turnaround === 0
  ) {
    return base;
  }

  const mapped = applyCrewTurnaround(applyLegLifts(applyMappedCrewStats(base, transit, range, cargo, extraction, unload), outLeg, backLeg), crewTurnaround);
  return applyPowerEfficiency(applyOfficerLifts(mapped, lift, turnaround), power);
}

// E-MOD EM-1 (P4): the net power draw after the ship's summed power efficiency (netPowerDraw). 0 returns `base`.
function applyPowerEfficiency(base: ShipDerivedStats, e: number): ShipDerivedStats {
  if (e <= 0) return base;
  return { ...base, powerDraw: netPowerDraw(base.powerDraw, e) };
}

// CP-2 (OC-E5, user 2026-10-15 "Each its own leg"): Fast Departure lifts the outbound leg and Fast Return the
// return leg, each x (1 + b) on its own optional field (model.ts outboundLegSpeed / returnLegSpeed). A 0 lift
// writes nothing, so `base` comes back unchanged without either buff.
function applyLegLifts(base: ShipDerivedStats, outLeg: number, backLeg: number): ShipDerivedStats {
  if (outLeg === 0 && backLeg === 0) return base;
  return {
    ...base,
    ...(outLeg !== 0 ? { transitOutLegMult: (base.transitOutLegMult ?? 1) * (1 + outLeg) } : {}),
    ...(backLeg !== 0 ? { transitBackLegMult: (base.transitBackLegMult ?? 1) * (1 + backLeg) } : {}),
  };
}

// CP-2 (Task 23, design 6.2 exclusive pool): the complement's Mission Turnaround, unloadSpeedMult x (1 + t), the
// unload half of a shorter turnaround (mirroring Veteran Instincts, on its OWN key so neither counts the other).
// A complement buff that stacks with headcount, so it is linear per head like every other complement buff (each
// head is bounded by the hull's crew cap); its repair half joins the D23 repair divisor. 0 returns `base`.
function applyCrewTurnaround(base: ShipDerivedStats, t: number): ShipDerivedStats {
  if (t === 0) return base;
  return { ...base, unloadSpeedMult: (base.unloadSpeedMult ?? 1) * (1 + t) };
}

// The pre-Task-20 body of applyCrewOverlay (the five mapped crew keys), unchanged. With all five 0 it
// returns `base` itself, so a lift-only map never rewrites a stat the lifts do not touch.
function applyMappedCrewStats(
  base: ShipDerivedStats,
  transit: number,
  range: number,
  cargo: number,
  extraction: number,
  unload: number,
): ShipDerivedStats {
  if (transit === 0 && range === 0 && cargo === 0 && extraction === 0 && unload === 0) return base;
  return {
    ...base,
    cargoCapacity: base.cargoCapacity * (1 + cargo),
    transitSpeedMult: base.transitSpeedMult * (1 + transit),
    extractionYieldMult: base.extractionYieldMult * (1 + extraction),
    // engineEfficiency is a 0-based ADDITIVE bonus (fuel.ts), so crew range ADDS to it exactly the way
    // the equipment fold adds its engine boost, rather than multiplying a possibly-0 base into nothing.
    engineEfficiency: base.engineEfficiency + range,
    // unloadSpeedMult DIVIDES unloadTicks in effectiveMissionDef (>1 = faster). Compose multiplicatively
    // with whatever was already there (undefined -> 1).
    unloadSpeedMult: (base.unloadSpeedMult ?? 1) * (1 + unload),
  };
}

// One seated officer's output multiplier: the installed bridge module's lift of that officer (exactly 1 with no bridge
// module) x the commanding captain's officer output `officerOutput` (Mentor, Legendary Captain; exactly 1 without
// them). The one expression every officer reader multiplies by. PURE.
function officerOutputMultiplier(bridgeMod: ReturnType<typeof installedBridgeModule>, officer: SeniorStaffOfficer, hullSpec: ShipSpec, officerOutput: number): number {
  return (bridgeMod ? bridgeOfficerMultiplier(bridgeMod, officer, hullSpec) : 1) * officerOutput;
}

// E-CREW 0.14.0 (Task 20): the officer-only ship-stat lifts, applied AFTER the mapped crew keys.
//   Inspiring Leader ("a small lift to every ship stat"): x (1 + lift) on cargoCapacity, transitSpeedMult,
//     extractionYieldMult, sensors (0 stays 0), fuelCapacity (so range rises by the same share, without also
//     touching the 0-based engineEfficiency, which would count it twice) and unloadSpeedMult. NOT lifted:
//     mass (a cost, lifting it would hurt) and powerOutput / powerDraw (the E-MOD power budget owns power).
//     Its combat half (weapons, shields, hull) is officerCombatMods.
//   Veteran Instincts ("shorter mission turnaround: unload + repair windows"): unloadSpeedMult x
//     (1 + turnaround); the repair half is officerRepairSpeedBonus.
// Each lift has a bounded source (at most one bonus per seated officer), so these stay linear (D23 is about
// bonuses that stack without bound). Zero lifts return `base` unchanged.
function applyOfficerLifts(base: ShipDerivedStats, lift: number, turnaround: number): ShipDerivedStats {
  if (lift === 0 && turnaround === 0) return base;
  const l = 1 + lift;
  const unloadSpeedMult = (base.unloadSpeedMult ?? 1) * l * (1 + turnaround);
  if (lift === 0) return { ...base, unloadSpeedMult };
  return {
    ...base,
    cargoCapacity: base.cargoCapacity * l,
    transitSpeedMult: base.transitSpeedMult * l,
    extractionYieldMult: base.extractionYieldMult * l,
    sensors: base.sensors * l,
    fuelCapacity: base.fuelCapacity * l,
    unloadSpeedMult,
  };
}

// ============================================================================
// A ship's combined crew contribution (pure)
// ============================================================================

// Sum a ship's COMPLEMENT rollup + every OFFICER assigned to it into one { crew.*: number } modifier
// map. PURE: reads state.officers + ship.complement + the static catalogs, mutates nothing.
//
// Exploration 0.14.0 (Phase E4b): the museum's `crewBonuses` stat AMPLIFIES every crew contribution
// fleet-wide: each per-stat delta in the finished map is multiplied by (1 + crewBonuses) before the
// overlay applies it (see scaleCrewContribution). `museum` is optional so a caller that already holds
// the bonuses (effectiveShipStats) does not recompute them; omitted, it is read off `state`. With an
// empty museum crewBonuses is 0 and the map is returned UNTOUCHED (no scaling pass at all), so every
// crew number stays byte-identical to E4a.
// CP-13 (OC-13): `hullBonus` false reads the quarters module without its hull-family division lift (a captain mission,
// short-range run or patrol dispatched before CP-13: no hullBonus stamp). Defaults to true (a fresh reading).
export function shipCrewContribution(
  state: GameState,
  ship: ShipInstance,
  museum: Readonly<Record<MuseumStat, number>> = museumBonuses(state),
  hullBonus = true,
): Record<string, number> {
  return scaleCrewContribution(rawShipCrewContribution(state, ship, hullBonus), museum.crewBonuses);
}

// Multiply every crew.* delta by (1 + crewBonus). crewBonus 0 returns the SAME map (no copy, no float
// op), the additive-neutral guarantee. Pure: never mutates the input map.
export function scaleCrewContribution(crew: Record<string, number>, crewBonus: number): Record<string, number> {
  if (crewBonus === 0) return crew;
  const scaled: Record<string, number> = {};
  for (const key of Object.keys(crew)) scaled[key] = crew[key] * (1 + crewBonus);
  return scaled;
}

// E1 (docs/qa/2026-11-17-phone-catchup-options.md; E1, user 2026-12-03): the crew ROLLUP CACHE. WHY: a long offline
// catch-up reads every ship's crew map many times a step (stats, repair, deck handling, every patrol cycle's minting and
// projections), and each reading re-summed the same bucket list into the same rollup (rollupBuckets was about 13% of a
// five-patrol hour). The rollup is a pure function of (the list's content, the department filter, each division's
// exact multiplier), since contrib(sig) is contributionForSignature(sig) times its division's multiplier (or untouched
// at exactly 1) and the catalogs it reads are fixed in play. So a rollup is kept per list IDENTITY (a WeakMap, freed
// with the list) and reused only when the filter and all six multipliers are the same numbers (===, NaN equal to NaN;
// -0 and +0 match, and give the same sums since each key starts at +0). It is exact because a bucket list is never
// changed in place (every crew write builds a new list: crew.ts addToBucketList and friends; crewRollupCache.test.ts
// freezes every list over real play). Bypassed: a notable merged onto the list (a fresh list each call), a list holding
// a division outside CREW_PROFESSIONS (a damaged save: its multiplier is not in the key), and the switch off (tests,
// and the test fixtures that change a crew catalog for one call). A cold cache and a warm one give the same numbers.
export const CREW_ROLLUP_CACHE_SWITCH = { live: true };

interface CrewRollupCacheRow {
  dept: CrewProfession | undefined;
  mults: readonly number[];
  rollup: Record<string, number>;
}
interface CrewRollupCacheEntry {
  rows: CrewRollupCacheRow[];
}
// A ship's list sees a handful of readings (hull bonus on and off, the Flight Deck's own map); the oldest row goes first.
const CREW_ROLLUP_CACHE_ROWS = 8;
const ALL_DIVISIONS_UNSCALED: readonly number[] = CREW_PROFESSIONS.map(() => 1);
const crewRollupCache = new WeakMap<readonly CrewBucket[], CrewRollupCacheEntry | null>();

// The list's cache entry, or null when the list must not be cached (the switch off, an unknown division).
function crewRollupCacheEntry(buckets: readonly CrewBucket[]): CrewRollupCacheEntry | null {
  if (!CREW_ROLLUP_CACHE_SWITCH.live) return null;
  let entry = crewRollupCache.get(buckets);
  if (entry === undefined) {
    entry = buckets.every((b) => CREW_PROFESSIONS.includes(b.profession)) ? { rows: [] } : null;
    crewRollupCache.set(buckets, entry);
  }
  return entry;
}

const sameMult = (a: number, b: number): boolean => a === b || (a !== a && b !== b);

// rollupBuckets over the list (only `dept`'s buckets when given), from the cache when the key matches.
function cachedCrewRollup(
  buckets: CrewBucket[],
  dept: CrewProfession | undefined,
  contrib: (sig: CrewSignature) => Record<string, number>,
  cache: CrewRollupCacheEntry | null,
  mults: readonly number[] | null,
): Record<string, number> {
  if (cache !== null && mults !== null) {
    for (const row of cache.rows) {
      if (row.dept !== dept) continue;
      let i = 0;
      while (i < mults.length && sameMult(row.mults[i], mults[i])) i++;
      if (i === mults.length) return row.rollup;
    }
  }
  const rollup = rollupBuckets(dept === undefined ? buckets : buckets.filter((b) => b.profession === dept), contrib);
  if (cache !== null && mults !== null) {
    if (cache.rows.length >= CREW_ROLLUP_CACHE_ROWS) cache.rows.shift();
    // Frozen: a shared rollup is read only (rawShipCrewContribution copies it into its own map).
    cache.rows.push({ dept, mults, rollup: Object.freeze(rollup) });
  }
  return rollup;
}

// The UN-amplified crew contribution (the pre-E4b body of shipCrewContribution, unchanged).
// CP-4's rest fix round (user 2026-11-11 "Flight Deck's own only"): `dept` keeps only that department's OWN sources in
// the map: its complement crew (buckets and assigned notables of that profession) and the officer heading it (the seat
// DEPARTMENT_OF_SEAT names), the way officerCombatProfile gives each seat's bonuses its own department's facet. Every
// amplifier still reads the whole ship (the Crew Effectiveness lift sums every bucket; the quarters, Strength and
// captain multipliers are per bucket), so a source counts exactly what it counts in the full map. The captain's racial,
// the other seats (the XO included) and the other departments' crew are left out. Absent = the full map, unchanged.
function rawShipCrewContribution(state: GameState, ship: ShipInstance, hullBonus: boolean, dept?: CrewProfession): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (key: string, value: number): void => {
    if (value === 0) return;
    out[key] = (out[key] ?? 0) + value;
  };

  // --- Crew MODULES (Phase 1b): the installed quarters/bridge modules AMPLIFY the crew stack. Both
  // are null for the universal no-module case, which is what keeps this function byte-identical to the
  // pre-module path: quartersMod null -> the rollup uses the SAME contributionForSignature reference
  // (identical iteration + accumulation order, so no float drift), and bridgeMod null -> the officer
  // multiplier is exactly 1 (x * 1 === x). A module's effect scales with its own rarity/quality
  // (crewModules.ts), per the capacity principle (capacity handled separately in resolveCrew).
  const quartersMod = installedQuartersModule(state, ship);
  const bridgeMod = installedBridgeModule(state, ship);

  // --- Complement + assigned NOTABLE crew: the bucket rollup is keyed by the crew.* vocabulary. A
  // quarters module scales each bucket's contribution by its division's effectiveness multiplier
  // (division-focused boosts its own division at the others' cost; general boosts every division
  // uniformly). With NO module we pass contributionForSignature UNCHANGED, so the rollup is
  // byte-identical to before.
  //
  // GL-1: a NOTABLE crew member assigned to THIS ship (assignedShipId === ship.id, the same authority
  // as officer seating) sits on top of the fungible bucket bulk and contributes exactly like a single
  // crew of its signature, folded through the SAME contrib (so a quarters module amplifies it by
  // division too). ADDITIVE-NEUTRAL: with no assigned notable the bucket list IS the complement's own
  // array (same reference, same iteration + accumulation order), so this stays byte-identical to the
  // pre-GL-1 path for every ship without a pinned notable, and the offline==live parity is preserved
  // (a pure function of state).
  const complement = ship.complement;
  const baseBuckets = complement?.buckets ?? [];
  const assignedNotables = state.notableCrew.filter((n) => (n.assignedShipId ?? null) === ship.id);
  const buckets: CrewBucket[] =
    assignedNotables.length > 0
      ? [
          ...baseBuckets,
          ...assignedNotables.map((n) => ({
            profession: n.profession,
            rarity: n.rarity,
            rank: n.rank,
            race: n.race,
            buff1Id: n.buff1Id,
            buff2Id: n.buff2Id,
            ...(n.buff3Id !== undefined ? { buff3Id: n.buff3Id } : {}),
            count: 1,
          })),
        ]
      : baseBuckets;
  // E-CREW 0.14.0 (Task 21): the STRENGTH facet. Each department head's Strength (plus the XO's share)
  // multiplies that division's complement buffs, composed with the quarters module's division multiplier.
  // null when no department has a Strength facet (every all-10 bridge), so the fold below stays the exact
  // pre-Task-21 path. Every crew.* consumer reads this one map, so a division pool that goes live later
  // (Task 23) inherits the facet with no extra wiring.
  const strength = buckets.length > 0 ? departmentStrengthMultipliers(state, ship) : null;
  // WR-5c: the commanding captain's Inspiring Leader and Legendary Captain scale every complement buff (exactly 1
  // without them, so the fold below stays the pre-WR-5c path); its Mentor and Legendary Captain scale the officers.
  const captain = commandingCaptain(state, ship);
  const complementMult = captainComplementMult(captain);
  const officerOutput = captainOfficerOutputMult(captain);
  if (buckets.length > 0) {
    // CP-13 (OC-13): the hull family's division lift rides the quarters multiplier (a fresh reading, or a stamped run).
    const liftSpec = hullBonus ? hullSpecOf(ship) : undefined;
    const scaledPath = quartersMod !== null || strength !== null || complementMult !== 1;
    // One division's whole multiplier (quarters x Strength x the captain's complement multiplier).
    const multOf = (profession: CrewProfession): number => {
      const quarters = quartersMod ? quartersProfessionMultiplier(quartersMod, profession, liftSpec) : 1;
      return (strength ? quarters * strength[profession] : quarters) * complementMult;
    };
    const contrib = scaledPath
      ? (sig: CrewSignature): Record<string, number> => {
          const mult = multOf(sig.profession);
          const base = contributionForSignature(sig);
          if (mult === 1) return base; // no change for this division: keep the base map
          const scaled: Record<string, number> = {};
          for (const k of Object.keys(base)) scaled[k] = base[k] * mult;
          return scaled;
        }
      : contributionForSignature;
    // E1: the rollup cache, used only for the complement's own stored list (a merged notable makes a fresh list).
    const cache = assignedNotables.length === 0 ? crewRollupCacheEntry(buckets) : null;
    const mults = cache === null ? null : scaledPath ? CREW_PROFESSIONS.map(multOf) : ALL_DIVISIONS_UNSCALED;
    const rollup = cachedCrewRollup(buckets, undefined, contrib, cache, mults);
    // CP-2 (OC-3): Crew Effectiveness ("healthy crew work better", D26). The complement's own crew.crewEffectiveness
    // (the Medical buff and the Earth-born per-head racial, already through the quarters and Strength multipliers
    // above) plus every assigned officer's Earth-born racial lifts every OTHER complement key by
    // crewEffectivenessMultiplier (D23 curve). It never scales itself, and the officers' own bonuses (added below) are
    // not scaled. Exactly 1 without it, and then every value is added as before (no float op).
    const lift = crewEffectivenessMultiplier((rollup[EFFECTIVENESS_KEY] ?? 0) + officerEffectivenessRacials(state, ship, bridgeMod, officerOutput));
    // CP-4's rest fix round: with `dept`, only that department's crew are added (at the whole ship's lift).
    const kept = dept === undefined ? rollup : cachedCrewRollup(buckets, dept, contrib, cache, mults);
    for (const key of Object.keys(kept)) add(key, lift === 1 || key === EFFECTIVENESS_KEY ? kept[key] : kept[key] * lift);
  }

  // --- Senior Staff officers assigned to THIS ship (assignedShipId is the assignment authority).
  const hullSpec = hullSpecOf(ship);
  for (const officer of state.officers) {
    if (officer.assignedShipId !== ship.id) continue;
    // CP-4's rest fix round: with `dept`, only the officer heading it.
    if (dept !== undefined && DEPARTMENT_OF_SEAT[officer.seat] !== dept) continue;
    // A BRIDGE module amplifies this officer's whole output (both bonuses + the racial). 1 with no
    // bridge module, so the multiply is a no-op and the pre-module numbers are preserved exactly.
    // WR-5c: x the captain's officer output (Mentor, Legendary Captain), exactly 1 without them.
    const officerMult = officerOutputMultiplier(bridgeMod, officer, hullSpec, officerOutput);
    // Each of the two rolled bonuses. ⚠️ officer.bonuses[i].magnitude is ALREADY rank-scaled: the
    // generator/promotion bake officerRankMagnitudeFactor(rank) into the stored magnitude (seniorStaff.ts
    // rollCandidate/strengthenBonus), so it is used AS-IS here. Re-multiplying by the rank factor would
    // double-scale it. The bonus's ship-level effect is looked up from the catalog (its officer.* statKey)
    // and mapped onto its crew.* equivalent; a bonus whose system has no consumer yet maps to null (dormant).
    for (const bonus of officer.bonuses) {
      const def = getSeniorStaffBonusById(bonus.id);
      if (!def) continue; // unknown id contributes nothing (defensive; content is closed today)
      const crewKey = OFFICER_STATKEY_TO_CREW[def.statKey];
      if (!crewKey) continue; // no crew.* consumer yet -> dormant
      add(crewKey, bonus.magnitude * officerMult);
    }
    // The officer's strong racial (crew.* keyed already, seniorStaff magnitude).
    const racial = officerRacialBonus(officer);
    add(racial.statKey, racial.magnitude * officerMult);
  }

  // WR-6 (OC-A43, "Same as an officer"): the commanding captain's racial, at the officer magnitude x CAPTAIN_RACIAL_SCALE.
  // The captain is not an officer, so neither the bridge module nor its own Mentor scales it. Nothing without a race.
  // CP-4's rest fix round: the captain sits no department's seat, so a `dept` map leaves it out.
  const captainRacial = dept === undefined ? captainRacialBonus(captain) : undefined;
  if (captainRacial) add(captainRacial.statKey, captainRacial.magnitude);

  // E-CREW 0.14.0 (Task 21): the Operations department's CONSTITUTION facet, its share of a shorter
  // post-mission turnaround: it rides the officer-only turnaround key (faster unloading, applyOfficerLifts)
  // beside Veteran Instincts' unload half. add() skips a 0, so an all-10 bridge writes nothing.
  // CP-4's rest fix round: it is Operations' own, so a `dept` map keeps it only for Operations.
  if (dept === undefined || dept === "operations") add(OFFICER_TURNAROUND_KEY, departmentFacet(state, ship, "operations", "constitution"));

  return out;
}

const EFFECTIVENESS_KEY = CREW_STAT_KEYS.crewEffectiveness;

// CP-2 (OC-3): the Crew Effectiveness the officers assigned to `ship` add through their racial (Earth-born), at the
// officer magnitude, bridge-module amp included exactly as the officer fold below applies it. 0 without one. Pure.
// FR-C crew lane I1: x the captain's officer output too (Mentor, Legendary Captain), through the SAME officerOutputMultiplier
// the officer fold and the display use, so the lift the card shows is the lift that acts. Exactly 1 without them.
function officerEffectivenessRacials(state: GameState, ship: ShipInstance, bridgeMod: ReturnType<typeof installedBridgeModule>, officerOutput: number): number {
  let total = 0;
  for (const officer of state.officers) {
    if (officer.assignedShipId !== ship.id) continue;
    const racial = officerRacialBonus(officer);
    if (racial.statKey !== EFFECTIVENESS_KEY || racial.magnitude === 0) continue;
    total += racial.magnitude * officerOutputMultiplier(bridgeMod, officer, hullSpecOf(ship), officerOutput);
  }
  // WR-6: an Earth-born commanding captain's racial lifts the complement the same way (unamplified, see the fold).
  const captainRacial = captainRacialBonus(commandingCaptain(state, ship));
  if (captainRacial && captainRacial.statKey === EFFECTIVENESS_KEY) total += captainRacial.magnitude;
  return total;
}

// The summed magnitude of every rolled officer bonus whose catalog statKey is `statKey`, across the officers
// assigned to `ship`, amplified by the ship's bridge module exactly as rawShipCrewContribution amplifies
// them (the stored magnitude is already rank-scaled; never re-scaled here). For an officer bonus whose
// consumer reads it DIRECTLY rather than through the crew.* map: E-CREW Task 14 reads Evasive Command
// ("officer.evasion") here for the expedition encounter chance, and Task 20 reads every direct bonus here
// (see the OFFICER_STATKEY_TO_CREW null rows and the helpers below). 0 with no such officer. PURE.
export function officerBonusTotal(state: GameState, ship: ShipInstance, statKey: string): number {
  const bridgeMod = installedBridgeModule(state, ship);
  const hullSpec = hullSpecOf(ship);
  // WR-5c: the commanding captain's officer output (Mentor, Legendary Captain), exactly 1 without them.
  const officerOutput = captainOfficerOutputMult(commandingCaptain(state, ship));
  let total = 0;
  for (const officer of state.officers) {
    if (officer.assignedShipId !== ship.id) continue;
    for (const bonus of officer.bonuses) {
      if (getSeniorStaffBonusById(bonus.id)?.statKey !== statKey) continue;
      const officerMult = officerOutputMultiplier(bridgeMod, officer, hullSpec, officerOutput);
      total += bonus.magnitude * officerMult;
    }
  }
  return total === 0 ? 0 : museumOfficerAmp(state, total);
}

// CP-2 (OC-E8, user 2026-10-15 "Officers too"): the Museum's crewBonuses (Xeno 4-piece) amplifies the officer bonuses
// read DIRECTLY by their consumers exactly as it amplifies the crew map: x (1 + crewBonuses). An empty museum returns
// `value` itself (no float op), so a save without the set is unchanged. Pure.
function museumOfficerAmp(state: GameState, value: number): number {
  const amp = museumBonuses(state).crewBonuses;
  return amp === 0 ? value : value * (1 + amp);
}

// ============================================================================
// E-CREW 0.14.0 (Task 20): the officer bonuses read DIRECTLY by their consumers
// ============================================================================
//
// Direct reads (officerBonusTotal) carry the bridge-module amp and, since CP-2 (OC-E8, "Officers too"), the
// museum's crewBonuses amplification too, like the ship-stat lifts above that ride the crew map. The combat
// profile below applies the same museum factor to each combat bonus.

// One officer combat bonus on the ship, with the facets of the department it belongs to (E-CREW Task 21): the
// bonus `kind`, its magnitude (bridge-module amp included, exactly as officerBonusTotal sums it), and the
// Integrity + Constitution facets of the carrier's seat (officerStats.ts seatFacet). The PROFILE of a ship is
// these entries in officer order, then bonus order (the order officerBonusTotal sums in, so the folded totals
// are bit-identical to the Task 20 fold).
// "recharge" (Task 21 review calls) is the Engineering department's INTEGRITY facet itself: no bonus behind it,
// it only lifts the shield RECHARGE while the hull is below half (underFire.shield), so it never enters the
// folded base mods.
export type OfficerCombatKind = "weapons" | "shields" | "evasion" | "lift" | "recharge";
export interface OfficerCombatEntry {
  kind: OfficerCombatKind;
  magnitude: number;
  integrity: number;
  constitution: number;
}

const OFFICER_COMBAT_KIND_OF: Readonly<Record<string, OfficerCombatKind>> = {
  "officer.weaponEffectivenessMult": "weapons",
  "officer.shieldEffectivenessMult": "shields",
  "officer.evasion": "evasion",
  [OFFICER_ALL_STATS_KEY]: "lift",
};

// The ship's officer combat PROFILE (see OfficerCombatEntry). Empty with no combat bonus aboard. PURE.
export function officerCombatProfile(state: GameState, ship: ShipInstance): OfficerCombatEntry[] {
  const bridgeMod = installedBridgeModule(state, ship);
  const hullSpec = hullSpecOf(ship);
  // CP-2 (OC-E8): the museum's crewBonuses on the officer combat bonuses (0 with an empty museum: no float op), read
  // only once a combat bonus is found (most ships carry none).
  let museumAmp: number | undefined;
  const out: OfficerCombatEntry[] = [];
  const facets = new Map<SeniorStaffSeat, { integrity: number; constitution: number }>();
  // WR-5c: the commanding captain's officer output (Mentor, Legendary Captain), exactly 1 without them.
  const officerOutput = captainOfficerOutputMult(commandingCaptain(state, ship));
  for (const officer of state.officers) {
    if (officer.assignedShipId !== ship.id) continue;
    for (const bonus of officer.bonuses) {
      const statKey = getSeniorStaffBonusById(bonus.id)?.statKey;
      const kind = statKey ? OFFICER_COMBAT_KIND_OF[statKey] : undefined;
      if (!kind) continue;
      const officerMult = officerOutputMultiplier(bridgeMod, officer, hullSpec, officerOutput);
      let f = facets.get(officer.seat);
      if (!f) {
        f = { integrity: seatFacet(state, ship, officer.seat, "integrity"), constitution: seatFacet(state, ship, officer.seat, "constitution") };
        facets.set(officer.seat, f);
      }
      if (museumAmp === undefined) museumAmp = museumBonuses(state).crewBonuses;
      const magnitude = museumAmp === 0 ? bonus.magnitude * officerMult : bonus.magnitude * officerMult * (1 + museumAmp);
      out.push({ kind, magnitude, integrity: f.integrity, constitution: f.constitution });
    }
  }
  // E-CREW (Task 21 review calls): Engineering's Integrity, faster shield recharge below half hull. Appended
  // only when non-zero, so an all-10 bridge's profile is the Task 20 one.
  const engineering = departmentFacet(state, ship, "engineering", "integrity");
  if (engineering > 0) out.push({ kind: "recharge", magnitude: engineering, integrity: 0, constitution: 0 });
  return out;
}

// Fold a combat profile into OfficerCombatMods `hoursOut` hours into a run (E-CREW Task 21). Each entry is
// first RAMPED by its department's Constitution (x (1 + constitutionRamp(facet, hoursOut)); 0 hours or no
// Constitution = the bare magnitude), then summed per kind exactly as Task 20 summed them. The INTEGRITY facet
// becomes `underFire`: the extra the folded mods gain when every entry is also x (1 + its Integrity facet),
// present only when it is non-zero. undefined when the profile has no non-zero combat bonus (so the caller
// never stores an all-zero record). With every facet 0 the result is bit-identical to Task 20's fold. PURE.
export function officerCombatModsFromProfile(profile: readonly OfficerCombatEntry[], hoursOut: number = 0): OfficerCombatMods | undefined {
  const base = { weapons: 0, shields: 0, evasion: 0, lift: 0 };
  const steady = { weapons: 0, shields: 0, evasion: 0, lift: 0 };
  let anySteady = false;
  let recharge = 0;
  for (const e of profile) {
    if (e.kind === "recharge") {
      recharge += e.magnitude;
      continue;
    }
    const ramp = constitutionRamp(e.constitution, hoursOut);
    const m = ramp === 0 ? e.magnitude : e.magnitude * (1 + ramp);
    base[e.kind] += m;
    if (e.integrity > 0 && m !== 0) {
      anySteady = true;
      steady[e.kind] += m * (1 + e.integrity);
    } else {
      steady[e.kind] += m;
    }
  }
  const folded = foldCombatTotals(base);
  if (!folded && !(recharge > 0)) return undefined;
  if (!anySteady && !(recharge > 0)) return folded;
  // Engineering's recharge alone (no combat bonus aboard) still needs a record to carry it: all-zero mods.
  const mods = folded ?? { weaponDamage: 0, shield: 0, hull: 0, evasion: 0 };
  const s = anySteady ? foldCombatTotals(steady)! : mods;
  const shieldSteady = (1 + s.shield) / (1 + mods.shield);
  const underFire = {
    weaponDamage: (1 + s.weaponDamage) / (1 + mods.weaponDamage) - 1,
    shield: recharge > 0 ? shieldSteady * (1 + recharge) - 1 : shieldSteady - 1,
    evasion: s.evasion - mods.evasion,
  };
  if (underFire.weaponDamage === 0 && underFire.shield === 0 && underFire.evasion === 0) return folded;
  return { ...mods, underFire };
}

// Task 20's fold of the four summed kinds into OfficerCombatMods (undefined when all four are 0). Inspiring
// Leader's "every ship stat" covers the combat pools too, compounding with the seat bonus ((1 + w)(1 + i) - 1).
function foldCombatTotals(t: { weapons: number; shields: number; evasion: number; lift: number }): OfficerCombatMods | undefined {
  const { weapons, shields, evasion, lift } = t;
  if (weapons === 0 && shields === 0 && evasion === 0 && lift === 0) return undefined;
  return {
    weaponDamage: lift === 0 ? weapons : (1 + weapons) * (1 + lift) - 1,
    shield: lift === 0 ? shields : (1 + shields) * (1 + lift) - 1,
    hull: lift,
    evasion,
  };
}

// The ship's Senior Staff combat bonuses (model.ts OfficerCombatMods), or undefined when the ship has none
// (so the caller never stores an all-zero record and a no-officer battle stays byte-identical). Weapons and
// Shield Command read ONLY officers (D12: officers are EXEMPT from the "crew never double-dips weapons /
// shields" rule; the Complement stays excluded). Inspiring Leader's "every ship stat" covers the combat
// pools too. E-CREW Task 21: folded through the officers' combat PROFILE at 0 hours (a dispatch: no
// Constitution ramp yet), carrying the Integrity extras as `underFire`. PURE.
export function officerCombatMods(state: GameState, ship: ShipInstance): OfficerCombatMods | undefined {
  return officerCombatModsFromProfile(officerCombatProfile(state, ship), 0);
}

// The Shipyard repair speed-up from the ship's officers: Rapid Recovery ("faster Shipyard hull repair") +
// Veteran Instincts (the repair half of "unload + repair windows"). tick.ts shipRepairDurationTicks divides
// the repair by (1 + this), a D23 divisor (never 0, each point worth a little less). 0 with neither. PURE.
// E-CREW 0.14.0 (Task 21): plus the Engineering department's CONSTITUTION facet (its share of a shorter
// post-mission turnaround), added to the same divisor only when non-zero (an all-10 bridge is unchanged).
export function officerRepairSpeedBonus(state: GameState, ship: ShipInstance): number {
  const bonus = officerBonusTotal(state, ship, "officer.repairRateMult") + officerBonusTotal(state, ship, OFFICER_TURNAROUND_KEY);
  const constitution = departmentFacet(state, ship, "engineering", "constitution");
  return constitution === 0 ? bonus : bonus + constitution;
}

// Command Presence ("the ship's mission output: materials and credits from its runs"): the share every
// delivered haul and credit award of this ship's runs grows by (economyTick). 0 without it. PURE.
export function officerMissionOutputBonus(state: GameState, ship: ShipInstance): number {
  return officerBonusTotal(state, ship, "officer.shipOutputMult");
}

// ============================================================================
// Complement and Acquisition CP-2: the complement's ship-side consumers read off the crew map
// ============================================================================
//
// Each reads the ship's finished crew map (shipCrewContribution: complement + racials, Crew Effectiveness, the
// quarters module, the Strength facet and the museum's crewBonuses all applied), so these keys inherit every
// amplifier the live complement keys already get. 0 without the key, and the ship* sums below then return the
// officer value itself, so a ship without these buffs reads exactly what it read before CP-2.

// Damage Control (crew.hullRepairRate, plus the Stheni racial) and the repair half of Mission Turnaround
// (crew.missionTurnaround): the complement's share of the repair speed-up. Pure.
// CP-13: `hullBonus` as in shipCrewContribution (a ship out on a run dispatched before CP-13 reads no division lift).
export function crewRepairSpeedBonus(state: GameState, ship: ShipInstance, hullBonus = true): number {
  if (!carriesCrewKey(state, ship, CREW_STAT_KEYS.hullRepairRate) && !carriesCrewKey(state, ship, CREW_STAT_KEYS.missionTurnaround)) return 0;
  const crew = shipCrewContribution(state, ship, museumBonuses(state), hullBonus);
  return (crew[CREW_STAT_KEYS.hullRepairRate] ?? 0) + (crew[CREW_STAT_KEYS.missionTurnaround] ?? 0);
}

// The crew-map sources of each crew.* key: the buffs that target it and the races whose racial does (catalog
// data, built once). A ship carries the key only if a bucket or an assigned notable holds one of those buffs or
// races, or an assigned officer is of one of those races (officer bonuses map through OFFICER_STATKEY_TO_CREW,
// none of whose targets are read by the CP-2 consumers). A fast, exact guard: economyTick reads the output share
// every tick, and most ships carry no such key, so the full map is built only when one could be non-zero.
// KEEP IN STEP: this source list is hand-copied from what contributionForSignature (crew.ts) folds, the buff pools
// getCrewBuffById reads (crewBuffs.ts BUFF_BY_ID: CREW_PROFESSION_BUFFS + SECOND_LEVEL_EXCLUSIVE) plus each race's
// racialBonus. A crew buff added outside those pools, or a new crew-map source on a guarded key, would read 0 here.
// complementShipBuffs.test.ts "the carriesCrewKey guard sees every catalog source" sweeps every source of every
// guarded key; a new guarded consumer (for example OC-E12) adds its key to that sweep.
const KEY_SOURCES: ReadonlyMap<string, { buffs: ReadonlySet<string>; races: ReadonlySet<string> }> = (() => {
  const out = new Map<string, { buffs: Set<string>; races: Set<string> }>();
  const of = (key: string) => {
    let e = out.get(key);
    if (!e) out.set(key, (e = { buffs: new Set(), races: new Set() }));
    return e;
  };
  for (const def of [...Object.values(CREW_PROFESSION_BUFFS).flat(), ...SECOND_LEVEL_EXCLUSIVE]) of(def.statKey).buffs.add(def.id);
  for (const [race, def] of Object.entries(CREW_RACES)) of(def.racialBonus.statKey).races.add(race);
  return out;
})();

function carriesCrewKey(state: GameState, ship: ShipInstance, key: string): boolean {
  const src = KEY_SOURCES.get(key);
  if (!src) return false;
  const holds = (b: { buff1Id: string; buff2Id: string | null; buff3Id?: string; race: string }): boolean =>
    src.buffs.has(b.buff1Id) || (b.buff2Id !== null && src.buffs.has(b.buff2Id)) || (b.buff3Id !== undefined && src.buffs.has(b.buff3Id)) || src.races.has(b.race);
  if (ship.complement?.buckets.some((b) => b.count > 0 && holds(b))) return true;
  if (state.notableCrew.some((n) => (n.assignedShipId ?? null) === ship.id && holds(n))) return true;
  if (src.races.size === 0) return false;
  if (state.officers.some((o) => o.assignedShipId === ship.id && src.races.has(o.race))) return true;
  // WR-6 (OC-A43): the commanding captain carries its race's racial on this ship too (rawShipCrewContribution adds it),
  // so a Stheni or Belter captain alone must pass the guard.
  const captainRace = commandingCaptain(state, ship)?.race;
  return captainRace !== undefined && src.races.has(captainRace);
}

// The whole repair speed-up every repair reads: the Shipyard divisor (tick.ts shipRepairDurationTicks divides the
// repair by 1 + this, a D23 divisor: never 0, each point worth a little less) and the Ground Ops field repair
// (frozen at dispatch, shipScanEvents.ts ShipEventBattle.repairSpeed). Officers + complement. Pure.
export function shipRepairSpeedBonus(state: GameState, ship: ShipInstance, hullBonus = true): number {
  const officers = officerRepairSpeedBonus(state, ship);
  const crew = crewRepairSpeedBonus(state, ship, hullBonus);
  return crew === 0 ? officers : officers + crew;
}

// Crew Output Multiplier (crew.crewOutputMult, OC-E3 "More mission + patrol haul"): the complement's share of the
// mission output every delivered haul and credit award grows by. Pure.
// CP-13: `hullBonus` as in shipCrewContribution (a run dispatched before CP-13 reads no division lift).
export function crewMissionOutputBonus(state: GameState, ship: ShipInstance, hullBonus = true): number {
  if (!carriesCrewKey(state, ship, CREW_STAT_KEYS.crewOutputMult)) return 0;
  return shipCrewContribution(state, ship, museumBonuses(state), hullBonus)[CREW_STAT_KEYS.crewOutputMult] ?? 0;
}

// The whole mission output share economyTick applies (extraction / survey / transport deliveries and patrol wave
// loot, through the existing whole-unit chanceRound streams; no new stream): Command Presence + Crew Output
// Multiplier, one additive share. Loot is not battle power, so D12 holds. Pure.
// CP-13: `hullBonus` false for a run dispatched before CP-13 (its stamp), so its output share reads as it did.
export function shipMissionOutputBonus(state: GameState, ship: ShipInstance, hullBonus = true): number {
  const officers = officerMissionOutputBonus(state, ship);
  const crew = crewMissionOutputBonus(state, ship, hullBonus);
  return crew === 0 ? officers : officers + crew;
}

// Deck Handling (crew.droneHandling: the Flight Deck buff and the Belter racial; complement plan CP-4, OC-1 "Faster
// drone replenish"): the share a patrol cycle's drone squadrons replenish faster by, droneReplenishRate x (1 + it) banked
// in whole units (combat/droneDefense.ts replenishUnits),
// never drone damage (D12: the complement never feeds weapons or shields). Frozen when the cycle starts
// (PatrolMissionState.deckHandling). A complement buff stacks with headcount (bounded by the hull's crew cap), so it
// stays linear like every other complement buff. 0 without the key. Pure.
// CP-13: `hullBonus` false for a patrol relaunched from a run dispatched before CP-13 (no division lift).
export function shipDeckHandling(state: GameState, ship: ShipInstance, hullBonus = true): number {
  if (!carriesCrewKey(state, ship, CREW_STAT_KEYS.droneHandling)) return 0;
  return Math.max(0, shipCrewContribution(state, ship, museumBonuses(state), hullBonus)[CREW_STAT_KEYS.droneHandling] ?? 0);
}

// CP-4's rest fix round (user 2026-11-11 "Flight Deck's own only": "match the other Integrity bonuses"): the Flight
// Deck's OWN Deck Handling, the part of shipDeckHandling its own crew and the Pilot bring (rawShipCrewContribution with
// `dept`, every amplifier included: the quarters module, Strength, Crew Effectiveness, the bridge module, the captain's
// officer output and the museum's crewBonuses). Belter officers in other seats (the XO included), Belter crew in other
// departments and a Belter captain are not in it. 0 without the key. Pure.
export function shipFlightDeckDeckHandling(state: GameState, ship: ShipInstance, hullBonus = true): number {
  if (!carriesCrewKey(state, ship, CREW_STAT_KEYS.droneHandling)) return 0;
  const own = scaleCrewContribution(rawShipCrewContribution(state, ship, hullBonus, "flightDeck"), museumBonuses(state).crewBonuses);
  return Math.max(0, own[CREW_STAT_KEYS.droneHandling] ?? 0);
}

// CP-4's rest (user 2026-11-10 "Build it"; fix round, user 2026-11-11 "Flight Deck's own only"): the Deck Handling the
// Flight Deck's Integrity adds while the hull is below half, the department's facet (the Pilot's, plus the XO's share)
// x the Flight Deck's OWN Deck Handling above, like every Integrity row gives a seat's facet to that seat's bonuses only.
// Frozen per patrol cycle (PatrolMissionState.deckHandlingSteady); the cycle's squadrons then replenish at Deck Handling
// + it below half hull (combat/bridge.ts applyDeckHandling). 0 without the facet or without the Flight Deck's own
// Deck Handling. [PROVISIONAL] magnitude: the facet's first-pass 1% per point above 10. Pure.
export function shipFlightDeckIntegrityDeckHandling(state: GameState, ship: ShipInstance, hullBonus = true): number {
  const facet = departmentFacet(state, ship, "flightDeck", "integrity");
  if (!(facet > 0)) return 0;
  const own = shipFlightDeckDeckHandling(state, ship, hullBonus);
  return own > 0 ? facet * own : 0;
}

// Survey Aptitude (crew.surveyAptitude: the Science buff and the Vael and Outer-Colony racials; complement plan CP-3,
// OC-4 "Faster scans"): adds to the expedition's scanSpeedBonus (the scan rate x (1 + it)), frozen at dispatch. 0
// without the key. Pure.
export function shipSurveyAptitude(state: GameState, ship: ShipInstance): number {
  if (!carriesCrewKey(state, ship, CREW_STAT_KEYS.surveyAptitude)) return 0;
  return Math.max(0, shipCrewContribution(state, ship)[CREW_STAT_KEYS.surveyAptitude] ?? 0);
}

// Complement plan CP-3 (Ground Ops complement consumers): the four ground keys, each read at Ground Ops dispatch and
// frozen on the run (expedition.ts; written only when non-zero), so a crew change mid-run never reshapes it:
//   Away-Team Protection (crew.awayTeamProtection, Security): every Security member's max HP x (1 + it)
//                         (Expedition.squadHpBonus, gambit.ts buildRosterCombatants).
//   Counter-Infiltration (crew.counterInfiltration, Security; OC-E1 "Resist enemy debuffs"): the squad's resist to
//                         every debuff the enemy lands (Expedition.squadDebuffResist, gambit.ts squadDebuffResistShare).
//   Triage               (crew.triage, Medical): adds to the run's squadTriage (Fleet Triage's field), so a medic's
//                         heals and every member's first aid grow.
//   Prevent a Crew Loss  (crew.preventCrewLoss, the exclusive pool; OC-E2 "Shorter bay time"): a share of the medical
//                         bay's care divisor for injuries (GroundOpsFactors.preventLossShare, medicalBay.ts).
// Each is 0 without the key. Pure.
function groundCrewKey(state: GameState, ship: ShipInstance, key: string): number {
  if (!carriesCrewKey(state, ship, key)) return 0;
  return Math.max(0, shipCrewContribution(state, ship)[key] ?? 0);
}
export const shipAwayTeamProtection = (state: GameState, ship: ShipInstance): number => groundCrewKey(state, ship, CREW_STAT_KEYS.awayTeamProtection);
export const shipCounterInfiltration = (state: GameState, ship: ShipInstance): number => groundCrewKey(state, ship, CREW_STAT_KEYS.counterInfiltration);
export const shipCrewTriage = (state: GameState, ship: ShipInstance): number => groundCrewKey(state, ship, CREW_STAT_KEYS.triage);
export const shipPreventCrewLoss = (state: GameState, ship: ShipInstance): number => groundCrewKey(state, ship, CREW_STAT_KEYS.preventCrewLoss);

// ============================================================================
// The single crew-boosted derived-stats helper (the ONE consumers route through)
// ============================================================================

// A ship's derived stats WITH its crew folded in: the pure hull+equipment fold, overlaid with the
// ship's combined crew contribution. This is the ONE function every consumer of a ship's derived stats
// (economyTick, patrol, dispatch gates, fuel/range) routes through, so crew is applied identically
// everywhere. PURE (reads state + the static tables). With no crew it equals shipDerivedStats(ship,
// equippedFor(...)) exactly (applyCrewOverlay returns base unchanged).
//
// Exploration 0.14.0 (Phase E4b): the account-level MUSEUM overlay is layered LAST, on top of the crew
// result (applyMuseumOverlay). The museum is read ONCE here off `state` and shared with the crew
// amplification (crewBonuses) so both read the same snapshot. Because every engine consumer (economyTick
// missions + patrol, dispatch gates, berths, expedition sensor snapshot) and the UI readout route through
// this one function, the museum's ship-stat bonuses land everywhere at once. With an empty museum both
// overlays are identity (same reference), so the result is byte-identical to E4a.
//
// E-MOD EM-4 (reactorSurplus.ts, user P3 "Speeds the drive"): the installed Reactor Core's unused output lifts the
// transit speed, LAST (it multiplies the finished speed, so its share is exactly effective / (the sheet without it)).
// `opts.reactorLift: false` reads the sheet without the lift: a captain mission or short-range run dispatched before
// EM-4 (no flag, gearWearEngine.ts runShipStats), and the readout's source split (its Reactor surplus bucket).
// WR-7 follow-up (OC-D5): `opts.favored: false` reads the installed pieces without the favored-spec bonus (model.ts
// withFavoredLines): a captain mission, short-range run or patrol cycle dispatched before it (no favoredSpec stamp).
// CP-13 (OC-13): `opts.hullBonus: false` reads the crew modules without their hull-family bonus (the sheet lines and the
// division lifts): a captain mission, short-range run or patrol cycle dispatched before CP-13 (no hullBonus stamp).
// Complement CP-14 (OC-16, OC-20): `opts.hullSensors: false` reads the ship without the hull's base sensors and the
// Science lift (applyScienceSensorLift): a captain mission or short-range run dispatched before CP-14 (no hullSensors
// stamp).
export function effectiveShipStats(state: GameState, ship: ShipInstance, opts: { reactorLift?: boolean; favored?: boolean; hullBonus?: boolean; hullSensors?: boolean } = {}): ShipDerivedStats {
  const favored = opts.favored !== false;
  const hullBonus = opts.hullBonus !== false;
  const hullSensors = opts.hullSensors !== false;
  // WR-5a: the commanding captain's Prospector nodes, LAST (Overloaded Holds' overflow is a share of the finished hold).
  // WR-5c: then the same captain's Keen Sensors (a multiplier on the finished sensors; the Prospector lifts never
  // touch sensors, so the order between the two is immaterial).
  const captain = commandingCaptain(state, ship);
  const stats = applyCaptainSensors(applyCaptainOverlay(shipStatsBeforeCaptain(state, ship, favored, hullBonus, hullSensors), captainShipLifts(captain)), captainSensorsMult(captain));
  return opts.reactorLift === false ? stats : applyReactorDrive(state, ship, stats, favored, hullBonus, hullSensors);
}

// ============================================================================
// Complement CP-14 (G6 part 1): the Science amplification of a ship's sensors
// ============================================================================
//
// User 2026-10-16, OC-20 "Proposed numbers (Recommended)" and OC-21 "Multiply (Recommended)": the ship's Science
// division and its Science officer each multiply the sensors the hull and the installed Sensor Suite give (the flat
// sum), on top of which the museum, the officers' Inspiring Leader, the Explorer bridge line and the captain's Keen
// Sensors multiply too (each its own factor; today's pattern, so their order never changes the result):
//   Science crew     x (1 + SCIENCE_SENSOR_CREW_SHARE x ln(1 + heads / SCIENCE_SENSOR_CREW_KNEE)): unbounded and concave
//                    (D23, never a cap); 25 heads +5.5%, 100 heads +12.9%, 750 heads +27.5%. Heads are the Science
//                    division's complement plus the Science notables assigned to the ship.
//   Science officer  x (1 + SCIENCE_SEAT_SENSOR_LIFT x the officer's rank factor x their output multiplier): +12% at
//                    Ensign, growing with rank (seniorStaff.ts officerRankMagnitudeFactor: Cadet 10.2% to Commander
//                    21%), times what lifts every officer's output: the bridge module (Focused Command on an explorer
//                    or prospector hull, whose role seats include Science; Balanced and Flag Command on any hull) and
//                    the captain's Mentor and Legendary Captain. One seated officer is a bounded source, so it stays
//                    linear like every other officer lift.
// A ship with no sensors stays at 0 (both are multipliers). Exactly 1 with neither, which returns the sheet itself.
export const SCIENCE_SENSOR_CREW_SHARE = 0.08;
export const SCIENCE_SENSOR_CREW_KNEE = 25;
export const SCIENCE_SEAT_SENSOR_LIFT = 0.12;

// The Science division's headcount aboard `ship`: its complement buckets plus its assigned Science notables. Pure.
export function scienceCrewHeads(state: GameState, ship: ShipInstance): number {
  let heads = 0;
  for (const b of ship.complement?.buckets ?? []) if (b.profession === "science" && b.count > 0) heads += b.count;
  for (const n of state.notableCrew) if ((n.assignedShipId ?? null) === ship.id && n.profession === "science") heads += 1;
  return heads;
}

// The Science crew's share for `heads` (0 at 0 heads; unbounded, concave). Pure.
export function scienceCrewSensorLift(heads: number): number {
  return heads > 0 && Number.isFinite(heads) ? SCIENCE_SENSOR_CREW_SHARE * Math.log1p(heads / SCIENCE_SENSOR_CREW_KNEE) : 0;
}

export interface ScienceSensorLifts {
  crew: number;
  seat: number;
}

// The two Science shares on `ship` (each 0 without its source, and both 0 while the CP-14 switch is off). Pure.
export function scienceSensorLifts(state: GameState, ship: ShipInstance): ScienceSensorLifts {
  if (!HULL_SENSORS_SWITCH.live) return { crew: 0, seat: 0 };
  const crew = scienceCrewSensorLift(scienceCrewHeads(state, ship));
  let seat = 0;
  let bridgeMod: ReturnType<typeof installedBridgeModule> | undefined;
  let officerOutput: number | undefined;
  for (const officer of state.officers) {
    if (officer.assignedShipId !== ship.id || officer.seat !== "science") continue;
    if (bridgeMod === undefined) bridgeMod = installedBridgeModule(state, ship);
    if (officerOutput === undefined) officerOutput = captainOfficerOutputMult(commandingCaptain(state, ship));
    const officerMult = officerOutputMultiplier(bridgeMod, officer, hullSpecOf(ship), officerOutput);
    seat += SCIENCE_SEAT_SENSOR_LIFT * officerRankMagnitudeFactor(officer.rank) * officerMult;
  }
  return { crew, seat };
}

// sensors x (1 + crew) x (1 + seat). Returns `stats` itself with no share or no sensors (the byte-identical guarantee).
// PURE.
export function applyScienceSensorLift(stats: ShipDerivedStats, lifts: ScienceSensorLifts): ShipDerivedStats {
  if ((lifts.crew === 0 && lifts.seat === 0) || !(stats.sensors > 0)) return stats;
  return { ...stats, sensors: stats.sensors * (1 + lifts.crew) * (1 + lifts.seat) };
}

// The crewed sheet with the Science lift on `ship`. A sheet with no sensors skips reading the lifts at all (a pure
// shortcut: applyScienceSensorLift returns such a sheet itself whatever the lifts). PURE.
function scienceLiftedSheet(state: GameState, ship: ShipInstance, crewed: ShipDerivedStats): ShipDerivedStats {
  return crewed.sensors > 0 ? applyScienceSensorLift(crewed, scienceSensorLifts(state, ship)) : crewed;
}

// The CP-14 stamp a run dispatched now on `ship` writes, when the run reads sensors (`reads`: a survey mission, every
// short-range run): 1 when the hull's base sensors or the Science lift move the ship's sensors, else undefined (so a
// ship they do not touch stores exactly what it stored before). Only a stamped run's sheet reads them, so a run in
// flight at the update plays as it did; the ship's crew, officers and gear are locked while it is out (crewLock.ts; a
// promotion, still allowed, only scales a seated Science officer's lift, and a seated one already stamped the run), so
// an unstamped run's sensors could not have moved anyway. PURE.
export function hullSensorsStamp(state: GameState, ship: ShipInstance, reads: boolean): 1 | undefined {
  if (!HULL_SENSORS_SWITCH.live || !reads) return undefined;
  const now = effectiveShipStats(state, ship).sensors;
  const before = effectiveShipStats(state, ship, { hullSensors: false }).sensors;
  return now !== before ? 1 : undefined;
}

// E-MOD EM-4: the installed Reactor Core's drive effect on the finished sheet. Transit speed x the surplus lift, then
// NEVER SLOWER (user 2026-10-23 "Never slower (Recommended)": a crafted core's speed can never drop below what the same
// ship gets with its Standard-Issue core; the core's mass only eats into the surplus bonus): when the lifted speed is
// below the speed of the same ship with this core weightless and no lift (exactly the Standard-Issue core's sheet: it
// weighs 0 and supplies 0, and a core carries no transit line), that speed is the ship's. The leg lifts (Fast
// Departure / Fast Return) multiply this sweeping speed, so both legs, the voyage and the combat speed all take it.
// Returns `stats` itself without a core, with the Standard-Issue core and while the test switch is off (the
// byte-identical guarantee). PURE.
function applyReactorDrive(state: GameState, ship: ShipInstance, stats: ShipDerivedStats, favored: boolean, hullBonus: boolean, hullSensors: boolean): ShipDerivedStats {
  if (!REACTOR_LIFT_SWITCH.live) return stats;
  const core = equippedFor(state, ship.id).find((p) => p.slotType === "reactorCore");
  if (core === undefined) return stats;
  return reactorDriveFold(stats, core, reactorSurplusSpeedLift(shipReactorSurplus(state, ship)), () => {
    const weightless = { ...state, equipment: state.equipment.map((e) => (e.id === core.id ? { ...e, mass: 0 } : e)) };
    return effectiveShipStats(weightless, ship, { reactorLift: false, favored, hullBonus, hullSensors }).transitSpeedMult;
  });
}

// E-MOD EM-4: the one drive rule both sheets share (the crew-inclusive one above and the gear-only one below): the
// sheet's speed x `lift`, floored at `floorSpeed()` (the same sheet with the core weightless and no lift). The core's
// own drag on the sheet, (1 + drag M) / (1 + drag (M - m)): a lift clearly above it is already faster than the floor,
// so the floor fold is skipped; otherwise it is folded exactly (no ratio rounding). PURE.
function reactorDriveFold(stats: ShipDerivedStats, core: EquipmentInstance, lift: number, floorSpeed: () => number): ShipDerivedStats {
  const lifted = lift === 1 ? stats : { ...stats, transitSpeedMult: stats.transitSpeedMult * lift };
  if (!(core.mass > 0)) return lifted;
  const others = Math.max(0, stats.mass - core.mass);
  const drag = (1 + MASS_SPEED_DRAG * stats.mass) / (1 + MASS_SPEED_DRAG * others);
  if (lift > drag * (1 + 1e-9)) return lifted;
  const floor = floorSpeed();
  return lifted.transitSpeedMult >= floor ? lifted : { ...stats, transitSpeedMult: floor };
}

// E-MOD EM-4 (review 2026-10-23): the GEAR-ONLY sheet (model.ts shipDerivedStats: hull and installed pieces, no crew)
// with the Reactor Core's drive rule, for readouts that compare loadouts gear against gear (Ship Systems' install
// compare and its gear note), so a crafted core never shows as slower there either. The surplus reads the gross draw
// (no crew power efficiency: the gear-only scope), the floor the same pieces with the core weightless. Every other
// field is shipDerivedStats' own. The same object without a core, with the Standard-Issue core and while the test
// switch is off. PURE.
// WR-7 follow-up (OC-D5): a fresh reading (a loadout as a dispatch now would read it), so a favored piece folds its
// favored-spec lines on this hull.
export function gearSheetWithReactorDrive(ship: ShipInstance, pieces: EquipmentInstance[]): ShipDerivedStats {
  const stats = shipDerivedStats(ship, pieces, { favored: true });
  if (!REACTOR_LIFT_SWITCH.live) return stats;
  const core = pieces.find((p) => p.slotType === "reactorCore");
  if (core === undefined) return stats;
  const mods = equipmentStatMods(pieces);
  const other = SHIP_TYPES[ship.typeKey].basePowerOutput + mods.modulePowerOutput;
  const surplus = Math.min(mods.powerOutput, Math.max(0, other + mods.powerOutput - mods.totalPowerDraw));
  return reactorDriveFold(stats, core, reactorSurplusSpeedLift(surplus), () => shipDerivedStats(ship, pieces.map((p) => (p.id === core.id ? { ...p, mass: 0 } : p)), { favored: true }).transitSpeedMult);
}

// E-MOD EM-4: the installed Reactor Core's UNUSED power, min(the reactor's own output, max(0, output - net draw)),
// exactly shipPower.ts shipPowerBudget(...).reactorSurplus (emodEm4.test.ts holds the two equal). The hull's own base
// power and a module's output are never surplus, so a ship without a crafted Reactor Core has none. PRISTINE gear (the
// reactor is outside the wear view and no view moves a draw). FAST PATH: power efficiency only ever lowers the draw,
// so a draw the hull's own output (and module output) covers leaves the whole reactor idle, and the crew fold is
// skipped (every live ship under P1). PURE.
export function shipReactorSurplus(state: GameState, ship: ShipInstance): number {
  const pieces = equippedFor(state, ship.id);
  if (!pieces.some((p) => p.slotType === "reactorCore")) return 0;
  const mods = equipmentStatMods(pieces);
  const reactor = mods.powerOutput;
  if (!(reactor > 0)) return 0;
  const other = SHIP_TYPES[ship.typeKey].basePowerOutput + mods.modulePowerOutput;
  const gross = mods.totalPowerDraw;
  if (gross <= other) return reactor;
  const efficiency = Math.max(0, shipCrewContribution(state, ship)[CREW_STAT_KEYS.powerEfficiency] ?? 0);
  return Math.min(reactor, Math.max(0, other + reactor - netPowerDraw(gross, efficiency)));
}

// WR-8 (0.14.0, combat/combatRules.ts): the combat rules stamp a run starting now writes for `ship`: its combat speed
// from its sheet transit speed (gear, crew, museum, officers, captain, mass) relative to its hull's own base speed
// (combatSpeedFor), and its installed Reactor Core's and FTL drive's quality (the combat system pools). undefined only
// while the test switch is off. PURE.
// E-MOD EM-3 (0.14.0): and its power supply percent (combat/power.ts powerSupplyPercent, from shipNetPowerTotals: the
// pristine output against the net draw), stored only when below 100.
// WR-7 follow-up (OC-D5): `favored` false for a patrol cycle relaunched from a run dispatched before the favored-spec
// bonus (its speed reads the pieces as stored).
// CP-13: `hullBonus` false likewise (a patrol relaunched from a run dispatched before CP-13: no General bridge speed).
export function shipCombatRulesStamp(state: GameState, ship: ShipInstance, favored = true, hullBonus = true): CombatRulesStamp | undefined {
  const hullBase = SHIP_TYPES[ship.typeKey]?.transitSpeedMult ?? 1;
  const gear = equippedFor(state, ship.id);
  const quality = (slotType: string): number => gear.find((p) => p.slotType === slotType)?.quality ?? 0;
  const power = shipNetPowerTotals(state, ship);
  return newCombatRulesStamp(
    combatSpeedFor(effectiveShipStats(state, ship, { favored, hullBonus }).transitSpeedMult, hullBase),
    quality("reactorCore"),
    quality("ftlDrive"),
    powerSupplyPercent(power.output, power.draw),
  );
}

// E-MOD EM-2 / EM-3: the whole ship's power OUTPUT (the hull's basePowerOutput + the Reactor Core lines + Passive module
// output) and NET draw (after power efficiency), PRISTINE gear only (wear is never read, gear wear design 4.3). Lives
// here (beside netPowerDraw and the crew fold) so both the install gate (shipPower.ts shipPowerTotals reads it) and the
// combat stamp above read ONE fold without an import cycle. FAST PATH: power efficiency only ever LOWERS the draw, so a
// ship whose gross draw is within its output is within budget whatever its crew, and the crew fold is skipped (`draw`
// is then the GROSS draw: exact for the gate and for a supply percent, which is 100 either way). PURE.
export function shipNetPowerTotals(state: GameState, ship: ShipInstance): { output: number; draw: number } {
  const mods = equipmentStatMods(equippedFor(state, ship.id));
  const output = SHIP_TYPES[ship.typeKey].basePowerOutput + mods.powerOutput + mods.modulePowerOutput;
  const gross = mods.totalPowerDraw;
  if (gross <= output) return { output, draw: gross };
  const efficiency = Math.max(0, shipCrewContribution(state, ship)[CREW_STAT_KEYS.powerEfficiency] ?? 0);
  return { output, draw: netPowerDraw(gross, efficiency) };
}

// effectiveShipStats WITHOUT the captain overlays: the gear fold, the crew, the museum and the officer facets. The
// ship readout's source split reads it (its Captain bucket is effective minus this, Keen Sensors included). PURE.
// CP-13 (OC-13): then the installed bridge module's hull-family lines (applyHullFamilyLines), unless `hullBonus` is false.
// CP-14 (OC-16, OC-20): the hull's base sensors (in the gear fold) and the Science lift (after the crew, before the
// museum), unless `hullSensors` is false.
export function shipStatsBeforeCaptain(state: GameState, ship: ShipInstance, favored = true, hullBonus = true, hullSensors = true): ShipDerivedStats {
  const base = shipDerivedStats(ship, equippedFor(state, ship.id), { favored, hullSensors });
  const museum = museumBonuses(state);
  const crewed = applyCrewOverlay(base, shipCrewContribution(state, ship, museum, hullBonus));
  const sensed = hullSensors ? scienceLiftedSheet(state, ship, crewed) : crewed;
  const lined = hullBonus ? applyHullFamilyLines(applyMuseumOverlay(sensed, museum), hullFamilyBridgeLines(state, ship)) : applyMuseumOverlay(sensed, museum);
  return applyOfficerFacetStats(lined, state, ship);
}

// CP-13: shipStatsBeforeCaptain without the bridge module's hull-family sheet lines (the division lifts kept): the ship
// readout's source split reads it (its Hull bonus bucket is shipStatsBeforeCaptain minus this). PURE.
export function shipStatsBeforeHullLines(state: GameState, ship: ShipInstance): ShipDerivedStats {
  const base = shipDerivedStats(ship, equippedFor(state, ship.id), { favored: true });
  const museum = museumBonuses(state);
  const crewed = applyCrewOverlay(base, shipCrewContribution(state, ship, museum, true));
  return applyOfficerFacetStats(applyMuseumOverlay(scienceLiftedSheet(state, ship, crewed), museum), state, ship);
}

// CP-13 (OC-13, crewModules.ts HULL_FAMILY_MODULE_BONUS): the bridge module's hull-family lines on the sheet, each its own
// (1 + line) factor on the value it names: FTL transit speed and unload speed (General), extraction yield (Prospector),
// sensors (Explorer; 0 sensors stay 0). The Tactician weapon line is a combat line (combat/bridge.ts). No bridge
// module, or no sheet line on the hull, returns `stats` itself (the byte-identical guarantee). PURE.
export function applyHullFamilyLines(stats: ShipDerivedStats, lines: HullFamilyBridgeLines | null): ShipDerivedStats {
  if (lines === null) return stats;
  const { transitSpeed, unloadSpeed, extractionYield, sensors } = lines;
  if (transitSpeed === 0 && unloadSpeed === 0 && extractionYield === 0 && sensors === 0) return stats;
  return {
    ...stats,
    ...(transitSpeed !== 0 ? { transitSpeedMult: stats.transitSpeedMult * (1 + transitSpeed) } : {}),
    ...(unloadSpeed !== 0 ? { unloadSpeedMult: (stats.unloadSpeedMult ?? 1) * (1 + unloadSpeed) } : {}),
    ...(extractionYield !== 0 ? { extractionYieldMult: stats.extractionYieldMult * (1 + extractionYield) } : {}),
    ...(sensors !== 0 ? { sensors: stats.sensors * (1 + sensors) } : {}),
  };
}

// WR-5c (captain secondary talent surveySensors1 Keen Sensors, OC-A1 "Always multiply"): sensors x `mult`. Exactly 1
// without the node, which returns `stats` itself (the byte-identical guarantee); 0 sensors stay 0. PURE.
export function applyCaptainSensors(stats: ShipDerivedStats, mult: number): ShipDerivedStats {
  return mult === 1 ? stats : { ...stats, sensors: stats.sensors * mult };
}

// WR-5a (0.14.0): the commanding captain's secondary-tree ship-stat lifts (captainSecondaryEffects.ts
// captainShipLifts; OC-A1 / OC-A2). Each "+X%" node compounds as its own (1 + x) factor on the value it names:
//   Prospector's Eye  -> extractionYieldMult x (1 + y)
//   Efficient Haul    -> extractionSpeedMult x (1 + s)  (effectiveMissionDef shortens the extracting phase)
//   Quartermaster     -> cargoCapacity x (1 + c)         (counts toward the mission cargo gates)
//   Fuel Discipline   -> (1 + engineEfficiency) x (1 + e) (the reach factor; burn reads the same value)
//   Rapid Turnaround  -> unloadSpeedMult x (1 + u)       (missions; frozen into the Ground Ops offload at dispatch)
//   Overloaded Holds  -> cargoCapacity x (1 + o) more, with unloadCargoCapacity = the hold before the overflow,
//                        so the overflow unloads at no extra time.
// A field is written only when its lift is non-zero, and no lift at all returns `base` itself (a captain with no
// Prospector node changes nothing, the byte-identical guarantee). PURE.
export function applyCaptainOverlay(base: ShipDerivedStats, lifts: CaptainShipLifts): ShipDerivedStats {
  const { extractionYield, extractionSpeed, cargo, engineEfficiency, unloadSpeed, overflow } = lifts;
  if (extractionYield === 0 && extractionSpeed === 0 && cargo === 0 && engineEfficiency === 0 && unloadSpeed === 0 && overflow === 0) return base;
  const hold = cargo === 0 ? base.cargoCapacity : base.cargoCapacity * (1 + cargo);
  return {
    ...base,
    cargoCapacity: overflow === 0 ? hold : hold * (1 + overflow),
    ...(overflow !== 0 ? { unloadCargoCapacity: hold } : {}),
    ...(extractionYield !== 0 ? { extractionYieldMult: base.extractionYieldMult * (1 + extractionYield) } : {}),
    ...(extractionSpeed !== 0 ? { extractionSpeedMult: (base.extractionSpeedMult ?? 1) * (1 + extractionSpeed) } : {}),
    ...(engineEfficiency !== 0 ? { engineEfficiency: (1 + base.engineEfficiency) * (1 + engineEfficiency) - 1 } : {}),
    ...(unloadSpeed !== 0 ? { unloadSpeedMult: (base.unloadSpeedMult ?? 1) * (1 + unloadSpeed) } : {}),
  };
}

// E-CREW 0.14.0 (Task 21 review calls): the two officer stat facets effectiveMissionDef reads off the stats,
// so the engine and every mission readout (which all route through effectiveShipStats) agree on the phase
// lengths: the Flight Deck's Constitution (the return leg ramp) and the Operations Integrity (the full-hold
// unload). Each is set only when non-zero, so the SAME object comes back for an all-10 bridge. PURE.
function applyOfficerFacetStats(stats: ShipDerivedStats, state: GameState, ship: ShipInstance): ShipDerivedStats {
  const returnLeg = departmentFacet(state, ship, "flightDeck", "constitution");
  const fullHold = departmentFacet(state, ship, "operations", "integrity");
  if (returnLeg === 0 && fullHold === 0) return stats;
  return {
    ...stats,
    ...(returnLeg > 0 ? { returnLegConstitution: returnLeg } : {}),
    ...(fullHold > 0 ? { fullHoldUnloadIntegrity: fullHold } : {}),
  };
}

// ============================================================================
// The MUSEUM overlay (pure), Exploration 0.14.0 Phase E4b
// ============================================================================
//
// Folds the account-level museum's SHIP-STAT bonuses (fractions, relics.ts museumBonuses) onto a ship's
// derived stats, multiplicatively, AFTER the crew overlay (the museum is fleet-wide, so it scales the
// crew-boosted number):
//
//   cargoCapacity   -> cargoCapacity        x (1 + b)
//   transitSpeed    -> transitSpeedMult     x (1 + b)
//   miningYield     -> extractionYieldMult  x (1 + b)
//   sensors         -> sensors              x (1 + b)   (0 stays 0: the museum amplifies fitted sensors)
//   extractionSpeed -> extractionSpeedMult  x (1 + b)   (read by effectiveMissionDef, which shortens the
//                                                        extracting PHASE; set only when b != 0, so a
//                                                        museum without it never adds the optional field)
//
// ADDITIVE-NEUTRAL: when every ship-relevant bonus is 0 this returns the SAME base reference (no clone),
// the byte-identical guarantee applyCrewOverlay also gives. The other museum stats (research, crafting,
// salvage, expedition, extraction odds, crew amplification) are wired at their own seams, not here.
export function applyMuseumOverlay(
  base: ShipDerivedStats,
  museum: Readonly<Record<MuseumStat, number>>,
): ShipDerivedStats {
  const cargo = museum.cargoCapacity;
  const transit = museum.transitSpeed;
  const mining = museum.miningYield;
  const sensors = museum.sensors;
  const extraction = museum.extractionSpeed;
  if (cargo === 0 && transit === 0 && mining === 0 && sensors === 0 && extraction === 0) return base;
  return {
    ...base,
    cargoCapacity: base.cargoCapacity * (1 + cargo),
    transitSpeedMult: base.transitSpeedMult * (1 + transit),
    extractionYieldMult: base.extractionYieldMult * (1 + mining),
    sensors: base.sensors * (1 + sensors),
    ...(extraction !== 0 ? { extractionSpeedMult: (base.extractionSpeedMult ?? 1) * (1 + extraction) } : {}),
  };
}

// ============================================================================
// The per-tick crew engine (deterministic, offline==live)
// ============================================================================

// A stable, per-save transport seed derived from the officer roster seed so the transport crew stream
// is deterministic per save yet decorrelated from the officer candidate stream. Pure.
function transportSeedFor(state: GameState): number {
  return (Math.imul((state.seniorStaffSeed >>> 0) ^ 0x27d4eb2f, 0x165667b1) ^ 0x9e3779b9) >>> 0;
}

// Increment missionsCompleted for every officer whose assigned ship completed one or more mission
// cycles this tick (the per-ship counts the economy tick collected). Feeds the promotion gates. PURE:
// returns a fresh officers array (or the SAME reference when no completion touched an assigned officer).
// The cycle counts are the closed-form cyclesCompleted/routesCompleted the mission loop already sums, so
// this counter is closed-form (one big call == many small) AND per-tick safe (it feeds nothing that
// changes a stat mid-span; promotion is a discrete player action, never auto-applied in the tick).
// WR-5c: `multOf` is the ship's promotion multiplier (its commanding captain's Drillmaster,
// captainExplorerEffects.ts shipPromotionMult); every increment is x it. Absent or 1 = the plain count.
export function foldOfficerMissionCompletions(
  officers: SeniorStaffOfficer[],
  completionsByShip: Map<string, number>,
  multOf?: (shipId: string) => number,
): SeniorStaffOfficer[] {
  if (completionsByShip.size === 0) return officers;
  let changed = false;
  const next = officers.map((o) => {
    if (o.assignedShipId === null) return o;
    const inc = completionsByShip.get(o.assignedShipId);
    if (!inc) return o;
    changed = true;
    const mult = multOf ? multOf(o.assignedShipId) : 1;
    return { ...o, missionsCompleted: o.missionsCompleted + (mult === 1 ? inc : inc * mult) };
  });
  return changed ? next : officers;
}

// One call's promotion counter increments for one ship: the counted kinds, and `crewSeconds`, the seconds the ship
// was out on a run (crewHours accrues from them in whole milliseconds, SeniorStaffOfficer.crewHoursMs).
export type PromotionIncrements = Partial<Record<Exclude<PromotionObjectiveKind, "crewHours">, number>> & { crewSeconds?: number };

// WR-4 (B4, OC-E10): add per-ship promotion counter increments (crewHours, shipsDestroyed, personnelAchievement)
// to the optional promotionCounters of every officer assigned to that ship. The counters start at 0 (an absent map
// or key reads 0) and nothing is backfilled (user: "Start at 0"). PURE: a fresh officers array, or the SAME
// reference when no increment touches an assigned officer, so a save with no officers aboard is byte-identical.
// WR-5c: `multOf` as in foldOfficerMissionCompletions (Drillmaster x every increment; absent or 1 = unchanged).
// crewHours determinism fix (2026-10-30): crewSeconds adds round(seconds x mult x 1000) WHOLE milliseconds to
// crewHoursMs (a pre-fix save's float hours carried over first, officerCrewHoursMs, and dropped): integer adds, so one
// call over a span, any chunking of it and 1 s steps land on the same counter (seconds are whole, Drillmaster's
// factor has at most three decimals). CREW_HOURS_MS_SWITCH off (test only): the float hours as before.
export function foldOfficerPromotionCounters(
  officers: SeniorStaffOfficer[],
  incByShip: ReadonlyMap<string, PromotionIncrements>,
  multOf?: (shipId: string) => number,
): SeniorStaffOfficer[] {
  if (incByShip.size === 0) return officers;
  let changed = false;
  const next = officers.map((o) => {
    if (o.assignedShipId === null) return o;
    const inc = incByShip.get(o.assignedShipId);
    if (!inc) return o;
    const counters: Partial<Record<PromotionObjectiveKind, number>> = { ...(o.promotionCounters ?? {}) };
    const mult = multOf ? multOf(o.assignedShipId) : 1;
    let touched = false;
    let crewHoursMs: number | undefined = o.crewHoursMs;
    for (const [key, amount] of Object.entries(inc) as [keyof PromotionIncrements, number][]) {
      if (!(amount > 0)) continue;
      touched = true;
      if (key === "crewSeconds") {
        if (CREW_HOURS_MS_SWITCH.live) {
          crewHoursMs = officerCrewHoursMs(o) + Math.round(amount * mult * 1000);
          delete counters.crewHours;
        } else {
          const hours = amount / 3600;
          counters.crewHours = (counters.crewHours ?? 0) + (mult === 1 ? hours : hours * mult);
        }
        continue;
      }
      counters[key] = (counters[key] ?? 0) + (mult === 1 ? amount : amount * mult);
    }
    if (!touched) return o;
    changed = true;
    if (crewHoursMs === undefined) return { ...o, promotionCounters: counters };
    // One shape however the increments were chunked (the counters, a map left empty by the dropped float left out,
    // then crewHoursMs, both last), so one call and many small ones serialize alike.
    const { promotionCounters: _counters, crewHoursMs: _ms, ...rest } = o;
    return { ...rest, ...(Object.keys(counters).length > 0 ? { promotionCounters: counters } : {}), crewHoursMs };
  });
  return changed ? next : officers;
}

// Deliver due crew transports into the pool + auto-crew PASSIVE ships, ONCE per whole tick. Returns a
// NEW state (crewPool + lastTransportWindow + ships updated) or the SAME state reference when there is
// nothing to do. Deterministic + offline-safe:
//   - Transports: deliverDueTransports keys on a gameTimeSeconds window accumulator, so one big offline
//     span delivers the exact backlog the equivalent live ticks would (parity), advancing
//     lastTransportWindow. No RNG on the economy stream (its own seeded PRNG is separate).
//   - Auto-crew: RNG-FREE, top-rank-down within the command-structure caps, deterministic in
//     (pool order, hull, complement). ACTIVE-mode ships are left untouched (the player curates them),
//     and so is a passive ship that is crew-locked (OC-11, out on a run); assigned notables count as
//     occupants (CP-8).
//
// SAME-REFERENCE NO-OP FAST PATH: when no transport window is due AND the pool is empty (the universal
// crew-free / early-game case), there is nothing to deliver or assign, so it returns `state` unchanged
// and a save with no crew activity is byte-identical to before this phase.
//
// CP-21 PERF GUARD (close-out review 2026-11-11; a pure optimization, no outcome changes: crewPoolGuardGoldens.test.ts
// pins whole states captured before it). Once every passive berth is full, each transport stays in the pool, so after a
// long stretch the pool holds thousands of groups, and an offline catch-up runs one economyTick per second. Three skips,
// each provably a no-op of the full fill below:
//   1) no window due: the pool is used as it is (deliverDueTransports would only copy it), and when no ship took
//      anyone the SAME state comes back, so the pool keeps its reference from tick to tick;
//   2) berths full: a ship whose bulk plus assigned notables already reach its total berths (complementTotalCap with its
//      quarters bonus) can take no one (remainingCapacityForSignature is never above the total's room), so it is
//      skipped before the pool is copied;
//   3) nothing changed since a fill that took no one: the filler is a pure function of (pool, hull, the complement with
//      its notables, the quarters bonus, the cap template and lean order), and adding crew only lowers every cap's room,
//      so once a ship took nobody from a pool it takes nobody from that same pool again. NO_FILL_MEMO remembers that
//      per complement object (weakly, never saved: after a load the first tick fills in full and remembers again).
//      A transport, a transfer, a salvage or any ship ahead of it taking crew makes a new pool; a send back, a quarters
//      install, a mode switch or a cap switch changes the key; so the ship is filled in full again.
//
// HOMEWORLD RESERVE (user 2026-11-12; homeworldReserve.ts): a passive ship fills from the pool first, then from the
// reserve with the same filler, and after the fill of every tick the surplus no berth in the fleet can take moves from
// the pool to the reserve (the sweep memoizes per pool list, so an idle pool is not re-scanned). The guard covers the reserve too: the fast path needs it empty,
// an empty pool skips a ship only with an empty reserve, and the memo key holds the reserve's reference and length (a
// draw, a sweep or a roster draw makes a new list). With the reserve empty everything is the fill it always was.
type NoFillMemo = {
  pool: CrewBucket[];
  poolLength: number;
  reserve: CrewBucket[];
  reserveLength: number;
  typeKey: ShipInstance["typeKey"];
  bonus: number;
  structure: CommandStructure;
  lean: readonly CrewProfession[];
  notables: string;
  headcount: number;
};
const NO_FILL_MEMO = new WeakMap<NonNullable<ShipInstance["complement"]>, NoFillMemo>();

// Staging freeze perf pass (2026-11-14; no outcome change): a ship's bulk headcount, remembered per bucket LIST. Every
// crew write makes a new list (the bucket helpers never edit one in place), so a list's headcount never changes; a full
// fleet no longer re-sums every ship's groups on every tick of a catch-up. Weak, never saved.
const BULK_HEADCOUNT = new WeakMap<CrewBucket[], number>();
function bulkHeadcount(buckets: CrewBucket[]): number {
  let n = BULK_HEADCOUNT.get(buckets);
  if (n === undefined) {
    n = totalCrew(buckets);
    BULK_HEADCOUNT.set(buckets, n);
  }
  return n;
}

// WELCOME BATCH: every open berth in the fleet, every ship whatever its mode or run (its total berths with its quarters
// bonus, less its bulk and its assigned notables, never below zero). Pure.
function openBerthsOf(state: GameState): number {
  let open = 0;
  for (const ship of state.ships) {
    const aboard =
      totalCrew(ship.complement?.buckets ?? []) + state.notableCrew.filter((n) => (n.assignedShipId ?? null) === ship.id).length;
    open += Math.max(0, complementTotalCap(ship.typeKey, quartersCapacityBonus(state, ship)) - aboard);
  }
  return open;
}

// Step 1 of resolveCrew with a window due: the backlog, or for a save that takes the welcome batch only the most recent
// transports that fill every open berth once (after the crew already in the pool and the reserve). Pure.
function deliverTransportsOrWelcome(state: GameState, reserveIn: CrewBucket[]): { pool: CrewBucket[]; lastWindow: number } {
  // WR-6 (OC-B3): Civic Charter's extra crew per transport (exactly the base batch without it).
  const batchSize = transportBatchSize(state);
  const fromWindow = takesWelcomeBatch(state.lastTransportWindow, state.gameTimeSeconds)
    ? welcomeTransportMarker(
        state.gameTimeSeconds,
        welcomeTransportCount(openBerthsOf(state), totalCrew(state.crewPool) + totalCrew(reserveIn), batchSize),
      )
    : state.lastTransportWindow;
  return deliverDueTransports(transportSeedFor(state), state.crewPool, fromWindow, state.gameTimeSeconds, batchSize);
}

// FR-C A1-2 (QA 2026-11-14): the WELCOME BATCH, seat by seat. The old welcome delivered the most recent ordinary
// transports, sized by the fleet's TOTAL berths, and their random divisions and ranks did not match what the ships had
// open, so explorers sat half empty and the surplus was swept to the Homeworld reserve. Now:
//   - the crew already on hand (the pool, then the reserve) are seated first on the PASSIVE ships that are not
//     crew-locked, as many as can be seated (welcomeSeating.ts, rank- and division-aware: FR-C fix pass, since the
//     ship-by-ship top-rank-down fill stranded crew a later ship's seats could have held);
//   - each such ship's remaining open SEATS are then read by running the autoCrewShip filler over an unlimited supply of
//     every division and rank (so the seats follow the filler's own order: the lean division first, top rank down),
//     and one welcome crewmember is rolled per seat (generateComplementCrew with the division and rank pinned,
//     deterministic in the save's transport seed and a running seat index) and seated there directly;
//   - an ACTIVE or crew-locked ship takes nobody now (resolveCrew's rule): the crew still on hand are counted against
//     its open seats (seated only on paper), and crew are rolled into the pool only for the seats left, for the player
//     (or the ship's return) to place.
// The marker moves to now, so normal transports resume from the update on. Pure.
const WELCOME_SUPPLY = 1_000_000;
function welcomeSeat(state: GameState, reserveIn: CrewBucket[]): GameState {
  const current = transportWindowIndex(state.gameTimeSeconds);
  const supply: CrewBucket[] = [];
  for (const profession of CREW_PROFESSIONS) {
    const buff1Id = CREW_PROFESSION_BUFFS[profession][0]?.id ?? "";
    for (const rank of [8, 7, 6, 5, 4, 3, 2, 1] as const) {
      supply.push({ profession, rank, rarity: "standard", race: "earthBorn", buff1Id, buff2Id: null, count: WELCOME_SUPPLY });
    }
  }
  const seed = transportSeedFor(state);
  // Each ship's occupancy (bulk plus assigned notables, the fill rule) and whether it fills now.
  const rows = state.ships.map((ship) => {
    const notables = state.notableCrew.filter((n) => (n.assignedShipId ?? null) === ship.id);
    return {
      ship,
      mode: ship.complement?.mode ?? "passive",
      bonus: quartersCapacityBonus(state, ship),
      notables,
      occupancy: coalesceBuckets([...(ship.complement?.buckets ?? []), ...notables.map((n) => ({ ...notableSignature(n), count: 1 }))]),
      fills: (ship.complement?.mode ?? "passive") === "passive" && !shipCrewLocked(state, ship.id),
    };
  });
  // 1) The crew on hand: as many as the filling ships can seat, then (on paper) the others.
  const filling = rows.filter((r) => r.fills);
  const waiting = rows.filter((r) => !r.fills);
  const onHand = seatCrewOnHand(filling.map((r) => ({ typeKey: r.ship.typeKey, bonus: r.bonus, occupancy: r.occupancy })), [state.crewPool, reserveIn]);
  const onPaper = seatCrewOnHand(waiting.map((r) => ({ typeKey: r.ship.typeKey, bonus: r.bonus, occupancy: r.occupancy })), onHand.left);
  const seatedOf = new Map<string, CrewBucket[]>();
  filling.forEach((r, i) => seatedOf.set(r.ship.id, onHand.seated[i]));
  waiting.forEach((r, i) => seatedOf.set(r.ship.id, onPaper.seated[i]));
  // 2) The seats nobody on hand can take, one welcome crewmember each, in state.ships order.
  const forPool: { profession: CrewProfession; rank: CrewSignature["rank"] }[] = [];
  let seatIndex = 0;
  const ships = rows.map((r) => {
    const placed = seatedOf.get(r.ship.id) ?? [];
    const complement: NonNullable<ShipInstance["complement"]> = { buckets: placed.length > 0 ? foldTransportBatch(r.occupancy, placed) : r.occupancy, mode: r.mode };
    // The open seats, as the filler itself would take them from an unlimited supply.
    const ideal = autoCrewShip(supply, r.ship.typeKey, complement, r.bonus).complement.buckets;
    const seats: { profession: CrewProfession; rank: CrewSignature["rank"] }[] = [];
    for (const profession of CREW_PROFESSIONS) {
      for (const rank of [8, 7, 6, 5, 4, 3, 2, 1] as const) {
        const count = (bs: CrewBucket[]) => bs.reduce((n, b) => n + (b.profession === profession && b.rank === rank ? b.count : 0), 0);
        const open = count(ideal) - count(complement.buckets);
        for (let i = 0; i < open; i += 1) seats.push({ profession, rank });
      }
    }
    if (!r.fills) {
      forPool.push(...seats);
      return r.ship;
    }
    const batch = welcomeSeatBatch(seed, current, seats, seatIndex);
    seatIndex += seats.length;
    let buckets = batch.length === 0 ? complement.buckets : foldTransportBatch(complement.buckets, batch);
    for (const n of r.notables) buckets = removeFromBucketList(buckets, notableSignature(n), 1);
    const before = totalCrew(r.ship.complement?.buckets ?? []);
    return totalCrew(buckets) > before ? { ...r.ship, complement: { buckets, mode: r.mode } } : r.ship;
  });
  // What the filling ships did not take stays on hand (the crew seated on paper included): the pool's, then the reserve's.
  const [poolLeft, reserveLeft] = onHand.left;
  const poolBatch = welcomeSeatBatch(seed, current, forPool, seatIndex);
  const nextPool = poolBatch.length === 0 ? poolLeft : foldTransportBatch(poolLeft, poolBatch);
  const next: GameState = { ...state, ships, crewPool: nextPool, lastTransportWindow: current };
  return HOMEWORLD_RESERVE_SWITCH.live ? withHomeworldReserve(next, reserveLeft) : next;
}

// Lane 4 M8 (docs/qa/2026-11-13-fable-sweep-ledger.md): A CALL THAT SPANS TWO OR MORE TRANSPORT WINDOWS FILLS WINDOW BY
// WINDOW. 1 s steps deliver each window on the tick it opens and fill the passive ships from it (then sweep the surplus)
// before the next one arrives; one pass over the whole backlog instead fills from every window at once, so a ship with
// open berths took its crew in another order (the filler goes top rank down over the joined pool: a carrier home from a
// Repeat run kept different complement buckets). With `callStart` (economyTick passes the state its call began from, on
// a call longer than one tick) each owed window is resolved at its own opening instant, in order, and the call's own
// time last, exactly the sequence of 1 s steps. Each earlier window fills only the ships that were not crew-locked at
// the call's start: a run that ended inside the call is home only from an instant the call does not hold (economyTick
// splits the call at the whole tick any run comes home, a patrol, an extraction mission, a Short-Range run or an
// expedition: tick.ts PATROL_HOME_SPLIT_SWITCH, so the ship is home from the start of the part after it). A call of at
// most one tick (every production call), a welcome batch and one window or none resolve in one pass, exactly as before.
// ASSUMPTION (heldLocked): nothing inside economyTick LOCKS a ship. A ship is locked only by a player action between
// calls (a dispatch on a mission, a patrol or a Short-Range run, an expedition launch); inside a call a lock can only
// end. So a ship unlocked at the call's start stays unlocked through every earlier window, and holding the start's
// locked set is exact. A future in-call lock (an automatic dispatch, say) breaks this and must split the call there too.
// The test-only switch (patrolHomeSplitSwitch.fixture.ts): off, every call resolves in one pass. Live in the game.
export const CREW_WINDOW_FILL_SWITCH = { live: true };

export function resolveCrew(stateIn: GameState, callStart: GameState | null = null): GameState {
  if (callStart === null || !CREW_WINDOW_FILL_SWITCH.live) return resolveCrewOnce(stateIn, null);
  const now = stateIn.gameTimeSeconds;
  if (crewTransportsDue(stateIn.lastTransportWindow, now) < 2 || takesWelcomeBatch(stateIn.lastTransportWindow, now)) return resolveCrewOnce(stateIn, null);
  const lockedAtStart = new Set(callStart.ships.filter((ship) => shipCrewLocked(callStart, ship.id)).map((ship) => ship.id));
  let state = stateIn;
  for (let w = stateIn.lastTransportWindow + 1; w < transportWindowIndex(now); w += 1) {
    // Only the transports read the clock here: the window opens at its first second.
    state = { ...resolveCrewOnce({ ...state, gameTimeSeconds: w * TRANSPORT_WINDOW_SECONDS }, lockedAtStart), gameTimeSeconds: now };
  }
  return resolveCrewOnce(state, null);
}

// `heldLocked`: ships that take no crew in this pass whatever their state says (resolveCrew's earlier windows: the ships
// locked at the call's start; see the ASSUMPTION above CREW_WINDOW_FILL_SWITCH).
function resolveCrewOnce(stateIn: GameState, heldLocked: ReadonlySet<string> | null): GameState {
  // FR-C A1-2: a save that takes the welcome batch is welcomed seat by seat first (welcomeSeat); its marker is then at
  // now, so the rest of this pass runs as on any tick with no window due.
  const state =
    WELCOME_SEAT_SWITCH.live &&
    crewTransportsDue(stateIn.lastTransportWindow, stateIn.gameTimeSeconds) > 0 &&
    takesWelcomeBatch(stateIn.lastTransportWindow, stateIn.gameTimeSeconds)
      ? welcomeSeat(stateIn, HOMEWORLD_RESERVE_SWITCH.live ? homeworldReserveOf(stateIn) : NO_RESERVE)
      : stateIn;
  const due = crewTransportsDue(state.lastTransportWindow, state.gameTimeSeconds);
  // Homeworld reserve: with the switch off (test only) the reserve is neither drawn nor written.
  const reserveLive = HOMEWORLD_RESERVE_SWITCH.live;
  const reserveIn = reserveLive ? homeworldReserveOf(state) : NO_RESERVE;
  if (due === 0 && state.crewPool.length === 0 && reserveIn.length === 0) return state;

  // 1) Deliver the whole due backlog into the pool (advancing the window marker). CP-21: with none due, the pool and the
  //    marker are exactly what deliverDueTransports would return (a copy of the same groups, the same marker).
  //    WELCOME BATCH (staging freeze, user 2026-11-13): a save from before the crew layer, or one whose marker is further
  //    behind than any catch-up reaches, gets only the transports that fill every open berth once (transports.ts).
  const delivered =
    due === 0
      ? { pool: state.crewPool, lastWindow: state.lastTransportWindow }
      : deliverTransportsOrWelcome(state, reserveIn);

  // 2) Auto-crew every PASSIVE ship from the (post-delivery) pool, in state.ships order (monotonic,
  //    stable across save/load/offline). Each ship pulls min(available, remaining-cap) top-rank-down.
  let pool = delivered.pool;
  let reserve = reserveIn;
  let shipsChanged = false;
  const ships = state.ships.map((ship) => {
    const mode = ship.complement?.mode ?? "passive";
    // Active mode: player-curated, never auto-filled. OC-11 (user 2026-10-16, "Pause while out (Recommended)";
    // SUGGESTIONS 151 "Crew-allocation settings LOCK when a mission starts"): a passive ship that is crew-locked
    // (crewLock.ts shipCrewLocked: out on a mission or patrol, or on an expedition until it is claimed) takes no
    // crew either; it fills from the pool on the first tick after it returns or its run is claimed.
    if (mode !== "passive" || shipCrewLocked(state, ship.id) || heldLocked?.has(ship.id) === true) return ship;
    // CP-21: an empty pool (and an empty reserve) fills no one.
    if (pool.length === 0 && reserve.length === 0) return ship;
    const bulk = ship.complement?.buckets ?? [];
    const before = bulkHeadcount(bulk);
    // CP-8 (B23): every NOTABLE assigned to the ship holds one slot of its signature, so the filler's occupancy is
    // the bulk PLUS those notables (the applyRoster step (c) rule) and bulk plus notables never exceed a cap. The
    // notable slots are stripped back out afterward: ship.complement keeps only the fungible bulk. With no notable
    // aboard the complement goes in unchanged (the pre-CP-8 fill, byte-identical).
    const notables = state.notableCrew.filter((n) => (n.assignedShipId ?? null) === ship.id);
    // Phase 1b: a quarters module raises the hull's LOCKED base cap by its capacity bonus (fixed for
    // every module except Efficient, which scales with rarity/quality). autoCrewShip already threads
    // bonusCapacity through complementTotalCap / remainingCapacityForSignature, so passing it here is
    // all the auto-crew filler needs to fill the extra berths. 0 with no module (byte-identical fill).
    const bonus = quartersCapacityBonus(state, ship);
    // CP-21 skip 2: every berth full (bulk plus notables at or over the total), so nobody can move in.
    if (before + notables.length >= complementTotalCap(ship.typeKey, bonus)) return ship;
    // CP-21 skip 3: the same inputs took nobody last time.
    const notablesKey = notables.length === 0 ? "" : notables.map((n) => signatureKey(notableSignature(n))).join("|");
    const structure = commandStructureWithBonus(ship.typeKey, bonus);
    const lean = hullLeanDivisions(ship.typeKey);
    const memo = ship.complement ? NO_FILL_MEMO.get(ship.complement) : undefined;
    if (
      memo !== undefined &&
      memo.pool === pool &&
      memo.poolLength === pool.length &&
      memo.reserve === reserve &&
      memo.reserveLength === reserve.length &&
      memo.typeKey === ship.typeKey &&
      memo.bonus === bonus &&
      memo.structure === structure &&
      memo.lean === lean &&
      memo.notables === notablesKey &&
      memo.headcount === before
    ) {
      return ship;
    }
    const seeded =
      notables.length === 0
        ? ship.complement
        : { buckets: coalesceBuckets([...bulk, ...notables.map((n) => ({ ...notableSignature(n), count: 1 }))]), mode };
    const staffed = autoCrewShip(pool, ship.typeKey, seeded, bonus);
    let filled = staffed.complement;
    // Homeworld reserve: the berths the pool could not fill draw from the reserve (the same filler and caps).
    let reserveAfter = reserve;
    if (reserve.length > 0 && totalCrew(filled.buckets) < complementTotalCap(ship.typeKey, bonus)) {
      const drawn = autoCrewShip(reserve, ship.typeKey, filled, bonus);
      if (totalCrew(drawn.complement.buckets) > totalCrew(filled.buckets)) {
        filled = drawn.complement;
        reserveAfter = drawn.pool;
      }
    }
    if (notables.length > 0) {
      let buckets = filled.buckets;
      for (const n of notables) buckets = removeFromBucketList(buckets, notableSignature(n), 1);
      filled = { buckets, mode: filled.mode };
    }
    // autoCrewShip only ADDS crew, so a rise in headcount is the exact "crew moved in" signal. When
    // nothing moved, keep the original ship reference (avoids needless ref churn every tick).
    if (totalCrew(filled.buckets) > before) {
      pool = staffed.pool;
      reserve = reserveAfter;
      shipsChanged = true;
      return { ...ship, complement: filled };
    }
    // CP-21: nothing moved, so staffed.pool holds exactly the groups `pool` holds; keep `pool` (its reference is what the
    // memo and the next ship compare) and remember that this ship took nobody from it.
    if (ship.complement) {
      NO_FILL_MEMO.set(ship.complement, { pool, poolLength: pool.length, reserve, reserveLength: reserve.length, typeKey: ship.typeKey, bonus, structure, lean, notables: notablesKey, headcount: before });
    }
    return ship;
  });

  // CP-21 skip 1: nothing delivered and nobody moved, so the same state (the pool keeps its reference for the memo).
  //   Homeworld reserve: with no draw (none without a moved ship) the reserve is as it came in.
  const filledState: GameState =
    due === 0 && !shipsChanged
      ? state
      : { ...state, crewPool: pool, lastTransportWindow: delivered.lastWindow, ships: shipsChanged ? ships : state.ships };
  if (!reserveLive) return filledState;
  // Homeworld reserve: after the fill, the surplus no berth in the fleet can take moves to the reserve, against the ships
  // as they now stand (memoized per pool list, so an idle pool is not re-scanned). Swept after EVERY fill, not only at a
  // transport, so one call, 997 s chunks and 1 s steps leave the same pool and reserve (a call that crosses a window
  // and a ship's return would otherwise sweep at a different moment than the steps do).
  const swept = sweepSurplusToReserve(filledState, pool, reserve);
  let out = filledState;
  if (swept.pool !== pool) out = { ...out, crewPool: swept.pool };
  if (swept.reserve !== reserveIn) out = withHomeworldReserve(out === state ? { ...state } : out, swept.reserve);
  return out;
}
