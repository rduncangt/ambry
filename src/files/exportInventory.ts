import { exportFilename, type ExportKind } from "../domain/exportImport";
import type { Store } from "../store/store";
import type { FileRequest, FileResult } from "./saveFile";

/** Capture once before asynchronous permission/write work; acknowledge that exact copy. */
export async function saveInventory(
  store: Store, save: (request: FileRequest) => Promise<FileResult>, kind: ExportKind = "inventory", changeFile = false,
): Promise<FileResult> {
  const envelope = store.buildExport();
  const result = await save({ text: JSON.stringify(envelope, null, 2),
    name: exportFilename(new Date(envelope.exported_at), kind), description: "Ambry inventory",
    pickerId: kind === "inventory" ? "ambry-inventory" : "ambry-dated-copy",
    routine: kind === "inventory", changeFile });
  if (["saved", "shared", "downloaded"].includes(result.outcome) && !store.recordExport(envelope)) {
    return { ...result, earlierPantry: true };
  }
  return result;
}
