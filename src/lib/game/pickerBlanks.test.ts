import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import Decimal from "break_infinity.js";
import { BLUEPRINTS } from "./model";
import { uninspectedBlankAriaText, uninspectedBlankBadgeText, uninspectedBlankCount, uninspectedBlanksFor } from "./pickerBlanks";

// Playtest F1 (2026-11-19): a crafted Class II drive sat as an uninspected blank while the install picker said
// "Fabricate one". The count below drives the picker's pointer to Logistics, Crafted Blanks.
describe("uninspectedBlanksFor", () => {
  const store = {
    classIIDriveBp: [new Decimal(1)],
    balancedDriveBp: [new Decimal(0), new Decimal(2)], // two at Q1
    plasmaBp: [new Decimal(3)],
    attackDronePodBp: [new Decimal(4)],
    notARealBlueprint: [new Decimal(9)],
  };

  it("the keys this test relies on exist with the expected output shapes", () => {
    expect(BLUEPRINTS.classIIDriveBp?.equipmentOutput?.slotType).toBe("ftlDrive");
    expect(BLUEPRINTS.balancedDriveBp?.equipmentOutput?.slotType).toBe("ftlDrive");
    expect(BLUEPRINTS.plasmaBp?.weaponOutput).toBeDefined();
    expect(BLUEPRINTS.attackDronePodBp?.droneOutput).toBeDefined();
  });

  it("counts every quality of every blueprint that fills the slot", () => {
    expect(uninspectedBlanksFor(store, { kind: "slot", slotType: "ftlDrive" }).toNumber()).toBe(3);
  });

  it("counts weapon and drone blanks for hardpoints and bays", () => {
    expect(uninspectedBlanksFor(store, { kind: "weapon" }).toNumber()).toBe(3);
    expect(uninspectedBlanksFor(store, { kind: "drone" }).toNumber()).toBe(4);
  });

  it("is zero for a slot with no blanks, an empty store, and ignores unknown keys", () => {
    expect(uninspectedBlanksFor(store, { kind: "slot", slotType: "reactorCore" }).toNumber()).toBe(0);
    expect(uninspectedBlanksFor({}, { kind: "slot", slotType: "ftlDrive" }).toNumber()).toBe(0);
  });

  it("the install picker's empty state reads the count and names the inspect step", () => {
    const src = readFileSync("src/lib/ShipSystemsPanel.svelte", "utf8");
    expect(src).toContain("uninspectedBlanksFor(state.blanks, pickerBlankTarget)");
    expect(src).toContain("under Logistics, Crafted Blanks to roll a system you can install.");
    expect(src).toContain("Fabricate one and inspect it under Logistics, Crafted Blanks, or uninstall one from another ship.");
    expect(src).not.toContain("Fabricate one, or uninstall from another ship.");
  });
});

// Ledger Q19 (user 2026-12-03): the unread-style count of uninspected blanks on the Logistics nav entry and the Crafted
// Blanks tab.
describe("uninspectedBlankCount", () => {
  it("sums whole blanks over every blueprint and quality", () => {
    const store = {
      classIIDriveBp: [new Decimal(1)],
      balancedDriveBp: [new Decimal(0), new Decimal(2)],
      plasmaBp: [new Decimal(3), new Decimal(0), new Decimal(0), new Decimal(0), new Decimal(0), new Decimal(4)],
    };
    expect(uninspectedBlankCount(store)).toBe(10);
  });

  it("is zero for an empty store or one emptied by inspecting", () => {
    expect(uninspectedBlankCount({})).toBe(0);
    expect(uninspectedBlankCount({ classIIDriveBp: [new Decimal(0)] })).toBe(0);
  });

  it("counts only whole blanks per quality, never fractions, negatives, NaN, unknown keys or buckets past Q5", () => {
    expect(uninspectedBlankCount({ classIIDriveBp: [new Decimal(0.5), new Decimal(0.5)] })).toBe(0);
    expect(uninspectedBlankCount({ classIIDriveBp: [new Decimal(2.9)] })).toBe(2);
    expect(uninspectedBlankCount({ classIIDriveBp: [new Decimal(-3), new Decimal(2)] })).toBe(2);
    expect(uninspectedBlankCount({ classIIDriveBp: [new Decimal(NaN), new Decimal(1)] })).toBe(1);
    expect(uninspectedBlankCount({ notARealBlueprint: [new Decimal(9)], plasmaBp: [new Decimal(1)] })).toBe(1);
    const sevenBuckets = [0, 0, 0, 0, 0, 1, 5].map((n) => new Decimal(n));
    expect(uninspectedBlankCount({ classIIDriveBp: sevenBuckets })).toBe(1);
  });

  it("badge text caps at 99+ and the accessible text names the count", () => {
    expect(uninspectedBlankBadgeText(1)).toBe("1");
    expect(uninspectedBlankBadgeText(99)).toBe("99");
    expect(uninspectedBlankBadgeText(100)).toBe("99+");
    expect(uninspectedBlankBadgeText(Infinity)).toBe("99+");
    expect(uninspectedBlankAriaText(1)).toBe("1 blank to inspect");
    expect(uninspectedBlankAriaText(3)).toBe("3 blanks to inspect");
  });

  it("App shows the count on the Logistics nav entry and the Crafted Blanks tab, only while blanks wait", () => {
    const app = readFileSync("src/App.svelte", "utf8");
    expect(app).toContain("$: uninspectedBlanks = uninspectedBlankCount(state.blanks);");
    // The Crafted Blanks tab: ConsoleTabs' own count pill (the Refugees tab's idiom), set only above zero.
    expect(app).toContain('t.key === "craftedBlanks" && uninspectedBlanks > 0 ? { ...t, count: uninspectedBlanks } : t');
    expect(app).toContain("tabs={logisticsTabs}");
    expect(app).not.toContain("tabs={LOGISTICS_TABS}");
    // The Logistics nav entry: a count pill at the attention dot's corner, aria-hidden, named in the button's label.
    expect(app).toContain('{#if tab.key === "logistics" && uninspectedBlanks > 0}');
    expect(app).toContain('<span class="nav-tab-count" aria-hidden="true">{uninspectedBlankBadgeText(uninspectedBlanks)}</span>');
    expect(app).toContain('aria-label={navTabAriaLabel(tab.label, navAttention.has(tab.key), tab.key === "logistics" ? uninspectedBlanks : 0)}');
    expect(app).toMatch(/\.nav-tab-count \{[^}]*position: absolute;/);
  });
});
