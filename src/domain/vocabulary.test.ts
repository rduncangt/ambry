import { describe, expect, it } from "vitest";
import { emptyDoc } from "../store/doc";
import { migrateDoc } from "../store/migrations";
import type { Item } from "../types";
import { organizationValues, planVocabularyRename } from "./vocabulary";

const item = (id: string, location: string, deleted_at: string | null = null) =>
  ({ id, location, category: "Vegetables", deleted_at }) as Item;

describe("organization vocabulary", () => {
  it("dedupes by trim/case without item-name singularization or accent folding", () => {
    const doc = emptyDoc();
    doc.items = [item("1", " Fridge "), item("2", "fridge"), item("3", "Fridges"), item("4", "Frídge")];
    doc.settings.declared_locations = ["FRIDGE", "Garage"];
    expect(organizationValues(doc, "location")).toEqual(["Fridge", "Fridges", "Frídge", "Garage"]);
  });
  it("plans all case variants including deleted items and declared/suggested labels without mutation", () => {
    const doc = emptyDoc();
    doc.items = [item("1", "fridge"), item("2", "FRIDGE", "2026-12-01"), item("3", "pantry")];
    doc.settings.declared_locations = ["Fridge", "Garage"];
    const before = structuredClone(doc);
    expect(planVocabularyRename(doc, "location", " Fridge ", " Cold storage ")).toMatchObject({
      name: "Cold storage", ids: ["1", "2"], liveCount: 1, deletedCount: 1,
      declaredLocations: ["Cold storage", "Garage"], suggestions: ["pantry", "Cold storage", "freezer"], changed: true,
    });
    expect(doc).toEqual(before);
  });
  it.each(["", " \n "])("rejects a blank target %j before any write", (name) => {
    const doc = emptyDoc();
    expect(() => planVocabularyRename(doc, "location", "fridge", name)).toThrow("Enter a name");
  });
  it("rejects distinct used, deleted, declared and seed targets instead of merging", () => {
    const doc = emptyDoc();
    doc.items = [item("1", "Garage"), item("2", "Attic", "2026-12-01")];
    doc.settings.declared_locations = ["Cellar"];
    for (const target of [" attic ", "CELLAR", "Freezer"]) {
      expect(() => planVocabularyRename(doc, "location", "garage", target)).toThrow("already exists");
    }
    expect(() => planVocabularyRename(doc, "location", "Missing", "New")).toThrow("no longer available");
  });
  it("allows case-only correction, omits no-ops and never shows seeds as real locations", () => {
    const doc = emptyDoc();
    expect(organizationValues(doc, "location")).toEqual([]);
    expect(planVocabularyRename(doc, "location", "fridge", "fridge").changed).toBe(false);
    expect(planVocabularyRename(doc, "location", "fridge", "Fridge").suggestions).toContain("Fridge");
    expect(organizationValues(doc, "category")).toEqual([]);
  });
  it("validates optional suggestions purely, including empty configuration and old backups", () => {
    const old = emptyDoc();
    expect(migrateDoc(old).settings.location_suggestions).toBeUndefined();
    const raw = { ...old, settings: { ...old.settings, location_suggestions: [" Cold ", 1, "COLD", "", "Garage"] } };
    const before = structuredClone(raw);
    expect(migrateDoc(raw).settings.location_suggestions).toEqual(["Cold", "Garage"]);
    expect(raw).toEqual(before);
    expect(migrateDoc({ ...old, settings: { ...old.settings, location_suggestions: [] } }).settings.location_suggestions).toEqual([]);
    expect(migrateDoc({ ...old, settings: { ...old.settings, location_suggestions: "bad" } }).settings.location_suggestions).toBeUndefined();
  });
});
