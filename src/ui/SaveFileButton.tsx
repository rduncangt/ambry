import { useStore, useToast } from "./hooks";
import { doExportWithToast, useFileSaveState } from "./share";

/** Saving the external file is explicit; ordinary item edits still save locally. */
export function SaveFileButton() {
  const store = useStore();
  const toast = useToast();
  const file = useFileSaveState();
  return <button class="btn save-file-action" type="button" disabled={file.busy || !file.ready}
    onClick={() => void doExportWithToast(store, toast)}>{file.busy ? "Saving…" : "Save file"}</button>;
}
