import type { FileResult } from "./saveFile";

/** Share/download remains a handoff, never proof an existing file was replaced. */
export async function fallbackSave(text: string, name: string, ios: boolean): Promise<FileResult> {
  const share = async (file: File): Promise<FileResult> => {
    try { await navigator.share({ files: [file] }); return { outcome: "shared" }; }
    catch (error) { return { outcome: error instanceof DOMException && error.name === "AbortError" ? "cancelled" : "failed" }; }
  };
  const file = new File([text], name, { type: "application/json" });
  const canShare = typeof navigator.share === "function" && typeof navigator.canShare === "function";
  if (canShare && navigator.canShare({ files: [file] })) {
    const first = await share(file);
    if (first.outcome !== "failed") return first;
    if (ios) return first;
    const plain = new File([text], name, { type: "text/plain" });
    if (navigator.canShare({ files: [plain] })) {
      const second = await share(plain);
      if (second.outcome !== "failed") return second;
    }
  } else if (ios) return { outcome: "failed" };
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { outcome: "downloaded" };
}
