import { afterEach, describe, expect, it, vi } from "vitest";
import { indexedFilePreference, type ChosenFile } from "./defaultFile";

afterEach(() => vi.unstubAllGlobals());
function database() {
  const request = { result: undefined } as unknown as IDBRequest;
  const store = { get: vi.fn(() => request), put: vi.fn(() => request) };
  const tx = { objectStore: () => store, error: new DOMException("quota", "QuotaExceededError") } as unknown as IDBTransaction;
  const db = { transaction: () => tx, close: vi.fn() };
  const opening = { result: db } as unknown as IDBOpenDBRequest;
  vi.stubGlobal("indexedDB", { open: () => opening });
  const fire = (node: object, name: string) => (node as Record<string, (event: Event) => void>)[name]?.(new Event(name.slice(2)));
  return { request, store, tx, db, opening, fire };
}
const handle = { kind: "file", name: "B.json", requestPermission: async () => "granted", createWritable: async () => ({}) } as unknown as ChosenFile;

describe("device-local handle preference transaction", () => {
  it("request success does not acknowledge retention before transaction commit", async () => {
    const { opening, request, tx, fire } = database();
    const preference = indexedFilePreference();
    let complete = false;
    const writing = preference.write(handle).then(() => { complete = true; });
    fire(opening, "onsuccess"); fire(request, "onsuccess");
    await Promise.resolve(); expect(complete).toBe(false);
    fire(tx, "oncomplete"); await writing; expect(complete).toBe(true);
  });
  it("an aborted transaction rejects even after a successful put request", async () => {
    const { opening, request, tx, fire } = database();
    const writing = indexedFilePreference().write(handle);
    const rejection = expect(writing).rejects.toThrow("quota");
    fire(opening, "onsuccess"); fire(request, "onsuccess"); fire(tx, "onabort");
    await rejection;
  });
  it("blocked open cannot later write after failure was reported", async () => {
    const { opening, store, db, fire } = database();
    const writing = indexedFilePreference().write(handle);
    const rejection = expect(writing).rejects.toThrow("unavailable");
    fire(opening, "onblocked"); await rejection;
    fire(opening, "onsuccess");
    expect(store.put).not.toHaveBeenCalled(); expect(db.close).toHaveBeenCalledOnce();
  });
  it("malformed stored choices surface a load error without reading a user file", async () => {
    const { opening, request, tx, fire } = database();
    Object.defineProperty(request, "result", { value: { name: "pretend.json" } });
    const reading = indexedFilePreference().read();
    const rejection = expect(reading).rejects.toThrow("could not be read");
    fire(opening, "onsuccess"); fire(tx, "oncomplete"); await rejection;
  });
});
