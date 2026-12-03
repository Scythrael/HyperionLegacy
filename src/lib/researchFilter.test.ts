// Research tab search and filter (0.14.0, user 2026-11-17 "Research screen cleanup"): the pure filter over the Research
// list's tier groups. Display only: every verdict here is read off the engine's own predicates (blueprintUnlocked,
// canResearch, blueprintRelicLocked, the research queue), never re-derived.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import Decimal from "break_infinity.js";
import { BLUEPRINTS, RESEARCH_FACILITY_KEY, freshState, type BlueprintDef, type GameState } from "./game/model";
import { canResearch, startResearch } from "./game/tick";
import { researchFamilyOf } from "./game/dataStudy";
import { RESEARCH_SECTION_LABEL, RESEARCH_SECTION_ORDER, researchSectionOf } from "./awayGearDisplay";
import {
  DEFAULT_RESEARCH_FILTER_VIEW,
  RESEARCH_FILTER_EMPTY_TEXT,
  filterBlueprintTierGroups,
  researchCategoryOptions,
  researchRevealToggle,
  researchSearchText,
  researchShowsCompleted,
  researchStatusOf,
  researchStatusOptions,
  researchTierOptions,
  type ResearchFilterView,
} from "./researchFilter";

// The Research list's own grouping (App.svelte blueprintTierGroups): tiers ascending, each with its shelves in
// RESEARCH_SECTION_ORDER, empty shelves dropped.
function tierGroups() {
  const byTier = new Map<number, BlueprintDef[]>();
  for (const bp of Object.values(BLUEPRINTS)) byTier.set(bp.tier, [...(byTier.get(bp.tier) ?? []), bp]);
  return [...byTier.keys()]
    .sort((a, b) => a - b)
    .map((tier) => {
      const blueprints = byTier.get(tier) ?? [];
      const sections = RESEARCH_SECTION_ORDER.map((key) => ({
        key,
        label: RESEARCH_SECTION_LABEL[key],
        blueprints: blueprints.filter((bp) => researchSectionOf(bp) === key),
      })).filter((s) => s.blueprints.length > 0);
      return { tier, blueprints, sections };
    });
}

// A Research Lab at level 1 with credits to spare and nothing researched (craftQueue.test.ts researchLabState).
function labState(over: Partial<GameState> = {}): GameState {
  const s = freshState(1);
  return {
    ...s,
    facilities: { ...s.facilities, [RESEARCH_FACILITY_KEY]: { level: 1 } },
    credits: new Decimal(1_000_000),
    researchedBlueprints: [],
    ...over,
  };
}

function view(over: Partial<ResearchFilterView> = {}): ResearchFilterView {
  return { ...DEFAULT_RESEARCH_FILTER_VIEW, ...over };
}

function keysOf(groups: ReturnType<typeof tierGroups>): string[] {
  return groups.flatMap((g) => g.sections.flatMap((s) => s.blueprints.map((bp) => bp.key)));
}

// A discovery-gated blueprint whose relic a fresh save has not found: the catalog masks its card.
const MASKED_KEY = "pathfinderSuiteBp";

describe("researchFilter", () => {
  it("matches a name and a recipe material case-insensitively with trimmed search", () => {
    const s = labState();
    const groups = tierGroups();
    const byMaterial = keysOf(filterBlueprintTierGroups(s, groups, view({ search: "  TITANIUM " }), false).groups);
    const lower = keysOf(filterBlueprintTierGroups(s, groups, view({ search: "titanium" }), false).groups);
    expect(byMaterial).toEqual(lower);
    expect(byMaterial).toContain("frameSegmentBp"); // Titanium Ingot is its only input
    expect(byMaterial).not.toContain("stunGrenadeBp"); // Polysilicate Wafer + Power Coupling, no Titanium
    const byName = keysOf(filterBlueprintTierGroups(s, groups, view({ search: "Class iii drive" }), false).groups);
    expect(byName).toEqual(["classIIIDriveBp"]);
    // An unlock-only blueprint is found by the hull it unlocks; a material blueprint by its output.
    expect(researchSearchText(s, BLUEPRINTS.orionHullBp)).toContain("orion");
    expect(researchSearchText(s, BLUEPRINTS.frameSegmentBp)).toContain("frame segment");
    // A blank or all-space search matches everything.
    const all = filterBlueprintTierGroups(s, groups, view({ search: "   " }), false);
    expect(all.matched).toBe(Object.keys(BLUEPRINTS).length);
  });

  it("masked relic blueprint matches only its mask text and counts as locked", () => {
    const s = labState();
    expect(BLUEPRINTS[MASKED_KEY].requiresRelicDiscovery).toBeDefined();
    const groups = tierGroups();
    const text = researchSearchText(s, BLUEPRINTS[MASKED_KEY]);
    expect(text).not.toContain("pathfinder");
    expect(text).not.toContain("titanium");
    expect(text).toContain("undiscovered research");
    for (const q of ["pathfinder", "titanium", "frame segment"]) {
      expect(keysOf(filterBlueprintTierGroups(s, groups, view({ search: q }), false).groups)).not.toContain(MASKED_KEY);
    }
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ search: "undiscovered" }), false).groups)).toContain(MASKED_KEY);
    expect(researchStatusOf(s, MASKED_KEY)).toBe("locked");
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ status: "locked" }), false).groups)).toContain(MASKED_KEY);
    // Its family is hidden too: a masked card shows only under Category All, never under its real family.
    const family = researchFamilyOf(BLUEPRINTS[MASKED_KEY]);
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ family }), false).groups)).not.toContain(MASKED_KEY);
    // Once the relic is found the card is a normal card again, searchable by its name.
    const found = labState({ relicDiscovered: [BLUEPRINTS[MASKED_KEY].requiresRelicDiscovery!] });
    expect(researchSearchText(found, BLUEPRINTS[MASKED_KEY])).toContain("pathfinder");
    expect(keysOf(filterBlueprintTierGroups(found, groups, view({ family }), false).groups)).toContain(MASKED_KEY);
  });

  it("reads each status off the engine: researched, in progress or queued, can research, locked", () => {
    let s = labState({ researchedBlueprints: ["frameSegmentBp"] });
    expect(researchStatusOf(s, "frameSegmentBp")).toBe("researched");
    expect(researchStatusOf(s, "powerCouplingBp")).toBe("canResearch");
    expect(researchStatusOf(s, "structuralAssemblyBp")).toBe("locked"); // tier II over a level 1 lab
    const started = startResearch(s, "powerCouplingBp");
    expect(started.started).toBe(true);
    s = started.next;
    expect(researchStatusOf(s, "powerCouplingBp")).toBe("inProgress");
    const queued: GameState = {
      ...s,
      processQueue: [...(s.processQueue ?? []), { id: "q-x", facility: "researchLab", order: { type: "research", blueprintKey: "sprintDriveBp" } }],
    };
    expect(researchStatusOf(queued, "sprintDriveBp")).toBe("inProgress");
  });

  it("can research means the requirements are met: a busy lab or short credits do not make it Locked (user 2026-11-17)", () => {
    const broke = labState({ credits: new Decimal(0) });
    expect(canResearch(broke, "powerCouplingBp")).toEqual({ ok: false, reason: "credits" });
    expect(researchStatusOf(broke, "powerCouplingBp")).toBe("canResearch");
    // Fill every research slot, then a fresh blueprint is refused for noSlot and still reads Can research.
    let busy = labState();
    for (const key of ["powerCouplingBp", "frameSegmentBp", "sprintDriveBp", "economyDriveBp"]) {
      const r = startResearch(busy, key);
      if (r.started) busy = r.next;
    }
    const idle = Object.values(BLUEPRINTS).find((bp) => {
      const g = canResearch(busy, bp.key);
      return !g.ok && g.reason === "noSlot";
    });
    expect(idle).toBeDefined();
    expect(researchStatusOf(busy, idle!.key)).toBe("canResearch");
    // A requirement not met stays Locked: the lab's level, and an ancient entry not decoded yet.
    expect(researchStatusOf(labState(), "structuralAssemblyBp")).toBe("locked");
    const decodeGated = Object.values(BLUEPRINTS).find((bp) => bp.requiresDecode !== undefined && bp.requiresRelicDiscovery === undefined);
    expect(decodeGated).toBeDefined();
    const highLab = labState({ facilities: { ...freshState(1).facilities, [RESEARCH_FACILITY_KEY]: { level: 5 } } });
    expect(canResearch(highLab, decodeGated!.key)).toEqual({ ok: false, reason: "undecoded" });
    expect(researchStatusOf(highLab, decodeGated!.key)).toBe("locked");
  });

  it("status, family and tier combine (AND)", () => {
    const s = labState({ researchedBlueprints: ["sprintDriveBp"] });
    const groups = tierGroups();
    const out = filterBlueprintTierGroups(s, groups, view({ status: "canResearch", family: "propulsion", tier: 1 }), true);
    const keys = keysOf(out.groups);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(researchStatusOf(s, k)).toBe("canResearch");
      expect(researchFamilyOf(BLUEPRINTS[k])).toBe("propulsion");
      expect(BLUEPRINTS[k].tier).toBe(1);
    }
    expect(keys).toContain("economyDriveBp");
    expect(keys).not.toContain("sprintDriveBp"); // researched
    expect(keys).not.toContain("classIIDriveBp"); // tier II
    expect(out.matched).toBe(keys.length);
    // Every tier I propulsion blueprint that is researchable is there, in the list's own order.
    const expected = Object.values(BLUEPRINTS)
      .filter((bp) => bp.tier === 1 && researchFamilyOf(bp) === "propulsion" && researchStatusOf(s, bp.key) === "canResearch")
      .map((bp) => bp.key);
    expect(keys).toEqual(expected);
  });

  it("showCompleted false hides researched and counts them", () => {
    const researched = ["frameSegmentBp", "powerCouplingBp", "sprintDriveBp"];
    const s = labState({ researchedBlueprints: researched });
    const groups = tierGroups();
    const hidden = filterBlueprintTierGroups(s, groups, view(), false);
    for (const k of researched) expect(keysOf(hidden.groups)).not.toContain(k);
    expect(hidden.hiddenResearched).toBe(3);
    expect(hidden.matched).toBe(Object.keys(BLUEPRINTS).length - 3);
    // The count follows the other filters: only researched blueprints the view would otherwise show.
    expect(filterBlueprintTierGroups(s, groups, view({ family: "propulsion" }), false).hiddenResearched).toBe(1);
    expect(filterBlueprintTierGroups(s, groups, view({ status: "canResearch" }), false).hiddenResearched).toBe(0);
    // A stored Researched status behaves as All while completed research is hidden.
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ status: "researched" }), false).groups)).toEqual(keysOf(hidden.groups));
    // Shown: they come back, and Researched narrows to exactly them.
    const shown = filterBlueprintTierGroups(s, groups, view(), true);
    expect(shown.hiddenResearched).toBe(0);
    expect(shown.matched).toBe(Object.keys(BLUEPRINTS).length);
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ status: "researched" }), true).groups)).toEqual(researched);
  });

  it("empty sections and tiers are dropped and order is preserved", () => {
    const s = labState();
    const groups = tierGroups();
    const out = filterBlueprintTierGroups(s, groups, view({ family: "field" }), false);
    for (const g of out.groups) {
      expect(g.sections.length).toBeGreaterThan(0);
      for (const sec of g.sections) expect(sec.blueprints.length).toBeGreaterThan(0);
      // The tier's flat list keeps exactly the shelves' blueprints, in the unfiltered tier's order.
      const inShelves = new Set(g.sections.flatMap((sec) => sec.blueprints.map((bp) => bp.key)));
      const source = groups.find((x) => x.tier === g.tier)!;
      expect(g.blueprints.map((bp) => bp.key)).toEqual(source.blueprints.map((bp) => bp.key).filter((k) => inShelves.has(k)));
    }
    // Field gear has no tier above II, so later tiers drop out entirely.
    expect(out.groups.map((g) => g.tier)).toEqual([1, 2]);
    // Order inside a shelf is the unfiltered order with the misses removed.
    const full = groups.flatMap((g) => g.sections.flatMap((sec) => sec.blueprints.map((bp) => bp.key)));
    const kept = keysOf(out.groups);
    expect(kept).toEqual(full.filter((k) => kept.includes(k)));
    // Shelf labels and keys are untouched.
    const t1 = groups[0].sections.map((sec) => sec.key);
    for (const sec of out.groups[0].sections) expect(t1).toContain(sec.key);
    // Nothing matching gives no groups at all.
    const none = filterBlueprintTierGroups(s, groups, view({ search: "no such blueprint anywhere" }), false);
    expect(none.groups).toEqual([]);
    expect(none.matched).toBe(0);
  });

  it("chip options: statuses (Researched only when shown), the families and tiers present", () => {
    expect(researchStatusOptions(false).map((o) => o.label)).toEqual(["All", "Can research", "In progress or queued", "Locked"]);
    expect(researchStatusOptions(true).map((o) => o.label)).toEqual(["All", "Can research", "In progress or queued", "Locked", "Researched"]);
    const s = labState();
    const groups = tierGroups();
    const cats = researchCategoryOptions(s, groups);
    expect(cats[0]).toEqual({ key: "all", label: "All" });
    expect(cats.map((c) => c.label)).toContain("Hull Design");
    expect(cats.map((c) => c.label)).toContain("Propulsion");
    const tiers = researchTierOptions(groups);
    expect(tiers[0]).toEqual({ key: "all", label: "All" });
    expect(tiers.slice(1).map((t) => t.label)).toEqual(groups.map((g) => ["I", "II", "III", "IV", "V", "VI", "VII"][g.tier - 1]));
  });

  // Ledger Q18 (user 2026-12-03): the hidden-count note became a per-view reveal button.
  it("the reveal button: Show N researched while hidden, Hide researched while revealed, nothing while the setting is on", () => {
    // Setting off, nothing revealed: the button names the hidden count; none when nothing is hidden.
    expect(researchRevealToggle(false, false, 3)).toEqual({ label: "Show 3 researched", ariaLabel: "Show 3 researched blueprints", reveal: true });
    expect(researchRevealToggle(false, false, 1)).toEqual({ label: "Show 1 researched", ariaLabel: "Show 1 researched blueprint", reveal: true });
    expect(researchRevealToggle(false, false, 0)).toBeNull();
    // Revealed: the matching Hide button, whatever the (now zero) hidden count.
    expect(researchRevealToggle(false, true, 0)).toEqual({ label: "Hide researched", ariaLabel: "Hide researched blueprints", reveal: false });
    // Setting on: exactly as before the button existed, no button at all.
    expect(researchRevealToggle(true, false, 0)).toBeNull();
    expect(researchRevealToggle(true, true, 5)).toBeNull();
    // What the list shows: the setting or the reveal.
    expect(researchShowsCompleted(false, false)).toBe(false);
    expect(researchShowsCompleted(false, true)).toBe(true);
    expect(researchShowsCompleted(true, false)).toBe(true);
    expect(researchShowsCompleted(true, true)).toBe(true);
  });

  it("a reveal round trip: the button's count is what the reveal brings back, and hiding again restores the list", () => {
    const researched = ["frameSegmentBp", "powerCouplingBp", "sprintDriveBp"];
    const s = labState({ researchedBlueprints: researched });
    const groups = tierGroups();
    for (const v of [view(), view({ family: "propulsion" }), view({ tier: 1 })]) {
      const hidden = filterBlueprintTierGroups(s, groups, v, researchShowsCompleted(false, false));
      const button = researchRevealToggle(false, false, hidden.hiddenResearched);
      expect(button?.reveal).toBe(true);
      const revealed = filterBlueprintTierGroups(s, groups, v, researchShowsCompleted(false, true));
      expect(revealed.matched - hidden.matched).toBe(hidden.hiddenResearched);
      expect(revealed.hiddenResearched).toBe(0);
      expect(researchRevealToggle(false, true, revealed.hiddenResearched)?.label).toBe("Hide researched");
      // Hidden again: the same list as before the reveal.
      expect(keysOf(filterBlueprintTierGroups(s, groups, v, researchShowsCompleted(false, false)).groups)).toEqual(keysOf(hidden.groups));
    }
    // While revealed, a remembered Researched status narrows to exactly the researched blueprints, as with the setting on.
    expect(keysOf(filterBlueprintTierGroups(s, groups, view({ status: "researched" }), researchShowsCompleted(false, true)).groups)).toEqual(researched);
    // The Researched chip is offered while revealed.
    expect(researchStatusOptions(researchShowsCompleted(false, true)).map((o) => o.key)).toContain("researched");
    expect(researchStatusOptions(researchShowsCompleted(false, false)).map((o) => o.key)).not.toContain("researched");
  });
});

// Task A3: the Research tab and Settings wiring. No test DOM in this project, so the App is read as source (the
// shipRosterViewPreference.test.ts pattern); the behavior itself is pinned on the pure helpers above.
describe("Research tab filter bar wiring (App.svelte)", () => {
  const app = readFileSync("src/App.svelte", "utf8");
  const researchTab = app.slice(app.indexOf('{#if activeResearchSubTab === "research"}'), app.indexOf('{#if activeResearchSubTab === "relics"}'));

  it("the list renders the filtered groups, never the raw tier groups", () => {
    expect(app).toMatch(/\$: researchFiltered = filterBlueprintTierGroups\(state, blueprintTierGroups, researchView, researchShowCompleted\)/);
    expect(app).toContain("$: researchShowCompleted = researchShowsCompleted(showCompletedResearch, researchRevealResearched);");
    expect(researchTab).toContain("{#each researchFiltered.groups as group (group.tier)}");
    expect(researchTab).not.toContain("{#each blueprintTierGroups as group");
  });

  it("a labeled search box and three single-select chip groups with aria-pressed", () => {
    expect(researchTab).toContain('aria-label="Search blueprints or materials"');
    expect(researchTab).toContain('placeholder="Search blueprints or materials"');
    expect(researchTab).toContain("bind:value={researchView.search}");
    for (const g of ["status", "category", "tier"]) expect(researchTab).toContain(`aria-label="Filter research by ${g}"`);
    expect(researchTab).toContain("researchStatusOptions(researchShowCompleted)");
    expect(researchTab).toContain("researchCategoryOptions(state, blueprintTierGroups, researchView.family)");
    expect(researchTab).toContain("researchTierOptions(blueprintTierGroups)");
    expect((researchTab.match(/aria-pressed=\{researchView\.(family|tier) === opt\.key\}/g) ?? []).length).toBe(2);
    // A remembered Researched status shows All pressed while completed research is hidden.
    expect(researchTab).toContain("aria-pressed={researchStatusPressed === opt.key}");
    expect(app).toContain('$: researchStatusPressed = !researchShowCompleted && researchView.status === "researched" ? "all" : researchView.status;');
  });

  it("the reveal button, the empty state and Clear filters", () => {
    // Ledger Q18: the button reads the pure toggle, flips only component state, and never touches the setting.
    expect(app).toContain("$: researchReveal = researchRevealToggle(showCompletedResearch, researchRevealResearched, researchFiltered.hiddenResearched);");
    expect(app).toContain("let researchRevealResearched = false;");
    expect(app).toContain("$: activeTab, activeFoundryFacility, activeResearchSubTab, showCompletedResearch, (researchRevealResearched = false);");
    expect(researchTab).toContain("{#if researchReveal !== null}");
    expect(researchTab).toMatch(/class="ship-chip"\s*aria-label=\{researchReveal\.ariaLabel\}\s*on:click=\{\(\) => \(researchRevealResearched = reveal\)\}/);
    expect(researchTab).toContain("{researchReveal.label}");
    expect(researchTab).not.toContain("saveShowCompletedResearch");
    expect(researchTab).not.toContain("showCompletedResearch =");
    expect((app.match(/saveShowCompletedResearch\(/g) ?? []).length).toBe(1); // the Settings switch only
    // Empty: the filter message while a filter narrows the list, else every blueprint is researched (and hidden).
    expect(researchTab).toContain("{researchFiltersActive ? RESEARCH_FILTER_EMPTY_TEXT : RESEARCH_ALL_DONE_TEXT}");
    expect(RESEARCH_FILTER_EMPTY_TEXT).toBe("No blueprints match these filters.");
    expect(researchTab).toMatch(/on:click=\{clearResearchFilters\}>\s*Clear filters\s*<\/button>/);
    expect(researchTab).toContain("{#if researchFiltered.matched === 0}");
    expect(app).toMatch(/function clearResearchFilters\(\)[^]*?researchView = \{ \.\.\.DEFAULT_RESEARCH_FILTER_VIEW \}/);
  });

  it("the view loads on start, saves on every change; Settings has Show completed research, off by default", () => {
    expect(app).toContain("let researchView: ResearchFilterView = loadResearchFilterView();");
    expect(app).toContain("$: saveResearchFilterView(researchView);");
    expect(app).toContain("let showCompletedResearch = false;");
    expect(app).toContain("showCompletedResearch = loadShowCompletedResearch();");
    expect(app).toContain('label="Show completed research"');
    expect(app).toMatch(/on:change=\{\(e\) => \{ showCompletedResearch = e\.detail; saveShowCompletedResearch\(showCompletedResearch\); \}\}/);
    // Beside "Show tick counts" in the READOUTS section.
    const readouts = app.slice(app.indexOf('<div class="panel-title">READOUTS</div>'));
    expect(readouts.indexOf('label="Show completed research"')).toBeGreaterThan(readouts.indexOf('label="Show tick counts"'));
    expect(readouts.indexOf('label="Show completed research"')).toBeLessThan(readouts.indexOf("</Panel>"));
  });

  it("phone width: each chip group wraps in its own row", () => {
    expect(app).toMatch(/\.research-filter-chips \{[^}]*flex-wrap: wrap;/);
    expect(app).toMatch(/\.research-filter-row \{[^}]*min-width: 0;/);
  });
});
