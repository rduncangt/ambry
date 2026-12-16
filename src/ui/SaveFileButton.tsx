import { useStore, useToast } from "./hooks";
import { doExportWithToast, useFileSaveState } from "./share";

/** Saving the external file is explicit; ordinary item edits still save locally. */
export function SaveFileButton() {
  const store = useStore();
  const toast = useToast();
  const file = useFileSaveState();
  return <button class="btn save-file-action" type="button" aria-label="Save inventory file" title="Save inventory file"
    aria-busy={file.busy} disabled={file.busy || !file.ready} onClick={() => void doExportWithToast(store, toast)}>
    <span class="save-file-size" aria-hidden="true">Saving…</span>
    <span>{file.busy ? "Saving…" : "Save"}</span>
  </button>;
}
