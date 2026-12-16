import { describe, expect, it } from "vitest";
import { parseImport } from "../domain/exportImport";
import { memoryAdapter } from "./adapter";
import { locationOptions, locationSummaries } from "./selectors";
import { createStore } from "./store";

function fixture() {
  const adapter = memoryAdapter();
  let tick = 0;
  const store = createStore(adapter, { now: () => new Date(Date.UTC(2026, 11, 16, 12, 0, tick++)).toISOString() });
  const a = store.createItem({ name: "Butter", quantity: 10, location: "fridge", category: "Dairy", unit: "stick" });
  store.flagManual(a.id); store.setShoppingAmount(a.id, 2); store.stageItem(a.id);
  const b = store.createItem({ name: "Old cheese", quantity: 3, location: "FRIDGE", category: "dairy" });
  store.softDelete(b.id);
  store.addLocation("Fridge");
  return { adapter, store, a, b };
}

describe("global organization rename", () => {
  it("commits once, preserves stock/cart/history/verification, and survives reload/restore", () => {
    const { adapter, store, a, b } = fixture();
    const before = structuredClone([a, b]);
    const events = structuredClone(store.getDoc().events);
    const writes = store.getDoc().settings.writes_since_export;
    let notifications = 0;
    store.subscribe(() => notifications++);
    expect(store.renameOrganization("location", "Fridge", " Cold storage ")).toBe("Cold storage");
    expect(notifications).toBe(1);
    expect(store.getDoc().settings.writes_since_export).toBe(writes + 1);
    expect(a.updated_at).toBe(b.updated_at);
    expect([a, b]).toEqual(before.map((row) => ({ ...row, location: "Cold storage", updated_at: a.updated_at })));
    expect(store.getDoc().events).toEqual(events);
    expect(locationOptions(store.getDoc())).toContain("Cold storage");
    expect(locationOptions(store.getDoc()).some((name) => name.toLowerCase() === "fridge")).toBe(false);
    store.flush();
    const reloaded = createStore(adapter);
    reloaded.restore(b.id);
    expect(reloaded.getDoc().items.map((row) => row.location)).toEqual(["Cold storage", "Cold storage"]);
    reloaded.flush();
    const parsed = parseImport(JSON.stringify(reloaded.buildExport()));
    expect(parsed.ok && parsed.doc.settings.location_suggestions).toEqual(["pantry", "Cold storage", "freezer"]);
  });
  it("supports empty declared shelves without creating seed cards or touching other fields", () => {
    const { store } = fixture();
    store.addLocation("Garage");
    const items = structuredClone(store.getDoc().items);
    store.renameOrganization("location", "Garage", "Spare room");
    expect(store.getDoc().items).toEqual(items);
    expect(locationSummaries(store.getDoc()).map((row) => row.location)).toEqual(["fridge", "Spare room"]);
    expect(store.getDoc().settings.declared_locations).toEqual(["Spare room"]);
    store.flush();
  });
  it("renames categories including tombstones and allows case-only spelling changes", () => {
    const { store, a, b } = fixture();
    const events = structuredClone(store.getDoc().events);
    store.renameOrganization("category", "dairy", "DAIRY");
    expect([a.category, b.category]).toEqual(["DAIRY", "DAIRY"]);
    expect(store.getDoc().settings.location_suggestions).toBeUndefined();
    expect(store.getDoc().events).toEqual(events);
    store.flush();
  });
  it("rejects invalid/stale/duplicate renames atomically, including targets on deleted rows", () => {
    const { store } = fixture();
    store.createItem({ name: "Peas", category: "Vegetables" });
    const before = JSON.stringify(store.getDoc());
    for (const to of [" ", "vegetables"]) expect(() => store.renameOrganization("category", "Dairy", to)).toThrow();
    expect(() => store.renameOrganization("location", "fridge", "FREEZER")).toThrow();
    expect(() => store.renameOrganization("location", "missing", "Elsewhere")).toThrow();
    expect(JSON.stringify(store.getDoc())).toBe(before);
    store.flush();
  });
  it("unchanged names do not count as writes", () => {
    const { store } = fixture();
    store.renameOrganization("location", "fridge", "Cold");
    const before = JSON.stringify(store.getDoc());
    store.renameOrganization("location", "Cold", " Cold ");
    expect(JSON.stringify(store.getDoc())).toBe(before);
    store.flush();
  });
});
