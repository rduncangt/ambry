import { describe, expect, it } from "vitest";
import { memoryAdapter } from "../store/adapter";
import { emptyDoc } from "../store/doc";
import { createStore } from "../store/store";
import { inventoryCopyState } from "../store/selectors";
import { saveInventory } from "./exportInventory";
import type { FileRequest, FileResult } from "./saveFile";

function pendingSave() {
  let complete!: (result: FileResult) => void;
  let captured!: FileRequest;
  const save = (request: FileRequest) => { captured = request; return new Promise<FileResult>((resolve) => { complete = resolve; }); };
  return { save, complete: (result: FileResult) => complete(result), captured: () => captured };
}
function fixture() {
  const adapter = memoryAdapter();
  const store = createStore(adapter);
  const item = store.createItem({ name: "Butter", quantity: 10, unit: "stick" });
  return { store, adapter, item };
}

describe("inventory export bookkeeping across asynchronous saves", () => {
  it("starts unrecorded even for an empty pantry, then distinguishes copied state and later writes", async () => {
    const { store } = fixture();
    expect(inventoryCopyState(emptyDoc().settings)).toBe("unrecorded");
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unrecorded");
    await saveInventory(store, async () => ({ outcome: "saved" }));
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unchanged");
    // Being quiet never prevents another explicit copy.
    await saveInventory(store, async () => ({ outcome: "saved" }));
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unchanged");
    store.addExtra("Rice");
    expect(inventoryCopyState(store.getDoc().settings)).toBe("changed");
    store.flush();
  });
  it.each([undefined, null, "", "not a date", "0", "2026-12-16", "2026-02-30T00:00:00.000Z", "2025-02-29T12:00:00Z", "2026-01-01T24:00:00Z"])(
    "does not claim a recorded copy for malformed legacy metadata %j", (stamp) => {
      const settings = { ...emptyDoc().settings, last_export_at: stamp };
      const before = structuredClone(settings);
      expect(inventoryCopyState(settings as ReturnType<typeof emptyDoc>["settings"])).toBe("unrecorded");
      expect(settings).toEqual(before);
    },
  );
  it.each(["1990-01-01T00:00:00.000Z", "2099-12-31T23:59:59Z", "2024-02-29T12:30:00.123456Z", "2099-02-28T23:59:59.5+05:30"])(
    "keeps valid past/future ISO copies quiet without an age threshold: %s", (stamp) => {
      const settings = { ...emptyDoc().settings, last_export_at: stamp };
      expect(inventoryCopyState(settings)).toBe("unchanged");
      expect(inventoryCopyState({ ...settings, writes_since_export: 1 })).toBe("changed");
    },
  );
  it("protects exactly the captured data while edits made during a save remain dirty after reload", async () => {
    const { store, adapter, item } = fixture();
    const pending = pendingSave();
    const saving = saveInventory(store, pending.save);
    store.adjustQuantity(item.id, 1); store.addExtra("Rice");
    const captured = JSON.parse(pending.captured().text);
    expect(captured.items[0].quantity).toBe(10); expect(captured.extras).toEqual([]);
    expect(store.getDoc().settings.last_export_at).toBeNull();
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unrecorded");
    pending.complete({ outcome: "saved" }); await saving;
    expect(store.getDoc().settings.writes_since_export).toBe(2);
    expect(store.getDoc().settings.last_export_at).not.toBeNull();
    expect(inventoryCopyState(store.getDoc().settings)).toBe("changed");
    store.flush();
    expect(createStore(adapter).getDoc().settings.writes_since_export).toBe(2);
    expect(inventoryCopyState(createStore(adapter).getDoc().settings)).toBe("changed");
  });
  it("checkout during an open save stays unprotected even though checkout swaps the document", async () => {
    const { store, item } = fixture();
    store.flagManual(item.id); store.stageItem(item.id);
    const pending = pendingSave(); const saving = saveInventory(store, pending.save);
    expect(store.checkout().ok).toBe(true);
    pending.complete({ outcome: "saved" });
    expect((await saving).earlierPantry).toBeUndefined();
    expect(store.getDoc().settings.writes_since_export).toBe(1);
    expect(store.getDoc().items[0]?.quantity).toBe(11); store.flush();
  });
  it.each([
    { stamp: null, writes: 0, state: "unrecorded" },
    { stamp: "2020-01-01T00:00:00.000Z", writes: 0, state: "unchanged" },
    { stamp: "2020-01-01T00:00:00.000Z", writes: 9, state: "changed" },
  ])("retains imported copy state $state when an old-pantry save completes", async ({ stamp, writes, state }) => {
    const { store } = fixture();
    const pending = pendingSave(); const saving = saveInventory(store, pending.save);
    const replacement = emptyDoc();
    replacement.settings.last_export_at = stamp;
    replacement.settings.writes_since_export = writes;
    expect(store.importReplace(replacement).ok).toBe(true);
    const before = JSON.stringify(store.getDoc());
    expect(inventoryCopyState(store.getDoc().settings)).toBe(state);
    pending.complete({ outcome: "saved" });
    expect((await saving).earlierPantry).toBe(true);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(inventoryCopyState(store.getDoc().settings)).toBe(state);
    await saveInventory(store, async () => ({ outcome: "saved" }));
    expect(store.getDoc().settings.writes_since_export).toBe(0); store.flush();
  });
  it.each(["cancelled", "failed", "busy", "loading", "denied", "same-default", "comparison-failed"] as const)("%s never acknowledges the capture", async (outcome) => {
    const { store } = fixture();
    store.recordExport(store.buildExport());
    store.addExtra("Candles");
    const before = JSON.stringify(store.getDoc());
    await saveInventory(store, async () => ({ outcome }));
    expect(inventoryCopyState(store.getDoc().settings)).toBe("changed");
    expect(JSON.stringify(store.getDoc())).toBe(before); store.flush();
  });
  it("a successful share/download is recorded only as its snapshot, and dated saves never select a default", async () => {
    const { store } = fixture();
    let request!: FileRequest;
    await saveInventory(store, async (value) => { request = value; return { outcome: "shared" }; }, "dated-copy");
    expect(request.routine).toBe(false);
    expect(request.name).toMatch(/^ambry-backup-.*\.json$/);
    expect(store.getDoc().settings.writes_since_export).toBe(0);
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unchanged");
    store.addExtra("Candles");
    expect(inventoryCopyState(store.getDoc().settings)).toBe("changed");
    await saveInventory(store, async () => ({ outcome: "downloaded" }));
    expect(store.getDoc().settings.writes_since_export).toBe(0); store.flush();
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unchanged");
  });
  it("file success still acknowledges the snapshot when remembering its destination fails", async () => {
    const { store } = fixture();
    const result = await saveInventory(store, async () => ({ outcome: "saved", remembered: false, name: "B.json", previousName: "A.json" }));
    expect(result.remembered).toBe(false);
    expect(inventoryCopyState(store.getDoc().settings)).toBe("unchanged");
    expect(store.getDoc().settings.writes_since_export).toBe(0); store.flush();
  });
  it("stale or reused acknowledgements cannot overwrite a more recent saved revision", () => {
    const { store, item } = fixture();
    const older = store.buildExport(); store.adjustQuantity(item.id, 1);
    const newer = store.buildExport(); expect(store.recordExport(newer)).toBe(true);
    store.adjustQuantity(item.id, 1);
    const before = JSON.stringify(store.getDoc());
    expect(store.recordExport(older)).toBe(false); expect(store.recordExport(newer)).toBe(false);
    expect(JSON.stringify(store.getDoc())).toBe(before); store.flush();
  });
});
