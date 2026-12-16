import { afterEach, describe, expect, it, vi } from "vitest";
import { fallbackSave } from "./fallback";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function browser(canShare: boolean, share = vi.fn().mockResolvedValue(undefined)) {
  vi.useFakeTimers();
  const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
  const create = vi.fn(() => link);
  vi.stubGlobal("navigator", { share, canShare: vi.fn(() => canShare) });
  vi.stubGlobal("document", { createElement: create, body: { appendChild: vi.fn() } });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  return { create, link, share };
}
describe("simulated share/download fallbacks", () => {
  it.each([true, false])("iOS supported=%s failure cannot create a download", async (supported) => {
    const { share, create } = browser(supported);
    share.mockRejectedValue(new Error("sharing failed"));
    expect((await fallbackSave("raw", "snapshot.json", true)).outcome).toBe("failed");
    expect(create).not.toHaveBeenCalled();
  });
  it.each([true, false])("share cancellation is neutral on iOS=%s and never retries/downloads", async (ios) => {
    const { share, create } = browser(true);
    share.mockRejectedValue(new DOMException("cancel", "AbortError"));
    expect((await fallbackSave("raw", "inventory.json", ios)).outcome).toBe("cancelled");
    expect(share).toHaveBeenCalledOnce(); expect(create).not.toHaveBeenCalled();
  });
  it("Android retries text/plain with identical bytes/name after JSON sharing fails", async () => {
    const { share, create } = browser(true);
    share.mockRejectedValueOnce(new Error("JSON not accepted"));
    const raw = '\uFEFF{\r\n  "text": "café 🥕"\r\n';
    expect((await fallbackSave(raw, "damaged.json", false)).outcome).toBe("shared");
    const first = share.mock.calls[0]?.[0].files[0] as File;
    const second = share.mock.calls[1]?.[0].files[0] as File;
    expect(first.type).toBe("application/json"); expect(second.type).toBe("text/plain");
    // ArrayBuffer preserves the BOM; Blob.text intentionally strips it.
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(new TextEncoder().encode(raw));
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(new TextEncoder().encode(raw));
    expect(second.name).toBe("damaged.json"); expect(create).not.toHaveBeenCalled();
  });
  it("non-iOS download keeps the stable filename and raw bytes without claiming overwrite", async () => {
    const { link } = browser(false);
    const raw = "\uFEFFdamaged\r\n🥕";
    expect((await fallbackSave(raw, "ambry-inventory.json", false)).outcome).toBe("downloaded");
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0]?.[0] as Blob;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new TextEncoder().encode(raw));
    expect(link.download).toBe("ambry-inventory.json"); expect(link.click).toHaveBeenCalledOnce(); expect(link.remove).toHaveBeenCalledOnce();
  });
});
