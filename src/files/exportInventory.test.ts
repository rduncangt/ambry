import { describe, expect, it } from "vitest";
import { memoryAdapter } from "../store/adapter";
import { emptyDoc } from "../store/doc";
import { createStore } from "../store/store";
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
  it("protects exactly the captured data while edits made during a save remain dirty after reload", async () => {
    const { store, adapter, item } = fixture();
    const pending = pendingSave();
    const saving = saveInventory(store, pending.save);
    store.adjustQuantity(item.id, 1); store.addExtra("Rice");
    const captured = JSON.parse(pending.captured().text);
    expect(captured.items[0].quantity).toBe(10); expect(captured.extras).toEqual([]);
    expect(store.getDoc().settings.last_export_at).toBeNull();
    pending.complete({ outcome: "saved" }); await saving;
    expect(store.getDoc().settings.writes_since_export).toBe(2);
    expect(store.getDoc().settings.last_export_at).not.toBeNull();
    store.flush();
    expect(createStore(adapter).getDoc().settings.writes_since_export).toBe(2);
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
  it("a successful old-pantry write cannot mark a restored pantry clean or mutate its bookkeeping", async () => {
    const { store } = fixture();
    const pending = pendingSave(); const saving = saveInventory(store, pending.save);
    const replacement = emptyDoc(); replacement.settings.writes_since_export = 9;
    expect(store.importReplace(replacement).ok).toBe(true);
    const before = JSON.stringify(store.getDoc());
    pending.complete({ outcome: "saved" });
    expect((await saving).earlierPantry).toBe(true);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    await saveInventory(store, async () => ({ outcome: "saved" }));
    expect(store.getDoc().settings.writes_since_export).toBe(0); store.flush();
  });
  it.each(["cancelled", "failed", "busy", "loading", "denied", "same-default", "comparison-failed"] as const)("%s never acknowledges the capture", async (outcome) => {
    const { store } = fixture(); const before = JSON.stringify(store.getDoc());
    await saveInventory(store, async () => ({ outcome }));
    expect(JSON.stringify(store.getDoc())).toBe(before); store.flush();
  });
  it("a successful share/download is recorded only as its snapshot, and dated saves never select a default", async () => {
    const { store } = fixture();
    let request!: FileRequest;
    await saveInventory(store, async (value) => { request = value; return { outcome: "shared" }; }, "dated-copy");
    expect(request.routine).toBe(false);
    expect(request.name).toMatch(/^ambry-backup-.*\.json$/);
    expect(store.getDoc().settings.writes_since_export).toBe(0);
    store.addExtra("Candles");
    await saveInventory(store, async () => ({ outcome: "downloaded" }));
    expect(store.getDoc().settings.writes_since_export).toBe(0); store.flush();
  });
  it("file success still acknowledges the snapshot when remembering its destination fails", async () => {
    const { store } = fixture();
    const result = await saveInventory(store, async () => ({ outcome: "saved", remembered: false, name: "B.json", previousName: "A.json" }));
    expect(result.remembered).toBe(false);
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
