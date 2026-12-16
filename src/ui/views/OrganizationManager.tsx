import { useEffect, useRef, useState } from "preact/hooks";
import { organizationValues, vocabularyKey, type OrganizationField } from "../../domain/vocabulary";
import { alpha } from "../../store/selectors";
import { Sheet } from "../components";
import { TOAST_MS, useDoc, useStore } from "../hooks";
import { OrganizeSheet } from "./OrganizeSheet";
import "./organization.css";

export function OrganizationManager(props: {
  onClose: () => void;
  initialQuery?: string;
  initialLocation?: string | null;
  onRenamed?: (field: OrganizationField, from: string, to: string) => void;
}) {
  const store = useStore();
  const doc = useDoc();
  const [field, setField] = useState<OrganizationField>("location");
  const [editing, setEditing] = useState<{ field: OrganizationField; name: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  useEffect(() => {
    if (!notice?.undo) return;
    const timer = setTimeout(() => setNotice((current) => current === notice ? { text: current.text } : current), TOAST_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  // Renaming must retain the row DOM/launcher, rather than changing its key.
  const identities = useRef(new Map<string, number>());
  const nextIdentity = useRef(0);
  const identity = (kind: OrganizationField, name: string) => {
    const key = `${kind}:${vocabularyKey(name)}`;
    if (!identities.current.has(key)) identities.current.set(key, nextIdentity.current++);
    return identities.current.get(key)!;
  };
  const names = organizationValues(doc, field).sort(alpha);
  return (
    <Sheet open title="Locations & categories" onClose={props.onClose}>
      <div class="organization-manager">
        <div class="organization-tabs" aria-label="Manage">
          {(["location", "category"] as const).map((kind) => <button class="btn" type="button"
            aria-pressed={field === kind} onClick={() => setField(kind)}>
            {kind === "location" ? "Locations" : "Categories"}
          </button>)}
        </div>
        <p class="muted">Rename a {field} for every item that uses it.</p>
        {notice && <div class="organization-notice" role="status">
          <span>{notice.text}</span>
          {notice.undo && <button class="btn" type="button" onClick={() => { notice.undo?.(); setNotice(null); }}>Undo</button>}
        </div>}
        <div class="organization-list">
          {names.length === 0 && <p class="muted">{field === "location" ? "No locations yet." : "No categories in use yet. Add a category when creating or editing an item."}</p>}
          {names.map((name) => {
            const count = doc.items.filter((item) => item.deleted_at === null && item[field] !== null &&
              vocabularyKey(item[field]!) === vocabularyKey(name)).length;
            return <button class="organization-row" type="button" key={identity(field, name)}
              aria-label={`Rename ${field} ${name}, ${count} ${count === 1 ? "item" : "items"}`}
              onClick={() => setEditing({ field, name })}>
              <span class="organization-row-main"><span class="row-title">{name}</span>
                <span class="row-sub">{count} {count === 1 ? "item" : "items"}</span></span>
              <span>Rename <span aria-hidden="true">›</span></span>
            </button>;
          })}
        </div>
        {field === "location" && <button class="btn" type="button" onClick={() => setAdding(true)}>Add location</button>}
        <div class="organization-bulk">
          <p class="muted">Select items to move or change their category.</p>
          <button class="btn" type="button" onClick={() => setBulk(true)}>Edit multiple items</button>
        </div>
      </div>
      {editing && <RenameSheet field={editing.field} name={editing.name} onClose={() => setEditing(null)} onSaved={(name) => {
        const key = identity(editing.field, editing.name);
        identities.current.delete(`${editing.field}:${vocabularyKey(editing.name)}`);
        identities.current.set(`${editing.field}:${vocabularyKey(name)}`, key);
        props.onRenamed?.(editing.field, editing.name, name);
        setNotice({ text: `Renamed ${editing.field} to “${name}”.` });
        setEditing(null);
      }} />}
      {adding && <AddLocationSheet onClose={() => setAdding(false)} onAdded={(name) => {
        setAdding(false); setNotice({ text: `Location “${name}” is ready.` });
      }} />}
      {bulk && <OrganizeSheet initialQuery={props.initialQuery ?? ""} initialLocation={props.initialLocation}
        onClose={() => setBulk(false)} onApplied={(changes) => setNotice({
          text: changes.length === 0 ? "These items already match." : `Updated ${changes.length} ${changes.length === 1 ? "item" : "items"}.`,
          ...(changes.length === 0 ? {} : { undo: () => store.undoOrganization(changes) }),
        })} />}
    </Sheet>
  );
}

function RenameSheet(props: { field: OrganizationField; name: string; onClose: () => void; onSaved: (name: string) => void }) {
  const store = useStore();
  const doc = useDoc();
  const [name, setName] = useState(props.name);
  const [error, setError] = useState<string | null>(null);
  const affected = doc.items.filter((item) => item[props.field] !== null && vocabularyKey(item[props.field]!) === vocabularyKey(props.name));
  const live = affected.filter((item) => item.deleted_at === null).length;
  const deleted = affected.length - live;
  return (
    <Sheet open title={`Rename ${props.field}`} onClose={props.onClose}>
      <form class="organization-form" onSubmit={(event) => {
        event.preventDefault();
        try { props.onSaved(store.renameOrganization(props.field, props.name, name)); }
        catch (error) { setError(error instanceof Error ? error.message : "Could not rename. Try again."); }
      }}>
        <label>Name<input class="field-input" value={name} aria-invalid={error !== null}
          aria-describedby={error ? "organization-name-error" : undefined}
          onInput={(event) => { setName(event.currentTarget.value); setError(null); }} /></label>
        <p class="muted">Changes the {props.field} for {live} {live === 1 ? "item" : "items"}.</p>
        {deleted > 0 && <p class="muted">Also updates {deleted} deleted {deleted === 1 ? "item" : "items"} so restoring them keeps this name.</p>}
        {error && <p class="settings-error" id="organization-name-error" role="alert">{error}</p>}
        <button class="btn btn-primary btn-big" type="submit">Rename {props.field}</button>
        <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
      </form>
    </Sheet>
  );
}

export function AddLocationSheet(props: { onClose: () => void; onAdded: (name: string) => void }) {
  const store = useStore();
  const [name, setName] = useState("");
  const [error, setError] = useState(false);
  return <Sheet open title="Add location" onClose={props.onClose}>
    <form class="organization-form" onSubmit={(event) => {
      event.preventDefault();
      const added = store.addLocation(name);
      if (added === "") { setError(true); return; }
      props.onAdded(added);
    }}>
      <label>Name<input class="field-input" value={name} aria-invalid={error} aria-describedby={error ? "location-add-error" : undefined}
        onInput={(event) => { setName(event.currentTarget.value); setError(false); }} /></label>
      {error && <p class="settings-error" id="location-add-error" role="alert">Enter a name.</p>}
      <button class="btn btn-primary btn-big" type="submit">Add location</button>
      <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
    </form>
  </Sheet>;
}
