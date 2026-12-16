/** Device-local file choice, separate from pantry data and its exports. */
export interface ChosenFile {
  kind: "file";
  name: string;
  requestPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
  isSameEntry(other: ChosenFile): Promise<boolean>;
  createWritable(): Promise<Pick<FileSystemWritableFileStream, "write" | "close" | "abort">>;
}

export interface FilePreference {
  read(): Promise<ChosenFile | null>;
  write(handle: ChosenFile): Promise<void>;
}

/** Resolve only at transaction completion: a failed replacement leaves the old choice intact. */
export function indexedFilePreference(): FilePreference {
  function transaction<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("File choices are unavailable")); return; }
      const opening = indexedDB.open("ambry-device", 1);
      let unavailable = false;
      opening.onupgradeneeded = () => opening.result.createObjectStore("preferences");
      opening.onerror = () => reject(opening.error);
      opening.onblocked = () => { unavailable = true; reject(new Error("File choices are unavailable")); };
      opening.onsuccess = () => {
        const db = opening.result;
        if (unavailable) { db.close(); return; }
        let tx: IDBTransaction;
        let result: IDBRequest<T>;
        try { tx = db.transaction("preferences", mode); result = request(tx.objectStore("preferences")); }
        catch (error) { db.close(); reject(error); return; }
        tx.oncomplete = () => { db.close(); resolve(result.result); };
        tx.onabort = () => { db.close(); reject(tx.error ?? new Error("File choice could not be saved")); };
        tx.onerror = () => { /* the abort event owns failure; never resolve on request success */ };
      };
    });
  }
  return {
    async read() {
      const value: unknown = await transaction("readonly", (store) => store.get("inventory-file"));
      if (value === undefined) return null;
      if (value === null || typeof value !== "object" || !("kind" in value) || value.kind !== "file" ||
        !("name" in value) || typeof value.name !== "string" || !("createWritable" in value) ||
        typeof value.createWritable !== "function" || !("requestPermission" in value) || typeof value.requestPermission !== "function" ||
        !("isSameEntry" in value) || typeof value.isSameEntry !== "function") {
        throw new Error("The saved file choice could not be read");
      }
      return value as ChosenFile;
    },
    async write(handle) { await transaction("readwrite", (store) => store.put(handle, "inventory-file")); },
  };
}
