import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildExport, checkStaleness, parseImport } from "../domain/exportImport";
import { duplicateOccasion, rowFromItem, validateOccasions, type OccasionInput } from "../domain/occasions";
import { planUnitChange } from "../domain/units";
import { type OccasionList } from "../types";
import { DOC_KEY, SNAPSHOT_PREFIX, memoryAdapter, type StorageAdapter } from "./adapter";
import { emptyDoc, loadDoc } from "./doc";
import { migrateDoc, NewerSchemaError } from "./migrations";
import { createStore } from "./store";
import { includedOccasions } from "./selectors";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

function setup(adapter: StorageAdapter = memoryAdapter()) {
  let instant = Date.parse("2026-12-19T12:00:00.000Z");
  const now = () => new Date(instant++).toISOString();
  const store = createStore(adapter, { now });
  const item = store.createItem({ name: "Rice", quantity: 4, unit: "bag", package_size: { amount: 500, unit: "g" }, restock_amount: 9 });
  const list = (patch: Partial<OccasionInput> = {}) => store.createOccasion({
    name: "Birthday", destination: "occasion", show_with_household: false, rows: [rowFromItem(item)], ...patch,
  });
  return { store, item, list, adapter, now };
}

describe("occasion intentions and lifecycle", () => {
  it("copies only a name/unit/package/link with Buy 1; creating/editing/staging never changes household data", () => {
    const { store, item, list } = setup();
    store.flagManual(item.id); store.setShoppingAmount(item.id, 8); store.stageItem(item.id);
    const before = structuredClone({ items: store.getDoc().items, events: store.getDoc().events, extras: store.getDoc().extras });
    const occasion = list();
    const row = occasion.rows[0]!;
    expect(row).toMatchObject({ name: "Rice", unit: "bag", package_size: { amount: 500, unit: "g" }, amount: 1, pantry_item_id: item.id, carted_at: null, purchase: null });
    expect(Object.keys(row)).not.toContain("quantity");
    store.editOccasionRow(occasion.id, row.id, { amount: 2.5 });
    expect(store.stageOccasionRow(occasion.id, row.id)).toBe(true);
    expect(store.stageOccasionRow(occasion.id, row.id)).toBe(false);
    store.putBackOccasionRow(occasion.id, row.id);
    expect({ items: store.getDoc().items, events: store.getDoc().events, extras: store.getDoc().extras }).toEqual(before);
    expect(row.amount).toBe(2.5);
  });

  it.each([0, -1, NaN, Infinity, Number.MAX_VALUE, 0.0001])("rejects invalid occasion amount %s before any mutation", (amount) => {
    const { store, list } = setup();
    const occasion = list();
    const before = JSON.stringify(store.getDoc());
    expect(() => store.editOccasionRow(occasion.id, occasion.rows[0]!.id, { amount })).toThrow(/greater than zero|remove/);
    expect(() => store.addOccasionRows(occasion.id, [{ name: "Candles", unit: "count", amount }])).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(before);
  });

  it("validates all rows before creating or appending anything", () => {
    const { store, list } = setup();
    const occasion = list({ rows: [] });
    const before = JSON.stringify(store.getDoc());
    const rows = [{ name: "Candles", unit: "count", amount: 2 }, { name: " ", unit: "bag", amount: 1 }];
    expect(() => store.addOccasionRows(occasion.id, rows)).toThrow();
    expect(() => list({ rows })).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(occasion.completed_at).toBeNull();
  });

  it("saves a complete edit atomically, preserves bought rows, and soft-deletes deselected intentions", () => {
    const { store, item, list } = setup();
    const purpose = list({ rows: [rowFromItem(item), { name: "Candles", unit: "count", amount: 4 }] });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [purpose.id] });
    const current = store.getDoc().occasions[0]!;
    const bought = structuredClone(current.rows[0]);
    const oldPending = current.rows[1]!;
    const before = JSON.stringify(store.getDoc());
    const input: OccasionInput = { name: "Edited birthday", destination: "pantry", show_with_household: false, rows: [
      { id: oldPending.id, name: "Candles", unit: "count", amount: 0, pantry_item_id: null },
    ] };
    expect(() => store.saveOccasion(current.id, input)).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(before);
    const writes = store.getDoc().settings.writes_since_export;
    store.saveOccasion(current.id, { ...input, rows: [{ name: "Plates", unit: "pack", amount: 3 }] });
    expect(current.name).toBe("Edited birthday");
    expect(current.rows.find((row) => row.id === bought!.id)).toEqual(bought);
    expect(current.rows.find((row) => row.id === oldPending.id)!.deleted_at).not.toBeNull();
    expect(current.rows.find((row) => row.name === "Plates")).toMatchObject({ amount: 3, purchase: null });
    expect(store.getDoc().settings.writes_since_export).toBe(writes + 1);
  });

  it("a draft cannot silently retarget an existing link or reset a bought row", () => {
    const { store, item, list } = setup();
    const purpose = list();
    const input: OccasionInput = { name: purpose.name, destination: purpose.destination, show_with_household: false,
      rows: [{ ...rowFromItem(item), id: purpose.rows[0]!.id, pantry_item_id: null }] };
    const before = JSON.stringify(store.getDoc());
    expect(() => store.saveOccasion(purpose.id, input)).toThrow(/Review pantry link/);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [purpose.id] });
    store.reopenOccasion(purpose.id);
    expect(() => store.saveOccasion(purpose.id, { ...input, rows: [{ ...input.rows[0]!, pantry_item_id: item.id }] })).toThrow(/list changed/);
  });

  it.each(["row", "list"])("a detached extra's %s edit clears package context only when its unit changes", (method) => {
    const { store, item, list } = setup();
    const purpose = list({ destination: "pantry" });
    const id = purpose.rows[0]!.id;
    store.reviewOccasionLink(purpose.id, id, null, 1);
    const edit = (unit: string, amount: number) => {
      if (method === "row") store.editOccasionRow(purpose.id, id, { unit, amount, name: "Party rice" });
      else {
        const row = purpose.rows.find((value) => value.id === id)!;
        store.saveOccasion(purpose.id, { name: purpose.name, destination: purpose.destination, show_with_household: false,
          rows: [{ ...row, unit, amount, name: "Party rice" }] });
      }
    };
    edit("bag", 2);
    expect(purpose.rows.find((row) => row.id === id)!.package_size).toEqual({ amount: 500, unit: "g" });
    const before = JSON.stringify(store.getDoc());
    expect(() => edit("g", 0)).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(before);
    edit("g", 500);
    expect(purpose.rows.find((row) => row.id === id)).toMatchObject({ unit: "g", amount: 500, package_size: null });
    expect(item.quantity).toBe(4);
    store.stageOccasionRow(purpose.id, id); store.checkout({ household: false, occasionIds: [purpose.id] });
    store.reopenOccasion(purpose.id);
    const bought = JSON.stringify(store.getDoc());
    expect(() => edit("bag", 2)).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(bought);
  });

  it("blocks destination changes while staged; finish/reopen never buys and leaves inclusion off", () => {
    const { store, list } = setup();
    const occasion = list({ show_with_household: true });
    const row = occasion.rows[0]!;
    store.stageOccasionRow(occasion.id, row.id);
    const before = JSON.stringify(store.getDoc());
    expect(() => store.editOccasion(occasion.id, { destination: "pantry" })).toThrow(/Put this list's items back/);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    const items = structuredClone(store.getDoc().items);
    const events = structuredClone(store.getDoc().events);
    store.finishOccasion(occasion.id);
    expect(occasion.completed_at).not.toBeNull();
    expect(row.carted_at).toBeNull();
    expect(row.purchase).toBeNull();
    expect(occasion.show_with_household).toBe(false);
    store.reopenOccasion(occasion.id);
    expect(occasion.completed_at).toBeNull();
    expect(occasion.show_with_household).toBe(false);
    expect(store.getDoc().items).toEqual(items);
    expect(store.getDoc().events).toEqual(events);
  });

  it("remove/Undo preserves staging, no purchase; checkout retires the Undo receipt", () => {
    const { store, list } = setup();
    const occasion = list();
    const row = occasion.rows[0]!;
    store.stageOccasionRow(occasion.id, row.id);
    const carted = row.carted_at;
    const receipt = store.removeOccasionRow(occasion.id, row.id);
    expect(occasion.completed_at).toBeNull(); // an empty list is not a purchase
    expect(row.purchase).toBeNull();
    store.undoOccasionRemoval(receipt);
    expect(row.deleted_at).toBeNull();
    expect(row.carted_at).toBe(carted);
    store.addOccasionRows(occasion.id, [{ name: "Plates", unit: "pack", amount: 1 }]);
    const second = occasion.rows[1]!;
    store.stageOccasionRow(occasion.id, second.id);
    const removed = store.removeOccasionRow(occasion.id, row.id);
    store.checkout({ household: false, occasionIds: [occasion.id] });
    store.undoOccasionRemoval(removed);
    expect(store.getDoc().occasions[0]!.rows[0]!.deleted_at).not.toBeNull();
  });

  it("auto-completes bought lists; duplicate is a fresh unsaved intention and bought rows remain immutable", () => {
    const { store, list } = setup();
    const original = list({ destination: "pantry", show_with_household: true });
    store.stageOccasionRow(original.id, original.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [original.id] });
    const completed = store.getDoc().occasions[0]!;
    expect(completed.completed_at).not.toBeNull();
    expect(completed.show_with_household).toBe(false);
    const before = JSON.stringify(store.getDoc());
    const draft = duplicateOccasion(completed);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(draft).toMatchObject({ destination: "pantry", show_with_household: false });
    const copy = store.createOccasion(draft);
    expect(copy.id).not.toBe(completed.id);
    expect(copy.rows[0]!.id).not.toBe(completed.rows[0]!.id);
    expect(copy.rows[0]).toMatchObject({ amount: 1, carted_at: null, purchase: null, deleted_at: null });
    store.reopenOccasion(completed.id);
    expect(() => store.editOccasionRow(completed.id, completed.rows[0]!.id, { amount: 2 })).toThrow(/Bought/);
    expect(() => store.stageOccasionRow(completed.id, completed.rows[0]!.id)).toThrow(/Bought/);
    expect(store.checkout({ household: false, occasionIds: [completed.id] })).toEqual({ ok: true, itemCount: 0, extras: [] });
  });

  it("destination edits retain earlier receipts; deleting a list never rolls back pantry purchases", () => {
    const { store, item, list } = setup();
    const occasion = list({ destination: "pantry", rows: [rowFromItem(item), { name: "Candles", unit: "count", amount: 4 }] });
    store.stageOccasionRow(occasion.id, occasion.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [occasion.id] });
    const current = store.getDoc().occasions[0]!;
    const receipt = structuredClone(current.rows[0]!.purchase);
    store.editOccasion(current.id, { destination: "occasion" });
    expect(current.rows[0]!.purchase).toEqual(receipt);
    expect(store.getDoc().items[0]!.quantity).toBe(5);
    const history = structuredClone(store.getDoc().events);
    store.deleteOccasion(current.id);
    expect(current.deleted_at).not.toBeNull();
    expect(current.show_with_household).toBe(false);
    expect(store.getDoc().items[0]!.quantity).toBe(5);
    expect(store.getDoc().events).toEqual(history);
  });

  it("only explicitly included active lists join ordinary Shopping and its count", () => {
    const { store, list } = setup();
    const hidden = list();
    const included = list({ show_with_household: true });
    expect(includedOccasions(store.getDoc()).map((value) => value.id)).toEqual([included.id]);
    store.finishOccasion(included.id);
    expect(includedOccasions(store.getDoc())).toEqual([]);
    store.reopenOccasion(included.id);
    expect(includedOccasions(store.getDoc())).toEqual([]);
    store.editOccasion(hidden.id, { show_with_household: true });
    store.deleteOccasion(hidden.id);
    expect(includedOccasions(store.getDoc())).toEqual([]);
  });
});

describe("scoped atomic checkout", () => {
  it("off-site buys and home unlinked extras never alter household stock/events/flags/cart", () => {
    const { store, item, list } = setup();
    store.flagManual(item.id); store.stageItem(item.id);
    const away = list();
    const candles = list({ destination: "pantry", rows: [{ name: "Birthday candles", unit: "count", amount: 12 }] });
    const before = structuredClone({ items: store.getDoc().items, events: store.getDoc().events, extras: store.getDoc().extras });
    for (const purpose of [away, candles]) store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    expect(store.checkout({ household: false, occasionIds: [away.id, candles.id] })).toMatchObject({ ok: true, occasionCount: 2, pantryCount: 0 });
    expect({ items: store.getDoc().items, events: store.getDoc().events, extras: store.getDoc().extras }).toEqual(before);
    expect(store.getDoc().settings.last_trip_ended_at).toBeNull();
    expect(store.getDoc().occasions.map((l) => l.rows[0]!.purchase)).toEqual([
      expect.objectContaining({ destination: "occasion", pantry_item_id: null }),
      expect.objectContaining({ destination: "occasion", pantry_item_id: null }),
    ]);
  });

  it("a home-event addition preserves an independently unbought household flag/plan/cart", () => {
    const { store, item, list } = setup();
    store.flagManual(item.id); store.setShoppingAmount(item.id, 7); store.stageItem(item.id);
    const flags = [item.flagged, item.flag_source, item.flagged_at, item.shopping_amount, item.carted_at, item.verified_at];
    const purpose = list({ destination: "pantry" });
    store.editOccasionRow(purpose.id, purpose.rows[0]!.id, { amount: 3 });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [purpose.id] });
    const current = store.getDoc().items[0]!;
    expect(current.quantity).toBe(7);
    expect([current.flagged, current.flag_source, current.flagged_at, current.shopping_amount, current.carted_at, current.verified_at]).toEqual(flags);
    expect(store.getDoc().events.at(-1)).toMatchObject({ kind: "purchase", note: "For Birthday", qty_before: 4, qty_after: 7 });
  });

  it("household plus multiple purposes accumulate once per target with one event; excluded carts survive", () => {
    const memory = memoryAdapter(); let saves = 0;
    const { store, item, list } = setup({ ...memory, set: (key, value) => { if (key === DOC_KEY) saves++; memory.set(key, value); } });
    store.flagManual(item.id); store.setShoppingAmount(item.id, 2); store.stageItem(item.id);
    const first = list({ name: "Birthday", destination: "pantry" });
    const second = list({ name: "Weekend", destination: "pantry" });
    const hidden = list({ name: "Off-site", destination: "occasion" });
    for (const purpose of [first, second, hidden]) store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.editOccasionRow(second.id, second.rows[0]!.id, { amount: 3 });
    store.setQuantity(item.id, 10); // use the latest stock, not the list's creation time
    const count = store.getDoc().events.length;
    const writes = store.getDoc().settings.writes_since_export;
    let notifications = 0; store.subscribe(() => notifications++);
    const scope = { household: true, occasionIds: [first.id, second.id, first.id] };
    expect(store.checkout(scope)).toMatchObject({ ok: true, itemCount: 1, occasionCount: 2, pantryCount: 1 });
    expect(saves).toBe(1); expect(notifications).toBe(1);
    expect(store.getDoc().items[0]).toMatchObject({ quantity: 16, flagged: false });
    expect(store.getDoc().items[0]!.shopping_amount).toBeUndefined();
    expect(store.getDoc().items[0]!.carted_at).toBeUndefined();
    expect(store.getDoc().events.slice(count)).toEqual([expect.objectContaining({ qty_before: 10, qty_after: 16, note: "For Birthday; Weekend (with household shopping)", kind: "purchase" })]);
    expect(store.getDoc().settings.writes_since_export).toBe(writes + 1);
    expect(store.getDoc().occasions[2]!.rows[0]!.carted_at).not.toBeNull();
    expect(store.checkout(scope)).toEqual({ ok: true, itemCount: 0, extras: [] });
    expect(store.getDoc().items[0]!.quantity).toBe(16);
    const reopened = createStore(memory);
    reopened.checkout(scope);
    expect(reopened.getDoc().items[0]!.quantity).toBe(16);
  });

  it("the default checkout never includes occasions, even if their inclusion preference is set", () => {
    const { store, list } = setup();
    const purpose = list({ destination: "pantry", show_with_household: true });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    expect(store.checkout()).toEqual({ ok: true, itemCount: 0, extras: [] });
    expect(purpose.rows[0]!.purchase).toBeNull();
    expect(store.getDoc().items[0]!.quantity).toBe(4);
  });

  it.each(["delete", "merge", "unit", "package", "clear package"])("blocks the entire selected cart for a stale %s link, before writing", (change) => {
    const { store, item, list } = setup();
    const purpose = list({ destination: "pantry" });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    const extra = store.addExtra("Household extra"); store.stageExtra(extra.id);
    if (change === "delete") store.softDelete(item.id);
    if (change === "merge") { const other = store.createItem({ name: "Other rice", unit: "bag", quantity: 2 }); store.mergeItems(other.id, item.id, 6); }
    if (change === "unit") store.changeUnit(item.id, "g", planUnitChange(item, "g"));
    if (change === "package") store.resizePackage(item.id, { amount: 1000, unit: "g" }, "count");
    if (change === "clear package") store.clearPackageSize(item.id);
    const before = JSON.stringify(store.getDoc());
    expect(store.checkout({ household: true, occasionIds: [purpose.id] })).toMatchObject({ ok: false, error: expect.stringContaining("Review pantry link") });
    expect(JSON.stringify(store.getDoc())).toBe(before);
    store.reviewOccasionLink(purpose.id, purpose.rows[0]!.id, null, 1); // explicit Keep as extra
    expect(purpose.rows[0]!.carted_at).toBeNull();
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    expect(store.checkout({ household: false, occasionIds: [purpose.id] }).ok).toBe(true);
    expect(store.getDoc().occasions[0]!.rows[0]!.purchase).toMatchObject({ destination: "occasion", pantry_item_id: null });
  });

  it("rename keeps a UUID link; reviewed relink captures current denomination and amount, without conversion", () => {
    const { store, item, list } = setup();
    const purpose = list({ destination: "pantry", rows: [rowFromItem(item), { name: "Cake", unit: "count", amount: 1 }] });
    store.editItem(item.id, { name: "Brown rice" });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    expect(store.checkout({ household: false, occasionIds: [purpose.id] }).ok).toBe(true);
    const replacement = store.createItem({ name: "Cake slices", unit: "slice", quantity: 3 });
    store.reviewOccasionLink(purpose.id, purpose.rows[1]!.id, replacement.id, 6);
    const row = store.getDoc().occasions[0]!.rows[1]!;
    expect(row).toMatchObject({ name: "Cake slices", unit: "slice", package_size: null, amount: 6, pantry_item_id: replacement.id, carted_at: null });
  });

  it("quota failure retains all data/cart; retry books once, and foreign storage refuses checkout", () => {
    const memory = memoryAdapter(); let fail = false;
    const adapter = { ...memory, set: (key: string, value: string) => { if (fail && key === DOC_KEY) throw new Error("quota"); memory.set(key, value); } };
    const { store, list } = setup(adapter);
    const purpose = list({ destination: "pantry" }); store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.flush();
    const before = JSON.stringify(store.getDoc()); const raw = adapter.get(DOC_KEY);
    fail = true;
    const scope = { household: false, occasionIds: [purpose.id] };
    expect(store.checkout(scope).ok).toBe(false);
    expect(JSON.stringify(store.getDoc())).toBe(before); expect(adapter.get(DOC_KEY)).toBe(raw);
    fail = false;
    expect(store.checkout(scope).ok).toBe(true);
    expect(store.getDoc().items[0]!.quantity).toBe(5);
    expect(store.checkout(scope).ok).toBe(true);
    expect(store.getDoc().items[0]!.quantity).toBe(5);
    const another = store.createOccasion({ name: "Next", destination: "pantry", show_with_household: false, rows: [rowFromItem(store.getDoc().items[0]!)] });
    store.stageOccasionRow(another.id, another.rows[0]!.id); store.flush();
    const foreign = JSON.stringify({ ...store.getDoc(), foreign: true }); memory.set(DOC_KEY, foreign);
    expect(store.checkout({ household: false, occasionIds: [another.id] }).ok).toBe(false);
    expect(memory.get(DOC_KEY)).toBe(foreign);
    expect(store.getDoc().occasions[1]!.rows[0]!.purchase).toBeNull();
  });
});

describe("schema, full inventory files and recovery", () => {
  it("pure v1 migration preserves every existing field and old snapshot bytes; repeated load does not remigrate", () => {
    const { store, adapter } = setup(); store.flush();
    const current = structuredClone(store.getDoc()) as unknown as Record<string, unknown>;
    delete current.occasions; current.schema_version = 1; current.legacy = { preserve: true };
    const raw = JSON.stringify(current, null, 2);
    const original = structuredClone(current);
    const migrated = migrateDoc(current);
    expect(current).toEqual(original);
    expect(migrated).toEqual({ ...original, schema_version: 2, occasions: [] });
    adapter.set(DOC_KEY, raw);
    expect(loadDoc(adapter).status).toBe("migrated");
    expect(adapter.get(`${SNAPSHOT_PREFIX}pre-migrate-v1`)).toBe(raw);
    expect(loadDoc(adapter).status).toBe("loaded");
    const parsed = parseImport(raw);
    expect(parsed).toMatchObject({ ok: true, doc: { schema_version: 2, occasions: [] } });
    expect(() => migrateDoc({ ...migrated, schema_version: 3 })).toThrow(NewerSchemaError);
  });

  it("round-trips all lists/receipts/tombstones/cart; list-only changes protect stale restores and captured saves", () => {
    const { store, list, adapter, now } = setup();
    const purpose = list({ rows: [{ name: "Candles", unit: "count", amount: 4 }, { name: "Plates", unit: "pack", amount: 2 }] });
    store.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    store.checkout({ household: false, occasionIds: [purpose.id] });
    const current = store.getDoc().occasions[0]!;
    store.stageOccasionRow(current.id, current.rows[1]!.id); store.flush();
    const output = store.buildExport();
    expect(output.counts).toMatchObject({ occasions: 1, occasion_rows: 2 });
    const parsed = parseImport(JSON.stringify(output));
    if (!parsed.ok) throw new Error(parsed.detail);
    const restored = createStore(memoryAdapter(), { now });
    expect(restored.importReplace(parsed.doc).ok).toBe(true);
    expect(restored.getDoc().occasions).toEqual(store.getDoc().occasions);
    expect(createStore(adapter).getDoc().occasions).toEqual(store.getDoc().occasions);
    const old = structuredClone(store.getDoc());
    store.editOccasion(current.id, { name: "Renamed birthday" });
    expect(checkStaleness(store.getDoc(), old).incomingIsOlder).toBe(true);
    expect(store.recordExport(output)).toBe(true);
    expect(store.getDoc().settings.writes_since_export).toBe(1);
    store.deleteOccasion(current.id);
    const deleted = parseImport(JSON.stringify(store.buildExport()));
    if (!deleted.ok) throw new Error(deleted.detail);
    expect(deleted.doc.occasions[0]!.deleted_at).not.toBeNull();
    expect(checkStaleness(deleted.doc, old).incomingIsOlder).toBe(true);
    expect(buildExport(deleted.doc, now()).occasions).toEqual(deleted.doc.occasions);
  });

  it.each([
    ["missing lists", (_l: OccasionList[]): undefined => undefined],
    ["duplicate IDs", (l: OccasionList[]) => [l[0], structuredClone(l[0])]],
    ["negative amount", (l: OccasionList[]) => { l[0]!.rows[0]!.amount = -1; return l; }],
    ["zero amount", (l: OccasionList[]) => { l[0]!.rows[0]!.amount = 0; return l; }],
    ["invalid date", (l: OccasionList[]) => { l[0]!.updated_at = "2026-02-30T00:00:00.000Z"; return l; }],
    ["invalid destination", (l: OccasionList[]) => { (l[0] as unknown as Record<string, unknown>).destination = "somewhere"; return l; }],
    ["bought and carted", (l: OccasionList[]) => { l[0]!.rows[0]!.purchase = { at: l[0]!.created_at, destination: "occasion", pantry_item_id: null }; l[0]!.rows[0]!.carted_at = l[0]!.created_at; return l; }],
    ["completed and included", (l: OccasionList[]) => { l[0]!.completed_at = l[0]!.created_at; l[0]!.show_with_household = true; return l; }],
  ] as const)("rejects %s without silently dropping data", (_label, damage) => {
    const { store, list } = setup(); list();
    const bad = damage(structuredClone(store.getDoc().occasions));
    expect(() => validateOccasions(bad)).toThrow();
    const before = JSON.stringify(store.getDoc());
    expect(parseImport(JSON.stringify({ ...store.getDoc(), occasions: bad })).ok).toBe(false);
    expect(JSON.stringify(store.getDoc())).toBe(before);
  });

  it("retains a dangling link on restore for explicit review; never silently detaches", () => {
    const { store, list } = setup(); const purpose = list({ destination: "pantry" });
    const doc = structuredClone(store.getDoc()); doc.items = [];
    const parsed = parseImport(JSON.stringify(doc));
    if (!parsed.ok) throw new Error(parsed.detail);
    const restored = createStore(memoryAdapter()); restored.importReplace(parsed.doc);
    restored.stageOccasionRow(purpose.id, purpose.rows[0]!.id);
    expect(restored.checkout({ household: false, occasionIds: [purpose.id] })).toMatchObject({ ok: false });
    expect(restored.getDoc().occasions[0]!.rows[0]!.pantry_item_id).not.toBeNull();
    expect(emptyDoc().occasions).toEqual([]);
  });

  it("compares list-only ISO edits by their instant, including valid fractional precision", () => {
    const { store, list } = setup(); list();
    const local = structuredClone(store.getDoc());
    const incoming = structuredClone(local);
    local.occasions[0]!.updated_at = "2026-12-19T13:00:00Z";
    incoming.occasions[0]!.updated_at = "2026-12-19T13:00:00.100Z";
    validateOccasions(local.occasions); validateOccasions(incoming.occasions);
    expect(checkStaleness(local, incoming).incomingIsOlder).toBe(false);
    expect(checkStaleness(incoming, local).incomingIsOlder).toBe(true);
  });
});
