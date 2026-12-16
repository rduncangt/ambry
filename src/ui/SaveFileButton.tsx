import { useId } from "preact/hooks";
import { inventoryCopyState, type InventoryCopyState } from "../store/selectors";
import { useDoc, useStore, useToast } from "./hooks";
import { doExportWithToast, useFileSaveState } from "./share";

const descriptions: Record<InventoryCopyState, string> = {
  unrecorded: "No file copy recorded yet.",
  changed: "Local changes since the last file copy.",
  unchanged: "No local changes since the last file copy.",
};

/** Saving the external file is explicit; ordinary item edits still save locally. */
export function SaveFileButton() {
  const store = useStore();
  const toast = useToast();
  const file = useFileSaveState();
  const doc = useDoc();
  const descriptionId = useId();
  const state = inventoryCopyState(doc.settings);
  const marked = state !== "unchanged";
  const description = descriptions[state];
  return <>
    <button class={`btn save-file-action${marked && !file.busy ? " save-file-action-marked" : ""}`} type="button"
      aria-label="Save inventory file" aria-describedby={descriptionId} title={description}
      aria-busy={file.busy} disabled={file.busy || !file.ready} onClick={() => void doExportWithToast(store, toast)}>
      <span class="save-file-size" aria-hidden="true">Saving…</span>
      <span class="save-file-label">{file.busy ? "Saving…" : <>Save{marked && <span class="save-file-dot" aria-hidden="true" />}</>}</span>
    </button>
    <span id={descriptionId} class="save-file-description">{description}</span>
  </>;
}
