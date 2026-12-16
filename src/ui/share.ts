/** Explicit inventory saves, separate copies and raw snapshot transport. */
import { useEffect, useState } from "preact/hooks";
import type { ExportKind } from "../domain/exportImport";
import { saveInventory } from "../files/exportInventory";
import { indexedFilePreference, type ChosenFile } from "../files/defaultFile";
import { fallbackSave } from "../files/fallback";
import { createFileSaver, type FileResult, type PickerOptions } from "../files/saveFile";
import type { Store } from "../store/store";
import type { ShowToast } from "./hooks";
import { isIOS } from "./sw-client";

export type ExportResult = FileResult;
const fileWindow = window as Window & { showSaveFilePicker?: (options: PickerOptions) => Promise<ChosenFile> };
export function supportsSaveFilePicker(): boolean { return typeof fileWindow.showSaveFilePicker === "function"; }

const saver = createFileSaver({
  picker: supportsSaveFilePicker() ? (options) => fileWindow.showSaveFilePicker!(options) : undefined,
  preference: indexedFilePreference(),
  fallback: (text, name) => fallbackSave(text, name, isIOS()),
});

/** Shared busy and destination state, including taps from another view/banner. */
export function useFileSaveState() {
  const [state, setState] = useState(saver.getState);
  useEffect(() => {
    const unsubscribe = saver.subscribe(() => setState(saver.getState()));
    setState(saver.getState());
    return unsubscribe;
  }, []);
  return state;
}

export async function exportFlow(store: Store, kind: ExportKind = "inventory", changeFile = false): Promise<ExportResult> {
  return saveInventory(store, saver.save, kind, changeFile);
}

/** Snapshot bytes never pass through JSON parsing or export bookkeeping. */
export function saveSnapshotFile(text: string, name: string): Promise<ExportResult> {
  return saver.save({ text, name, description: "Ambry snapshot", pickerId: "ambry-snapshot", routine: false });
}

function failureMessage(result: ExportResult, kind: ExportKind = "inventory"): string | null {
  if (result.outcome === "cancelled") return "Cancelled — no file was saved";
  if (result.outcome === "busy") return "A file save is already open";
  if (result.outcome === "loading") return "Getting your chosen file ready — try Save again shortly";
  if (result.outcome === "same-default") return "Choose another file for this separate copy. Your default inventory file was not changed.";
  if (result.outcome === "comparison-failed") return "Could not compare this file with your default. Choose another file and try again; nothing was written.";
  if (result.outcome === "denied") return "File access was not allowed. In Settings → Inventory file, try Save file again or choose Change file…";
  if (result.outcome === "failed") {
    if (!supportsSaveFilePicker()) return "Could not save the file — check file sharing or storage access and try again";
    if (kind === "dated-copy") return "Could not save the dated copy. Try Save a dated copy again and choose a file.";
    return result.previousName
      ? "Could not save the file. Try saving again, or use Settings → Inventory file → Change file…"
      : "Could not save the file. Try Settings → Inventory file → Choose file and save… again.";
  }
  return null;
}

export function snapshotSaveMessage(result: ExportResult): string {
  if (result.outcome === "failed") return "Could not save the snapshot — check file sharing or storage access and try again";
  const failure = failureMessage(result);
  if (failure) return failure.replace("no file was saved", "no snapshot file was saved");
  if (result.outcome === "shared") return "Snapshot sent to your chosen app";
  if (result.outcome === "downloaded") return "Snapshot download started";
  return "Snapshot file saved";
}

export function exportMessage(result: ExportResult, kind: ExportKind = "inventory"): string {
  const failure = failureMessage(result, kind);
  if (failure) return failure;
  const file = kind === "inventory" ? "Inventory file" : "Dated copy";
  let message = result.outcome === "shared" ? `${file} sent to your chosen app` : result.outcome === "downloaded"
    ? kind === "inventory" ? "File downloaded — replace the old copy in your usual folder." : "Dated copy downloaded"
    : `${file} saved`;
  if (result.remembered === false) {
    message = result.previousName
      ? `Saved to “${result.name}”. Could not change your default; “${result.previousName}” is still used when you save.`
      : result.defaultUnknown
        ? `Saved to “${result.name}”. Could not change the remembered file. Check the filename in Settings → Inventory file before saving again.`
        : `Saved to “${result.name}”. Could not remember it; choose it again next time.`;
  }
  if (result.earlierPantry) message += " This copy is from before you replaced the pantry; save the current pantry again.";
  return message;
}

export async function doExportWithToast(
  store: Store, toast: ShowToast, kind: ExportKind = "inventory", changeFile = false,
): Promise<ExportResult> {
  const result = await exportFlow(store, kind, changeFile);
  toast(exportMessage(result, kind));
  return result;
}

/** Neutral cancellation and retryable file reads are shared by restore entry points. */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    const done = (file: File | null): void => { input.remove(); resolve(file); };
    input.addEventListener("change", () => done(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

export function readText(file: File): Promise<string> { return file.text(); }
