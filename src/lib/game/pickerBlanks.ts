// Playtest F1 (2026-11-19, ChatGPT browser playthrough): a finished gear craft deposits an UNINSPECTED blank (ITEM
// LIFECYCLE 0.13.6), so the ship install picker's spare list stays empty until the player inspects it under
// Logistics, Crafted Blanks. The picker's empty-state text said only "Fabricate one", which read as if the craft had
// vanished. This counts the blanks that would fill the open picker, so the empty state can point at them. Pure.

import Decimal from "break_infinity.js";
import { BLUEPRINTS } from "./model";
import { QUALITY_TIERS } from "./inventory";
import { blankTotal, type BlankStore } from "./qualityBlanks";

// What the open install picker fills: an equipment slot (by slot type), a weapon hardpoint, or a drone bay.
export type PickerBlankTarget = { kind: "slot"; slotType: string } | { kind: "weapon" } | { kind: "drone" };

// How many uninspected blanks the store holds whose blueprint would roll a piece for `target`. Unknown blueprint
// keys (an older or hand-edited save) count for nothing. Pure.
export function uninspectedBlanksFor(blanks: BlankStore, target: PickerBlankTarget): Decimal {
  let total = new Decimal(0);
  for (const key of Object.keys(blanks)) {
    const bp = BLUEPRINTS[key];
    if (bp === undefined) continue;
    const fills =
      target.kind === "slot"
        ? bp.equipmentOutput?.slotType === target.slotType
        : target.kind === "weapon"
          ? bp.weaponOutput !== undefined
          : bp.droneOutput !== undefined;
    if (fills) total = total.add(blankTotal(blanks, key));
  }
  return total;
}

// Ledger Q19 (user 2026-12-03): the unread-style badge on the Logistics nav entry and the Crafted Blanks tab. How many
// WHOLE uninspected blanks the store holds, every blueprint and quality together. Each quality bucket (Q0 to Q5, the
// same clamp highestBlankQuality reads) counts only its whole blanks, since inspecting takes one whole blank; a
// negative, NaN or fractional remainder counts for nothing. Unknown blueprint keys (an older or hand-edited save) are
// skipped like uninspectedBlanksFor skips them, so a badge never points at a blank no inspect can roll. Display only.
// Pure.
export function uninspectedBlankCount(blanks: BlankStore): number {
  let total = 0;
  for (const key of Object.keys(blanks)) {
    if (BLUEPRINTS[key] === undefined) continue;
    const buckets = blanks[key];
    if (!Array.isArray(buckets)) continue;
    for (let q = 0; q < Math.min(buckets.length, QUALITY_TIERS); q++) {
      const whole = Math.floor(buckets[q]?.toNumber() ?? 0);
      if (whole > 0) total += whole;
    }
  }
  return total;
}

// The badge's text: the count, or "99+" past 99 so the pill stays small on a phone's bottom nav. Pure.
export function uninspectedBlankBadgeText(n: number): string {
  return n > 99 ? "99+" : `${n}`;
}

// The badge's meaning for assistive tech (the pill itself is aria-hidden). Pure.
export function uninspectedBlankAriaText(n: number): string {
  return `${n} blank${n === 1 ? "" : "s"} to inspect`;
}
