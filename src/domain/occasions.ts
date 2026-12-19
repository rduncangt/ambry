import { roundQty, type AmbryDoc, type Item, type OccasionDestination, type OccasionList, type OccasionRow } from "../types";

/** Drafts stay outside the document until the user explicitly creates/adds. */
export interface OccasionRowInput {
  /** Present only when editing a pending row, never reused by duplication. */
  id?: string;
  name: string;
  unit: string;
  amount: number;
  package_size?: Item["package_size"];
  pantry_item_id?: string | null;
}

export interface OccasionInput {
  name: string;
  destination: OccasionDestination;
  show_with_household: boolean;
  rows: OccasionRowInput[];
}

export function occasionAmount(value: number): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(roundQty(value)) || roundQty(value) <= 0) {
    throw new Error("Enter a buy amount greater than zero, or remove this item.");
  }
  return roundQty(value);
}

export function occasionName(value: string, label = "Name"): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`Enter a ${label.toLowerCase()}.`);
  return trimmed;
}

export function isOccasionDestination(value: unknown): value is OccasionDestination {
  return value === "occasion" || value === "pantry";
}

export function copyPackage(value: Item["package_size"]): Item["package_size"] {
  return value === null ? null : { ...value };
}

export function samePackage(a: Item["package_size"], b: Item["package_size"]): boolean {
  return a === null ? b === null : b !== null && a.amount === b.amount && a.unit === b.unit;
}

export function rowFromItem(item: Item): OccasionRowInput {
  return { name: item.name, unit: item.unit, package_size: copyPackage(item.package_size), pantry_item_id: item.id, amount: 1 };
}

/** Reuse intentions, never stock, cart markers or completed purchases. */
export function duplicateOccasion(list: OccasionList): OccasionInput {
  return {
    name: `${list.name} copy`,
    destination: list.destination,
    show_with_household: false,
    rows: list.rows.filter((row) => row.deleted_at === null).map((row) => ({
      name: row.name, unit: row.unit, amount: row.amount,
      package_size: copyPackage(row.package_size), pantry_item_id: row.pantry_item_id,
    })),
  };
}

/** Link identity and denomination must both survive. Never follow a merge. */
export function occasionLinkIssue(doc: AmbryDoc, row: OccasionRow): string | null {
  if (row.pantry_item_id === null) return null;
  const item = doc.items.find((candidate) => candidate.id === row.pantry_item_id);
  if (!item || item.deleted_at !== null || item.merged_into !== null) return "The pantry item is no longer available.";
  if (item.unit !== row.unit) return "The pantry unit has changed.";
  const a = item.package_size;
  const b = row.package_size;
  if (!samePackage(a, b)) {
    return "The pantry package size has changed.";
  }
  return null;
}

export function pendingOccasionRows(list: OccasionList): OccasionRow[] {
  return list.rows.filter((row) => row.deleted_at === null && row.purchase === null);
}

/** Automatic completion is a consequence of purchases, never a purchase itself. */
export function completeOccasionIfBought(list: OccasionList, at: string): void {
  const live = list.rows.filter((row) => row.deleted_at === null);
  if (live.length > 0 && live.every((row) => row.purchase !== null)) {
    list.completed_at = at;
    list.show_with_household = false;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString() === value.replace(/(?:\.(\d{1,3}))?Z$/, (_match, fraction: string | undefined) => `.${(fraction ?? "").padEnd(3, "0")}Z`);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function packageValid(value: unknown): boolean {
  return value === null || (object(value) && typeof value.amount === "number" && Number.isFinite(value.amount) && value.amount > 0 && text(value.unit));
}

/** Strict new-data boundary. Dangling pantry links are retained for explicit
 * review, not silently detached or rejected with the entire recovery file. */
export function validateOccasions(value: unknown): asserts value is OccasionList[] {
  function fail(): never { throw new Error("Invalid occasion list data. Restore an intact inventory file."); }
  if (!Array.isArray(value)) fail();
  const ids = new Set<string>();
  const identity = (id: unknown) => {
    if (!text(id) || ids.has(id)) fail();
    ids.add(id);
  };
  for (const list of value as unknown[]) {
    if (!object(list) || !text(list.name) || !isOccasionDestination(list.destination) ||
      typeof list.show_with_household !== "boolean" || !Array.isArray(list.rows) ||
      !stamp(list.created_at) || !stamp(list.updated_at) ||
      !(list.completed_at === null || stamp(list.completed_at)) ||
      !(list.deleted_at === null || stamp(list.deleted_at))) fail();
    identity(list.id);
    if ((list.completed_at !== null || list.deleted_at !== null) && list.show_with_household) fail();
    for (const row of list.rows as unknown[]) {
      if (!object(row) || !text(row.name) || !text(row.unit) || !packageValid(row.package_size) ||
        typeof row.amount !== "number" || !Number.isFinite(row.amount) || row.amount <= 0 || !Number.isFinite(roundQty(row.amount)) || roundQty(row.amount) <= 0 ||
        !(row.pantry_item_id === null || text(row.pantry_item_id)) ||
        !stamp(row.created_at) || !stamp(row.updated_at) ||
        !(row.deleted_at === null || stamp(row.deleted_at)) ||
        !(row.carted_at === null || stamp(row.carted_at))) fail();
      identity(row.id);
      if (row.purchase !== null) {
        const purchase = row.purchase;
        if (!object(purchase) || !stamp(purchase.at) || !isOccasionDestination(purchase.destination) ||
          !(purchase.pantry_item_id === null || text(purchase.pantry_item_id)) ||
          (purchase.destination === "pantry" ? purchase.pantry_item_id === null || purchase.pantry_item_id !== row.pantry_item_id : purchase.pantry_item_id !== null)) fail();
      }
      if (row.carted_at !== null && (row.purchase !== null || row.deleted_at !== null || list.completed_at !== null || list.deleted_at !== null)) fail();
    }
  }
}
