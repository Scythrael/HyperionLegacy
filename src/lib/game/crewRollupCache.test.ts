// E1 (docs/qa/2026-11-17-phone-catchup-options.md, user 2026-12-03): the crew rollup cache in rawShipCrewContribution
// (crewOverlay.ts CREW_ROLLUP_CACHE_SWITCH) reuses a ship's bucket rollup while its inputs are unchanged. Two proofs:
//   1. its safety assumption: a crew bucket list (a ship's complement, the pool, the Homeworld reserve) is never
//      changed in place, so one array identity always holds one content. Every list is deep frozen and the game runs
//      over it (every 1 s step frozen again, so lists the run itself makes are checked too), plus the crew actions that
//      build new lists; a write to a frozen list throws in these strict-mode modules;
//   2. exactness: the cache on (cold and warm) equals the cache off, call by call over varied inputs (department
//      filter, quarters multiplier, hull bonus, a notable merged, a list replaced) and whole state over real runs.

import { afterEach, describe, expect, it } from "vitest";
import type { CrewBucket, GameState, NotableCrewMember, ShipInstance } from "./model";
import { CREW_ROLLUP_CACHE_SWITCH, shipCrewContribution, shipFlightDeckDeckHandling, crewRepairSpeedBonus, effectiveShipStats } from "./crewOverlay";
import { economyTick } from "./tick";
import { lcg, mixedFleet, oneCall, patrolFleet, steps } from "./patrolPerf.fixture";
import { signatureKey } from "./crew";
import { graduateStandout, sendBackNotable } from "./crewGraduation";
import { CREW_POOL, transferCrew } from "./crewTransfer";
import { withCp2Off } from "./complementCp2Switch.fixture";

const HOUR = 3600;
const SLOW = 180_000;

afterEach(() => {
  CREW_ROLLUP_CACHE_SWITCH.live = true;
});

// Every crew bucket list in the state, and each bucket in it, frozen in place.
function freezeCrewLists(s: GameState): GameState {
  const freezeList = (list: readonly CrewBucket[] | undefined): void => {
    if (!Array.isArray(list)) return;
    for (const b of list) Object.freeze(b);
    Object.freeze(list);
  };
  for (const ship of s.ships) freezeList(ship.complement?.buckets);
  freezeList(s.crewPool);
  freezeList(s.homeworldReserve);
  return s;
}

// The span in 1 s economyTick steps, every list frozen before each step.
function frozenSteps(s0: GameState, seconds: number): GameState {
  const rng = lcg(0x15);
  let s = freezeCrewLists(s0);
  for (let i = 0; i < seconds; i++) s = freezeCrewLists(economyTick(s, 1, rng));
  return s;
}

const withCacheOff = <T>(run: () => T): T => {
  const was = CREW_ROLLUP_CACHE_SWITCH.live;
  CREW_ROLLUP_CACHE_SWITCH.live = false;
  try {
    return run();
  } finally {
    CREW_ROLLUP_CACHE_SWITCH.live = was;
  }
};

const shipById = (s: GameState, id: string): ShipInstance => s.ships.find((x) => x.id === id)!;
const crewedShips = (s: GameState): ShipInstance[] => s.ships.filter((x) => (x.complement?.buckets.length ?? 0) > 0);

// Every reading that goes through rawShipCrewContribution (the full map, the Flight Deck's own map, and two consumers),
// for every crewed ship, both hull bonus readings.
function readings(s: GameState): unknown[] {
  const out: unknown[] = [];
  for (const ship of crewedShips(s)) {
    for (const hullBonus of [true, false]) {
      out.push(shipCrewContribution(s, ship, undefined, hullBonus));
      out.push(shipFlightDeckDeckHandling(s, ship, hullBonus));
      out.push(crewRepairSpeedBonus(s, ship, hullBonus));
    }
    out.push(effectiveShipStats(s, ship));
  }
  return out;
}

// Cold (each list first seen), warm (the same calls again) and off, all equal, compared exactly (Object.is per number).
function expectCacheExact(s: GameState, what: string): void {
  const cold = readings(s);
  const warm = readings(s);
  const off = withCacheOff(() => readings(s));
  expect(warm, `${what}: warm vs cold`).toStrictEqual(cold);
  expect(cold, `${what}: cache vs off`).toStrictEqual(off);
}

describe("E1 safety: crew bucket lists are never changed in place", () => {
  it("the mixed fleet (patrols, a defeat, an extraction, a repair pause, a transport window) runs over frozen lists", { timeout: SLOW }, () => {
    const s0 = mixedFleet();
    expect(crewedShips(s0).length).toBeGreaterThan(5);
    // 40 minutes crosses a crew transport window (1800 s), so resolveCrew's window fill runs on frozen lists.
    const s = frozenSteps(s0, 2400);
    expect(s.captains.filter((c) => c.mission?.kind === "patrol").length).toBeGreaterThan(0);
    // Six more hours in one call over the frozen start.
    expect(() => oneCall(freezeCrewLists(mixedFleet()), 6 * HOUR)).not.toThrow();
  });

  it("the crew actions (transfer, graduate, send back) build new lists and leave frozen ones alone", () => {
    const fleet = freezeCrewLists(patrolFleet());
    // An idle crewed ship (no captain aboard, so no crew lock), switched to manual crew (transfers need it); its frozen
    // list is kept as is.
    const idleId = fleet.ships.find((x) => x.assignedCaptainId === null && (x.complement?.buckets.length ?? 0) > 0)!.id;
    const s0: GameState = { ...fleet, ships: fleet.ships.map((x) => (x.id === idleId ? { ...x, complement: { ...x.complement!, mode: "active" } } : x)) };
    const idle = shipById(s0, idleId);
    const before = idle.complement!.buckets;
    const first = before[0];
    const moved = transferCrew(s0, idle.id, CREW_POOL, [{ signatureKey: signatureKey(first), count: 1 }]);
    expect(moved.moved).toBe(1);
    expect(shipById(moved.next, idle.id).complement!.buckets).not.toBe(before);
    const grad = graduateStandout(freezeCrewLists(moved.next), idle.id, signatureKey(before[before.length - 1]));
    expect(grad.gate).toEqual({ ok: true });
    const back = sendBackNotable(freezeCrewLists(grad.next), grad.notable!.id);
    expect(back).not.toBe(grad.next);
    expect(() => frozenSteps(back, 120)).not.toThrow();
    // The frozen start is unchanged.
    expect(idle.complement!.buckets).toBe(before);
    expect(before[0]).toBe(first);
  });

  it("a write to a frozen list does throw here (the guard is not vacuous)", () => {
    const s = freezeCrewLists(patrolFleet());
    const list = crewedShips(s)[0].complement!.buckets;
    expect(() => list.push({ ...list[0] })).toThrow(TypeError);
    expect(() => {
      (list[0] as { count: number }).count += 1;
    }).toThrow(TypeError);
  });
});

describe("E1 exactness: the crew rollup cache on equals it off", () => {
  it("every crewed ship, full map and Flight Deck map, both hull bonus readings, cold, warm and off", () => {
    const s = patrolFleet();
    // Not vacuous: the free Standard-Issue Crew Quarters make the per-division multipliers differ from 1.
    expect(s.equipment.some((e) => e.fittedToShipId !== null && e.slotType === "quarters")).toBe(true);
    expectCacheExact(s, "fleet");
  });

  it("a list replaced by a new one (other content, then equal content) reads the new list", () => {
    const s = patrolFleet();
    const ship = crewedShips(s)[0];
    readings(s); // warm on the old list
    const buckets = ship.complement!.buckets;
    const more: CrewBucket[] = buckets.map((b, i) => (i === 0 ? { ...b, count: b.count + 7 } : { ...b }));
    const sMore: GameState = { ...s, ships: s.ships.map((x) => (x.id === ship.id ? { ...x, complement: { ...x.complement!, buckets: more } } : x)) };
    expectCacheExact(sMore, "more crew");
    expect(shipCrewContribution(sMore, shipById(sMore, ship.id))).not.toEqual(shipCrewContribution(s, ship));
    const same: CrewBucket[] = buckets.map((b) => ({ ...b }));
    const sSame: GameState = { ...s, ships: s.ships.map((x) => (x.id === ship.id ? { ...x, complement: { ...x.complement!, buckets: same } } : x)) };
    expect(shipCrewContribution(sSame, shipById(sSame, ship.id))).toStrictEqual(shipCrewContribution(s, ship));
  });

  it("the same list under a different quarters multiplier (module removed) misses the cache", () => {
    const s = patrolFleet();
    readings(s); // warm with the quarters installed
    const noQuarters: GameState = { ...s, equipment: s.equipment.filter((e) => e.slotType !== "quarters") };
    expectCacheExact(noQuarters, "no quarters");
    const ship = crewedShips(s)[0];
    expect(shipCrewContribution(noQuarters, shipById(noQuarters, ship.id))).not.toEqual(shipCrewContribution(s, ship));
  });

  it("a notable merged onto the list bypasses the cache and reads exactly", () => {
    const s = patrolFleet();
    readings(s);
    const ship = crewedShips(s)[0];
    const b = ship.complement!.buckets[0];
    const n: NotableCrewMember = { id: "notable-e1", profession: b.profession, rarity: b.rarity, rank: b.rank, race: b.race, buff1Id: b.buff1Id, buff2Id: b.buff2Id, name: "E1", gender: "female", assignedShipId: ship.id };
    const withNotable: GameState = { ...s, notableCrew: [...s.notableCrew, n] };
    expectCacheExact(withNotable, "notable");
    expect(shipCrewContribution(withNotable, ship)).not.toEqual(shipCrewContribution(s, ship));
    // And unassigned again, the same list reads its cached rollup, equal to a cold reading.
    expectCacheExact(s, "notable gone");
  });

  it("a catalog switch (withCp2Off) is never served a rollup cached under the live catalog", () => {
    const s = patrolFleet();
    readings(s);
    const offWarm = withCp2Off(() => readings(s));
    const offCold = withCacheOff(() => withCp2Off(() => readings(s)));
    expect(offWarm).toStrictEqual(offCold);
  });

  it("whole state: the mixed fleet, 1 h in 1 s steps and 2 h in one call, cache on equals off", { timeout: SLOW }, () => {
    const a = JSON.stringify(steps(mixedFleet(), HOUR));
    const b = withCacheOff(() => JSON.stringify(steps(mixedFleet(), HOUR)));
    expect(a === b).toBe(true);
    const c = JSON.stringify(oneCall(mixedFleet(), 2 * HOUR));
    const d = withCacheOff(() => JSON.stringify(oneCall(mixedFleet(), 2 * HOUR)));
    expect(c === d).toBe(true);
  });
});
