/**
 * Pure read-model selectors over the doc. Shopping needs come from item
 * flags; pending cart contents come from saved staging markers, never from
 * purchase history (those quantities have already reached the pantry).
 */
import { sortEventsNewestFirst } from "../domain/history";
import { historyFor } from "../domain/merge";
import { isCartExtra, isCartItem } from "../domain/shopping";
import { organizationValues } from "../domain/vocabulary";
import type { AmbryDoc, Item, ShoppingExtra, HistoryEvent, Settings, OccasionList } from "../types";
import { COMMON_UNITS, EXPORT_NAG_DAYS, EXPORT_NAG_WRITES } from "../types";

const DAY_MS = 86_400_000;

export type InventoryCopyState = "unrecorded" | "changed" | "unchanged";

/** Local bookkeeping only: no assertion about an external file's current contents.
 * A copy includes the existing save/download/share and dated-copy outcomes.
 * Dates are validated, never compared with the clock or used as a deadline. */
export function inventoryCopyState(settings: Pick<Settings, "last_export_at" | "writes_since_export">): InventoryCopyState {
  const stamp = settings.last_export_at;
  if (typeof stamp !== "string") return "unrecorded";
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|[+-]\d{2}:\d{2})$/.exec(stamp);
  if (!parts || !Number.isFinite(Date.parse(stamp))) return "unrecorded";
  // Validate the written calendar/time independently of its offset. Date.parse
  // alone normalizes impossible days, and even accepts numeric strings as dates.
  const calendar = `${parts[1]}.${(parts[2] ?? "").padEnd(3, "0").slice(0, 3)}Z`;
  const parsed = new Date(calendar);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== calendar) return "unrecorded";
  return settings.writes_since_export > 0 ? "changed" : "unchanged";
}

/** ISO strings compare correctly as plain strings; null sorts as oldest. */
function isoAsc(a: string | null, b: string | null): number {
  const sa = a ?? "";
  const sb = b ?? "";
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Case-insensitive alphabetical, exact string as the tiebreaker. Exported
 *  so view-side re-sorts (InventoryView's visit partition) can never drift
 *  from the selectors' own row order. */
export function alpha(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Live (non-deleted) items. */
export function liveItems(doc: AmbryDoc): Item[] {
  return doc.items.filter((i) => i.deleted_at === null);
}

/** Inclusion is explicit and independent from the purchase destination. */
export function includedOccasions(doc: AmbryDoc): OccasionList[] {
  return doc.occasions.filter((list) => list.deleted_at === null && list.completed_at === null && list.show_with_household);
}

export interface ShoppingList {
  /** Flagged live items not yet staged, oldest flagged_at first. */
  toBuy: Item[];
  /** Live extras not yet staged, oldest first. */
  extras: ShoppingExtra[];
  /** Pending purchases, oldest carted_at first. No day boundary. */
  inCart: Item[];
  cartExtras: ShoppingExtra[];
}

export function shoppingList(doc: AmbryDoc, _nowIso?: string): ShoppingList {
  // Oldest-flagged first: the longest-standing need tops the list. filter()
  // already copied, so sort() never mutates doc.items.
  const toBuy = doc.items
    .filter((i) => i.flagged && i.deleted_at === null && !isCartItem(i))
    .sort((a, b) => isoAsc(a.flagged_at, b.flagged_at));

  const extras = doc.extras
    .filter((x) => x.deleted_at === null && !isCartExtra(x))
    .sort((a, b) => isoAsc(a.created_at, b.created_at));

  const inCart = doc.items.filter(isCartItem)
    .sort((a, b) => isoAsc(a.carted_at ?? null, b.carted_at ?? null));
  const cartExtras = doc.extras.filter(isCartExtra)
    .sort((a, b) => isoAsc(a.carted_at ?? null, b.carted_at ?? null));
  return { toBuy, extras, inCart, cartExtras };
}

export interface CategoryGroup {
  /** null = the uncategorized bucket (renders as "other"), always last. */
  category: string | null;
  items: Item[];
}

/**
 * Store-aisle grouping for the shopping list: items bucketed by category,
 * categories alphabetical (case-insensitive, folding "Dairy"/"dairy" into
 * ONE group under the first-seen casing — resolveVocabValue guards entry,
 * but imported data may still carry both), the uncategorized bucket last,
 * items alphabetical by name within each group. Blank/whitespace categories
 * count as uncategorized, matching valuesInUse's idea of "no value".
 */
export function groupByCategory(items: Item[]): CategoryGroup[] {
  const groups = new Map<string | null, CategoryGroup>();
  for (const item of items) {
    const cat = item.category !== null && item.category.trim() !== "" ? item.category : null;
    const key = cat === null ? null : cat.toLowerCase();
    let group = groups.get(key);
    if (group === undefined) {
      group = { category: cat, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  for (const group of groups.values()) {
    group.items.sort((a, b) => alpha(a.name, b.name));
  }
  return [...groups.values()].sort((a, b) => {
    if (a.category === null) return 1;
    if (b.category === null) return -1;
    return alpha(a.category, b.category);
  });
}

// Canonical definition moved to src/domain/format.ts (fmtLevel needs it and
// domain must not import the store layer); re-exported here so UI call sites
// keep their one accustomed import path.
export { isUncounted } from "../domain/format";
import { isUncounted } from "../domain/format";

/**
 * Genuinely low: a live, counted item at or under its threshold. Uncounted
 * zeros are excluded — an unverified 0 is a question, not a shortage.
 */
export function isLow(item: Item): boolean {
  return (
    item.deleted_at === null &&
    !isUncounted(item) &&
    item.threshold !== null &&
    item.quantity <= item.threshold
  );
}

/** The physical walk order of the standard shelves; everything else follows alphabetically. */
const LOCATION_ORDER = ["pantry", "fridge", "freezer", "countertop"];

export interface LocationSummary {
  /** null = the no-location "elsewhere" bucket. */
  location: string | null;
  total: number;
  /** Items a human has counted (everything not `isUncounted`). */
  counted: number;
  low: number;
  flagged: number;
  uncounted: number;
}

/**
 * One card per location over live items, in walking order: the physical
 * pantry → fridge → freezer → countertop sequence first (when present,
 * matched case-insensitively so an "iOS-capitalized" seed still ranks),
 * remaining locations alphabetically, the null-location bucket last.
 * Declared-but-empty locations (settings.declared_locations) join as
 * zero-count rows — the "set up the garage freezer before filling it" card —
 * unioned case-insensitively so a declared "Fridge" never doubles a derived
 * "fridge".
 */
export function locationSummaries(doc: AmbryDoc): LocationSummary[] {
  const rows = new Map<string | null, LocationSummary>();
  for (const item of doc.items) {
    if (item.deleted_at !== null) continue;
    let row = rows.get(item.location);
    if (row === undefined) {
      row = { location: item.location, total: 0, counted: 0, low: 0, flagged: 0, uncounted: 0 };
      rows.set(item.location, row);
    }
    row.total++;
    if (isUncounted(item)) row.uncounted++;
    else row.counted++;
    if (isLow(item)) row.low++;
    if (item.flagged) row.flagged++;
  }
  const derived = new Set(
    [...rows.keys()].map((loc) => (loc === null ? null : loc.toLowerCase())),
  );
  for (const name of doc.settings.declared_locations) {
    if (derived.has(name.toLowerCase())) continue;
    derived.add(name.toLowerCase());
    rows.set(name, { location: name, total: 0, counted: 0, low: 0, flagged: 0, uncounted: 0 });
  }
  const rank = (loc: string | null): number => {
    // The un-filed pile belongs after every named shelf.
    if (loc === null) return LOCATION_ORDER.length + 1;
    const i = LOCATION_ORDER.indexOf(loc.toLowerCase());
    return i === -1 ? LOCATION_ORDER.length : i;
  };
  return [...rows.values()].sort((a, b) => {
    const diff = rank(a.location) - rank(b.location);
    if (diff !== 0) return diff;
    return alpha(a.location ?? "", b.location ?? "");
  });
}

/**
 * The items behind one location card (null = the "elsewhere" bucket), split
 * counted vs uncounted so the seeded-but-never-counted pile can sit behind a
 * collapsed divider instead of burying the real shelf. Alphabetical within.
 */
export function itemsInLocation(
  doc: AmbryDoc,
  location: string | null,
): { counted: Item[]; uncounted: Item[] } {
  const counted: Item[] = [];
  const uncounted: Item[] = [];
  for (const item of doc.items) {
    if (item.deleted_at !== null || item.location !== location) continue;
    (isUncounted(item) ? uncounted : counted).push(item);
  }
  counted.sort((a, b) => alpha(a.name, b.name));
  uncounted.sort((a, b) => alpha(a.name, b.name));
  return { counted, uncounted };
}

/** Distinct non-empty values in use (for pickers), alphabetical. */
export function valuesInUse(doc: AmbryDoc, field: "category" | "location" | "unit"): string[] {
  const values = new Set<string>();
  for (const item of doc.items) {
    // "In use" means live items: a tombstone's vocabulary should not keep
    // resurfacing in pickers.
    if (item.deleted_at !== null) continue;
    const v = item[field];
    if (v !== null && v.trim() !== "") values.add(v);
  }
  return [...values].sort(alpha);
}

/** All current location choices, including configured suggestions and empty shelves. */
export function locationOptions(doc: AmbryDoc): string[] {
  return organizationValues(doc, "location", true);
}

/** Full creation choices: common units first, then all live pantry units.
 *  Existing spelling wins; building the picker never rewrites saved items. */
export function creationUnitOptions(doc: AmbryDoc): string[] {
  const existing = new Map<string, string>();
  for (const value of valuesInUse(doc, "unit")) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (!existing.has(key)) existing.set(key, trimmed);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of [...COMMON_UNITS, ...existing.values()]) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(existing.get(key) ?? value);
  }
  return out;
}

/**
 * Resolve a typed vocabulary value (category/location/unit) against the
 * values already in use: a case-insensitive match returns the EXISTING
 * casing, otherwise the trimmed typed value stands. Guards against iOS
 * auto-capitalization minting "Fridge" as a second location beside "fridge".
 */
export function resolveVocabValue(existing: string[], typed: string): string {
  const t = typed.trim();
  const lower = t.toLowerCase();
  for (const value of existing) {
    if (value.toLowerCase() === lower) return value;
  }
  return t;
}

/** An explicitly opened shelf walk lists items by name. Counts never age
 *  into a review queue; confirmation dates do not affect membership/order. */
export function itemsForShelfWalk(doc: AmbryDoc, location?: string | null): Item[] {
  return doc.items
    .filter(
      (i) => i.deleted_at === null && (location === undefined || i.location === location),
    )
    .sort((a, b) => alpha(a.name, b.name));
}

export interface PurchaseRhythm {
  /** Purchases on record for the item (merge-chain aware — a loser's
   *  purchases count toward the survivor, via historyFor). Retention
   *  pruning bounds the window to roughly a year by construction. */
  count: number;
  /** Timestamp of the most recent purchase; null when count === 0. */
  lastAt: string | null;
  /** Mean gap in days between successive purchases — exact, NOT rounded
   *  (display rounds to whole days at the call site); null when count < 2. */
  avgDays: number | null;
}

/**
 * Buying rhythm derived from purchase events. The mean of successive gaps
 * telescopes to (newest − oldest) / (count − 1), so only the two endpoint
 * timestamps matter once the purchases are isolated. `nowIso` rides along
 * like every other clocked read-model (the call site renders lastAt with
 * fmtAge against the same instant, so the pair travels together).
 */
export function purchaseRhythm(doc: AmbryDoc, itemId: string, nowIso: string): PurchaseRhythm {
  void nowIso; // the rhythm itself is age-independent; see the doc comment
  // historyFor returns newest-first. Reversed check-offs must not count as
  // buying: both put-back paths leave the purchase event in the append-only
  // log and add a compensating recount noted "put back" — walk newest-first
  // with a counter, each reversal cancelling the next-older purchase (the
  // store guarantees one reversal per same-day purchase, so the pairing is
  // exact). A mistap + undo otherwise reads "Bought once · just now" and
  // repeated mistaps drag the average toward zero.
  const purchases: HistoryEvent[] = [];
  // Per ITEM, not one shared counter: merged histories interleave two items'
  // events, and a loser's put-back must never cancel the survivor's
  // purchase (the history view's pairing is item-aware; endpoints here must
  // agree with it).
  const pending = new Map<string, number>();
  // historyFor's stable sort keeps DOCUMENT order for same-timestamp ties,
  // which puts a purchase before the reversal that undid it when both landed
  // in the same millisecond; the shared helper (domain/history) breaks ties
  // by append position (later = newer) so cancellation pairs correctly —
  // the same rule the history presenter pairs its rows by.
  const newestFirst = sortEventsNewestFirst(historyFor(doc, itemId));
  for (const e of newestFirst) {
    if (e.kind === "recount" && e.note === "put back") {
      pending.set(e.item_id, (pending.get(e.item_id) ?? 0) + 1);
    } else if (e.kind === "purchase") {
      const owed = pending.get(e.item_id) ?? 0;
      if (owed > 0) pending.set(e.item_id, owed - 1);
      else purchases.push(e);
    }
  }
  const count = purchases.length;
  const newest = purchases[0];
  const oldest = purchases[count - 1];
  if (newest === undefined || oldest === undefined) {
    return { count: 0, lastAt: null, avgDays: null };
  }
  const avgDays =
    count < 2 ? null : (Date.parse(newest.at) - Date.parse(oldest.at)) / (count - 1) / DAY_MS;
  return { count, lastAt: newest.at, avgDays };
}

export type ExportNagLevel = "none" | "badge" | "banner";

/**
 * Age of the backup in (fractional) days. Never exported: the backup is as
 * old as the data itself, so the earliest record's timestamp stands in for
 * last_export_at; an empty doc has no reference and reads 0. Exported so the
 * banner's "Backup is N days old" line and exportNag's thresholds can never
 * disagree about the same clock.
 */
export function backupAgeDays(doc: AmbryDoc, nowIso: string): number {
  let ref = doc.settings.last_export_at;
  if (ref === null) {
    for (const item of doc.items) {
      if (ref === null || item.created_at < ref) ref = item.created_at;
    }
    for (const extra of doc.extras) {
      if (ref === null || extra.created_at < ref) ref = extra.created_at;
    }
    for (const event of doc.events) {
      if (ref === null || event.at < ref) ref = event.at;
    }
  }
  return ref === null ? 0 : (Date.parse(nowIso) - Date.parse(ref)) / DAY_MS;
}

/** Badge at EXPORT_NAG_WRITES writes or EXPORT_NAG_DAYS days; banner at double either. Never nags an empty doc. */
export function exportNag(doc: AmbryDoc, nowIso: string): ExportNagLevel {
  // Nothing entered yet = nothing at risk; nagging before the first item
  // would be entry friction for no protection gained.
  if (doc.items.length === 0 && doc.events.length === 0 && doc.extras.length === 0) {
    return "none";
  }

  const writes = doc.settings.writes_since_export;
  const days = backupAgeDays(doc, nowIso);

  if (writes >= EXPORT_NAG_WRITES * 2 || days >= EXPORT_NAG_DAYS * 2) return "banner";
  if (writes >= EXPORT_NAG_WRITES || days >= EXPORT_NAG_DAYS) return "badge";
  return "none";
}
