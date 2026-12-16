import { describe, expect, it, vi } from "vitest";
import type { ChosenFile, FilePreference } from "./defaultFile";
import { createFileSaver, type FileRequest } from "./saveFile";

const request: FileRequest = { text: "{\n  synthetic: true\n}\n", name: "ambry-inventory.json", description: "Ambry inventory", pickerId: "inventory", routine: true };
function file(name: string) {
  const stream = { write: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined), abort: vi.fn().mockResolvedValue(undefined) };
  const handle = { kind: "file" as const, name, requestPermission: vi.fn().mockResolvedValue("granted"),
    isSameEntry: vi.fn(async (other: ChosenFile) => other === handle),
    createWritable: vi.fn().mockResolvedValue(stream), stream };
  return handle;
}
function fixture(original: ChosenFile | null = null) {
  let stored = original;
  const preference: FilePreference = { read: vi.fn(async () => stored), write: vi.fn(async (value) => { stored = value; }) };
  const chosen = file("chosen.json");
  const picker = vi.fn(async () => chosen);
  const fallback = vi.fn().mockResolvedValue({ outcome: "downloaded" });
  const create = () => createFileSaver({ picker, preference, fallback });
  const saver = create();
  return { saver, create, preference, chosen, picker, fallback };
}
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { resolve, promise }; };

describe("explicit file saving with simulated browser APIs", () => {
  it("remembers an explicit choice only after close, then reuses it after reload without another picker", async () => {
    const { saver, create, picker, preference, chosen } = fixture();
    await saver.ready;
    expect(picker).not.toHaveBeenCalled();
    const closing = deferred<void>();
    chosen.stream.close.mockReturnValue(closing.promise);
    const saving = saver.save(request);
    await vi.waitFor(() => expect(chosen.stream.close).toHaveBeenCalledOnce());
    expect(preference.write).not.toHaveBeenCalled();
    expect(saver.getState()).toMatchObject({ busy: true, defaultName: null });
    closing.resolve();
    expect(await saving).toMatchObject({ outcome: "saved", name: "chosen.json" });
    expect(chosen.stream.write).toHaveBeenCalledWith(request.text);
    const reloaded = create(); await reloaded.ready;
    expect(chosen.requestPermission).not.toHaveBeenCalled();
    expect(await reloaded.save(request)).toMatchObject({ outcome: "saved" });
    expect(picker).toHaveBeenCalledOnce();
    expect(chosen.requestPermission).toHaveBeenCalledWith({ mode: "readwrite" });
  });
  it.each(["write", "close"] as const)("native %s failure aborts without replacing the default or downloading", async (method) => {
    const old = file("old.json");
    const { saver, preference, chosen, fallback } = fixture(old);
    await saver.ready;
    chosen.stream[method].mockRejectedValue(new Error("storage failed"));
    expect((await saver.save({ ...request, changeFile: true })).outcome).toBe("failed");
    expect(chosen.stream.abort).toHaveBeenCalledOnce();
    expect(preference.write).not.toHaveBeenCalled();
    expect(saver.getState().defaultName).toBe("old.json");
    expect(fallback).not.toHaveBeenCalled();
  });
  it("createWritable failure stays failed without falling through", async () => {
    const { saver, chosen, fallback } = fixture(); await saver.ready;
    chosen.createWritable.mockRejectedValue(new Error("missing file"));
    expect((await saver.save(request)).outcome).toBe("failed");
    expect(fallback).not.toHaveBeenCalled();
  });
  it("cancel keeps the original target and performs no write", async () => {
    const old = file("old.json");
    const { saver, picker, preference } = fixture(old); await saver.ready;
    picker.mockRejectedValue(new DOMException("cancel", "AbortError"));
    expect((await saver.save({ ...request, changeFile: true })).outcome).toBe("cancelled");
    expect(preference.write).not.toHaveBeenCalled();
    expect(old.createWritable).not.toHaveBeenCalled();
    expect(saver.getState().defaultName).toBe("old.json");
  });
  it("permission denial does not repick, write or download; retry uses the same target", async () => {
    const old = file("old.json");
    const { saver, picker, fallback } = fixture(old); await saver.ready;
    old.requestPermission.mockResolvedValueOnce("denied");
    expect((await saver.save(request)).outcome).toBe("denied");
    expect(old.createWritable).not.toHaveBeenCalled(); expect(picker).not.toHaveBeenCalled(); expect(fallback).not.toHaveBeenCalled();
    expect((await saver.save(request)).outcome).toBe("saved");
  });
  it("retention failure reports the successful B write while A stays default now, on reload, and on next Save", async () => {
    const old = file("A.json");
    const { saver, create, preference, chosen, picker } = fixture(old); await saver.ready;
    vi.mocked(preference.write).mockRejectedValue(new Error("quota"));
    expect(await saver.save({ ...request, changeFile: true })).toMatchObject({ outcome: "saved", name: "chosen.json", remembered: false, previousName: "A.json" });
    expect(chosen.stream.close).toHaveBeenCalledOnce();
    expect(saver.getState().defaultName).toBe("A.json");
    const reloaded = create(); await reloaded.ready;
    await reloaded.save(request);
    expect(old.stream.write).toHaveBeenCalledWith(request.text);
    expect(reloaded.getState().defaultName).toBe("A.json");
    expect(picker).toHaveBeenCalledOnce();
  });
  it("retention failure with no prior default keeps none, including the next load", async () => {
    const { saver, create, preference } = fixture(); await saver.ready;
    vi.mocked(preference.write).mockRejectedValue(new Error("quota"));
    expect(await saver.save(request)).toMatchObject({ outcome: "saved", remembered: false, previousName: null });
    const reloaded = create(); await reloaded.ready;
    expect(saver.getState().defaultName).toBeNull(); expect(reloaded.getState().defaultName).toBeNull();
  });
  it("load failure never invents a default; a new successful choice repairs it", async () => {
    const { preference, picker, chosen, fallback } = fixture();
    vi.mocked(preference.read).mockRejectedValue(new Error("blocked"));
    const saver = createFileSaver({ preference, picker, fallback }); await saver.ready;
    expect(saver.getState()).toMatchObject({ loadFailed: true, defaultName: null });
    vi.mocked(preference.write).mockRejectedValueOnce(new Error("blocked"));
    expect(await saver.save(request)).toMatchObject({ outcome: "saved", remembered: false, defaultUnknown: true });
    await saver.save(request);
    expect(saver.getState()).toMatchObject({ loadFailed: false, defaultName: chosen.name });
  });
  it("holds one busy guard across routine, change-file, dated and snapshot saves", async () => {
    const { saver, picker } = fixture(); await saver.ready;
    const pending = deferred<ReturnType<typeof file>>(); picker.mockReturnValueOnce(pending.promise);
    const saving = saver.save(request);
    expect((await saver.save({ ...request, changeFile: true })).outcome).toBe("busy");
    expect((await saver.save({ ...request, routine: false, pickerId: "snapshot" })).outcome).toBe("busy");
    pending.resolve(file("chosen.json")); await saving;
    expect(saver.getState().busy).toBe(false);
  });
  it("dated and snapshot pickers never replace a remembered routine handle and preserve raw text", async () => {
    const old = file("default.json");
    const { saver, picker, preference, chosen } = fixture(old); await saver.ready;
    const raw = '\uFEFF{\r\n  "damaged": "café 🥕"\r\n';
    await saver.save({ ...request, routine: false, text: raw, name: "raw.json", pickerId: "snapshot" });
    await saver.save({ ...request, routine: false, pickerId: "dated" });
    expect(picker).toHaveBeenCalledTimes(2);
    expect(chosen.stream.write.mock.calls[0]?.[0]).toBe(raw);
    expect(preference.write).not.toHaveBeenCalled();
    expect(saver.getState().defaultName).toBe("default.json");
  });
  it("does not open a picker while a saved choice is still loading", async () => {
    const read = deferred<ChosenFile | null>(); const { picker, fallback } = fixture();
    const saver = createFileSaver({ picker, fallback, preference: { read: () => read.promise, write: vi.fn() } });
    expect((await saver.save(request)).outcome).toBe("loading");
    expect(picker).not.toHaveBeenCalled(); read.resolve(null); await saver.ready;
  });
  it("unsupported pickers never read/store a handle and keep the fallback path", async () => {
    const { preference, fallback } = fixture(); vi.mocked(preference.read).mockClear();
    const saver = createFileSaver({ preference, fallback }); await saver.ready;
    expect((await saver.save(request)).outcome).toBe("downloaded");
    expect(preference.read).not.toHaveBeenCalled(); expect(preference.write).not.toHaveBeenCalled();
  });
  it.each(["dated", "snapshot"])("refuses the same underlying default for a %s before any writable opens", async (pickerId) => {
    const old = file("A.json");
    const { saver, chosen, picker, preference } = fixture(old); await saver.ready;
    // Two distinct handle objects may refer to the same external file.
    chosen.isSameEntry.mockResolvedValue(true);
    expect((await saver.save({ ...request, routine: false, pickerId })).outcome).toBe("same-default");
    expect(chosen.isSameEntry).toHaveBeenCalledWith(old);
    expect(chosen.createWritable).not.toHaveBeenCalled(); expect(old.createWritable).not.toHaveBeenCalled();
    expect(preference.write).not.toHaveBeenCalled(); expect(saver.getState().defaultName).toBe("A.json");
    expect(picker).toHaveBeenCalledOnce();
  });
  it("allows a distinct file with the same basename", async () => {
    const old = file("chosen.json");
    const { saver, chosen, preference } = fixture(old); await saver.ready;
    expect((await saver.save({ ...request, routine: false })).outcome).toBe("saved");
    expect(chosen.isSameEntry).toHaveBeenCalledWith(old); expect(chosen.stream.close).toHaveBeenCalledOnce();
    expect(preference.write).not.toHaveBeenCalled();
  });
  it("comparison failure refuses the write, keeps the default and never falls back", async () => {
    const { saver, chosen, fallback } = fixture(file("A.json")); await saver.ready;
    chosen.isSameEntry.mockRejectedValue(new Error("unavailable"));
    expect((await saver.save({ ...request, routine: false })).outcome).toBe("comparison-failed");
    expect(chosen.createWritable).not.toHaveBeenCalled(); expect(fallback).not.toHaveBeenCalled();
    expect(saver.getState().defaultName).toBe("A.json");
  });
});
