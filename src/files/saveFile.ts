import type { ChosenFile, FilePreference } from "./defaultFile";

export type FileOutcome = "saved" | "shared" | "downloaded" | "cancelled" | "failed" | "busy" | "loading" | "denied" | "same-default" | "comparison-failed";
export interface FileResult {
  outcome: FileOutcome;
  name?: string;
  /** False means the file was written, but the prior default is still selected. */
  remembered?: boolean;
  previousName?: string | null;
  defaultUnknown?: boolean;
  earlierPantry?: boolean;
}
export interface FileSaveState {
  busy: boolean;
  ready: boolean;
  defaultName: string | null;
  loadFailed: boolean;
}
export interface FileRequest {
  text: string;
  name: string;
  description: string;
  pickerId: string;
  routine: boolean;
  changeFile?: boolean;
}
export interface PickerOptions {
  id: string;
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}

/** One explicit file operation across every entry point, including snapshots. */
export function createFileSaver(deps: {
  picker?: (options: PickerOptions) => Promise<ChosenFile>;
  preference: FilePreference;
  fallback: (text: string, name: string) => Promise<FileResult>;
}) {
  let handle: ChosenFile | null = null;
  let state: FileSaveState = { busy: false, ready: deps.picker === undefined, defaultName: null, loadFailed: false };
  const listeners = new Set<() => void>();
  const update = (fields: Partial<FileSaveState>) => {
    state = { ...state, ...fields };
    for (const listener of listeners) listener();
  };
  const ready = deps.picker === undefined ? Promise.resolve() : deps.preference.read().then((stored) => {
    handle = stored;
    update({ ready: true, defaultName: handle?.name ?? null });
  }, () => update({ ready: true, loadFailed: true }));

  return {
    ready,
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async save(request: FileRequest): Promise<FileResult> {
      if (state.busy) return { outcome: "busy" };
      if (!state.ready) return { outcome: "loading" };
      update({ busy: true });
      try {
        if (!deps.picker) return await deps.fallback(request.text, request.name);
        const reuse = request.routine && !request.changeFile ? handle : null;
        let target: ChosenFile;
        try {
          if (reuse) {
            // Permission is requested directly on the initiating tap, never at launch.
            if (await reuse.requestPermission({ mode: "readwrite" }) !== "granted") return { outcome: "denied" };
            target = reuse;
          } else {
            // Invoke the picker before any await so the browser receives the tap.
            target = await deps.picker({ id: request.pickerId, suggestedName: request.name,
              types: [{ description: request.description, accept: { "application/json": [".json"] } }] });
          }
        } catch (error) {
          return { outcome: error instanceof DOMException && error.name === "AbortError" ? "cancelled" : "failed", previousName: handle?.name ?? null };
        }
        if (!request.routine && handle) {
          // Separate copies must not replace the regular inventory file.
          // Compare actual entries: matching basenames in two folders are fine.
          try { if (await target.isSameEntry(handle)) return { outcome: "same-default" }; }
          catch { return { outcome: "comparison-failed" }; }
        }
        let writable: Awaited<ReturnType<ChosenFile["createWritable"]>> | undefined;
        try {
          writable = await target.createWritable();
          await writable.write(request.text);
          await writable.close();
        } catch {
          try { await writable?.abort(); } catch { /* stream may already be closed */ }
          return { outcome: "failed", previousName: handle?.name ?? null };
        }
        if (request.routine && !reuse) {
          try { await deps.preference.write(target); }
          catch {
            // Keep the same previous default in memory AND on disk. The file
            // succeeded; remembering a destination is a separate operation.
            return { outcome: "saved", name: target.name, remembered: false,
              previousName: handle?.name ?? null, defaultUnknown: state.loadFailed };
          }
          handle = target;
          update({ defaultName: target.name, loadFailed: false });
        }
        return { outcome: "saved", name: target.name };
      } catch { return { outcome: "failed" }; }
      finally { update({ busy: false }); }
    },
  };
}
