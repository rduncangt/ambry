import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { fmtQty, fmtQtyUnit, parseDec } from "../../domain/format";
import { fold } from "../../domain/normalize";
import { occasionAmount, rowFromItem, type OccasionInput, type OccasionRowInput } from "../../domain/occasions";
import { searchItems } from "../../domain/search";
import { alpha, creationUnitOptions, liveItems, resolveVocabValue } from "../../store/selectors";
import type { OccasionList } from "../../types";
import { Sheet } from "../components";
import { useDoc, useStore } from "../hooks";

type DraftRow = Omit<OccasionRowInput, "amount"> & { key: string; amount: string };
const unitLabel = (unit: string): string => unit.trim().toLowerCase() === "count" ? "Count (individual items)" : unit;
export const destinationLabel = (destination: OccasionInput["destination"]): string => destination === "pantry" ? "Household pantry" : "This occasion only";

let nextFieldId = 0;
/** These controls share one document across separate portal roots. Allocate
 * once per field instance, retaining its labels/descriptions on every edit. */
export function useOccasionFieldId(): string {
  const id = useRef<string | null>(null);
  if (id.current === null) id.current = `occasion-field-${++nextFieldId}`;
  return id.current;
}

export function packageCaption(row: Pick<OccasionRowInput, "unit" | "package_size">): string {
  return row.package_size ? `1 ${row.unit} = ${fmtQtyUnit(row.package_size.amount, row.package_size.unit)}` : unitLabel(row.unit);
}

function amountError(raw: string): string | null {
  const value = parseDec(raw);
  if (value === null) return "Enter a buy amount greater than zero, or remove this item.";
  try { occasionAmount(value); return null; }
  catch (error) { return (error as Error).message; }
}

/** All fields, catalogue selection and one-offs remain an unsaved draft. */
export function OccasionEditor(props: {
  initial: OccasionInput;
  existing?: OccasionList;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const store = useStore();
  const [name, setName] = useState(props.initial.name);
  const [destination, setDestination] = useState(props.initial.destination);
  const [rows, setRows] = useState<DraftRow[]>(() => props.initial.rows.map((row, index) => ({ ...row, key: row.id ?? `draft-${index}`, amount: fmtQty(row.amount) })));
  const nextKey = useRef(rows.length);
  const [choosing, setChoosing] = useState(false);
  const [oneOff, setOneOff] = useState(false);
  const [editingOneOff, setEditingOneOff] = useState<DraftRow | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useOccasionFieldId();
  const destinationId = useOccasionFieldId();
  const hasStaged = props.existing?.rows.some((row) => row.deleted_at === null && row.purchase === null && row.carted_at !== null) ?? false;
  const boughtIds = new Set(props.existing?.rows.filter((row) => row.purchase !== null && row.deleted_at === null && row.pantry_item_id !== null).map((row) => row.pantry_item_id!) ?? []);
  const submit = (event: Event): void => {
    event.preventDefault();
    setAttempted(true); setError(null);
    if (!name.trim() || rows.some((row) => !row.name.trim() || !row.unit.trim() || amountError(row.amount))) return;
    const input: OccasionInput = {
      name, destination, show_with_household: props.initial.show_with_household,
      rows: rows.map(({ key: _key, ...row }) => ({ ...row, amount: parseDec(row.amount)! })),
    };
    try {
      if (props.existing) { store.saveOccasion(props.existing.id, input); props.onSaved(props.existing.id); }
      else props.onSaved(store.createOccasion(input).id);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save this list. Try again."); }
  };
  return <Sheet open title={props.existing ? "Edit list" : "New occasion list"} onClose={props.onClose}>
    <form class="occasion-form" onSubmit={submit}>
      <label class="occasion-field" for={nameId}>List name
        <input id={nameId} class="field-input" type="text" autocomplete="off" value={name}
          aria-invalid={attempted && !name.trim()} aria-describedby={attempted && !name.trim() ? `${nameId}-error` : undefined}
          onInput={(event) => setName(event.currentTarget.value)} />
      </label>
      {attempted && !name.trim() && <p class="field-error" id={`${nameId}-error`} role="alert">Enter a list name.</p>}
      <label class="occasion-field" for={destinationId}>Purchases go to
        <select id={destinationId} class="field-input" value={destination} disabled={hasStaged}
          aria-describedby={`${destinationId}-help`} onChange={(event) => setDestination(event.currentTarget.value as OccasionInput["destination"])}>
          <option value="occasion">This occasion only</option><option value="pantry">Household pantry</option>
        </select>
      </label>
      <p id={`${destinationId}-help`} class="muted">
        {hasStaged && <>Put this list's items back before changing where purchases go. </>}
        {destination === "pantry" ? "Linked items update pantry counts. One-off items stay on this list." : "Purchases stay on this list. Household counts won't change."}
      </p>
      <div class="occasion-actions">
        <button class="btn" type="button" onClick={() => setChoosing(true)}>Choose from pantry</button>
        <button class="btn" type="button" onClick={() => setOneOff(true)}>Add one-off item</button>
      </div>
      <h2 class="shop-section-title">Review purchase amounts</h2>
      {rows.length === 0 && <p class="muted">No items yet. You can create an empty list and add items later.</p>}
      {rows.map((row) => {
        const failure = attempted ? amountError(row.amount) : null;
        const inputId = `${nameId}-${row.key}`;
        return <div class="occasion-review-row" key={row.key}>
          <div class="shop-card-top"><div class="shop-card-main"><div class="row-title">{row.name}</div>
            <div class="row-sub">{packageCaption(row)}{row.pantry_item_id == null ? " · Not tracked in pantry" : ""}</div></div>
            {row.pantry_item_id == null && <button class="shop-quiet" type="button" aria-label={`Edit ${row.name}`}
              onClick={() => setEditingOneOff(row)}>Edit</button>}
            <button class="shop-quiet" type="button" aria-label={`Remove ${row.name} from draft`}
              onClick={() => setRows((current) => current.filter((candidate) => candidate.key !== row.key))}>Remove</button>
          </div>
          <label class="occasion-buy-field" for={inputId}>Buy
            <input id={inputId} class="field-input" type="text" inputMode="decimal" autocomplete="off"
              value={row.amount} aria-label={`Buy ${row.name}`} aria-invalid={failure !== null}
              aria-describedby={failure ? `${inputId}-error` : undefined}
              onInput={(event) => {
                const amount = event.currentTarget.value;
                setRows((current) => current.map((candidate) => candidate.key === row.key ? { ...candidate, amount } : candidate));
              }} />
          </label>
          {failure && <p class="field-error" role="alert" id={`${inputId}-error`}>{failure}</p>}
        </div>;
      })}
      {props.existing?.rows.some((row) => row.purchase !== null && row.deleted_at === null) && <p class="muted">Bought items stay on the list unchanged.</p>}
      {error && <p class="field-error" role="alert">{error}</p>}
      <button class="btn btn-primary btn-big" type="submit">{props.existing ? "Save changes" : "Create list"}</button>
      <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
    </form>
    {choosing && <PantryChooser rows={rows} boughtIds={boughtIds} onClose={() => setChoosing(false)} onOneOff={() => setOneOff(true)} onReview={(selected) => {
      const doc = store.getDoc();
      const next = rows.filter((row) => row.pantry_item_id == null || selected.has(row.pantry_item_id));
      for (const id of selected) {
        if (next.some((row) => row.pantry_item_id === id)) continue;
        const item = doc.items.find((candidate) => candidate.id === id && candidate.deleted_at === null);
        if (!item) continue; // unavailable prior selections stay above; new choices are live only
        next.push({ ...rowFromItem(item), key: `draft-${nextKey.current++}`, amount: "1" });
      }
      setRows(next); setChoosing(false);
    }} />}
    {(oneOff || editingOneOff) && <OneOffSheet initial={editingOneOff ?? undefined} knownUnits={rows.map((row) => row.unit)}
      onClose={() => { setOneOff(false); setEditingOneOff(null); }} onAdd={(row) => {
      if (editingOneOff) setRows((current) => current.map((candidate) => candidate.key === editingOneOff.key ? { ...candidate, ...row, amount: fmtQty(row.amount) } : candidate));
      else setRows((current) => [...current, { ...row, key: `draft-${nextKey.current++}`, amount: fmtQty(row.amount) }]);
      setOneOff(false); setEditingOneOff(null);
    }} />}
  </Sheet>;
}

function PantryChooser(props: { rows: DraftRow[]; boughtIds: Set<string>; onClose: () => void; onOneOff: () => void; onReview: (ids: Set<string>) => void }) {
  const doc = useDoc();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchId = useOccasionFieldId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(() => new Set(props.rows.flatMap((row) => row.pantry_item_id == null ? [] : [row.pantry_item_id])));
  const current = new Set(props.rows.flatMap((row) => row.pantry_item_id == null ? [] : [row.pantry_item_id]));
  const blocked = (id: string) => props.boughtIds.has(id) && !current.has(id);
  const items = fold(query) ? searchItems(doc.items, query) : liveItems(doc).sort((a, b) => alpha(a.name, b.name));
  const groups = new Map<string, typeof items>();
  for (const item of items) { const key = item.location ?? "Elsewhere"; groups.set(key, [...(groups.get(key) ?? []), item]); }
  const unavailable = [...selected].filter((id) => !doc.items.some((item) => item.id === id && item.deleted_at === null)).length;
  return <Sheet open title="Choose from pantry" onClose={props.onClose}>
    <div class="occasion-chooser">
      <div class="occasion-chooser-controls">
        <div class="occasion-field">
          <label for={searchId}>Search items</label>
          <div class="inv-search-field">
            <input ref={searchInput} id={searchId} class="field-input inv-search" type="search" autocomplete="off" value={query}
              onInput={(event) => setQuery(event.currentTarget.value)} />
            {query.length > 0 && <button class="inv-search-clear" type="button" aria-label="Clear search"
              onPointerDown={(event) => event.preventDefault()} onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }}>
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="9" fill="currentColor" />
                <path d="m7 7 6 6m0-6-6 6" />
              </svg>
            </button>}
          </div>
        </div>
        <button class="btn btn-primary" type="button" onClick={() => props.onReview(selected)}>Review ({selected.size} selected)</button>
      </div>
      <div class="occasion-actions">
        <button class="btn" type="button" onClick={() => setSelected((old) => new Set([...old, ...items.filter((item) => !blocked(item.id)).map((item) => item.id)]))}>Select all results</button>
        <button class="btn" type="button" onClick={() => setSelected(new Set())}>Clear selection</button>
      </div>
      <p class="muted">Names and units only. Review every Buy amount; pantry stock stays unchanged.</p>
      {unavailable > 0 && <p class="muted">{unavailable} selected {unavailable === 1 ? "item is" : "items are"} no longer in the pantry. Review their links on your list, or remove them from the draft.</p>}
      {items.length === 0 && <><p>No matching items.</p><button class="btn" type="button"
        onClick={() => { props.onReview(selected); props.onOneOff(); }}>Add one-off item</button></>}
      {[...groups].sort(([a], [b]) => alpha(a, b)).map(([location, values]) => <div key={location}>
        <h2 class="occasion-location">{location}</h2>
        {values.map((item) => <label class="occasion-choice" key={item.id}>
          <input type="checkbox" checked={selected.has(item.id)} disabled={blocked(item.id)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            setSelected((old) => { const next = new Set(old); if (checked) next.add(item.id); else next.delete(item.id); return next; });
          }} />
          <span><span class="row-title">{item.name}</span><span class="row-sub">{packageCaption(item)}{blocked(item.id) ? " · Bought on this list" : ""}</span></span>
        </label>)}
      </div>)}
      <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
    </div>
  </Sheet>;
}

function OneOffSheet(props: { initial?: DraftRow; knownUnits: string[]; onClose: () => void; onAdd: (row: OccasionRowInput) => void }) {
  const doc = useDoc();
  const units = creationUnitOptions(doc);
  for (const unit of props.knownUnits) if (!units.some((known) => known.trim().toLowerCase() === unit.trim().toLowerCase())) units.push(unit);
  const [name, setName] = useState(props.initial?.name ?? "");
  const [unit, setUnit] = useState(() => resolveVocabValue(units, props.initial?.unit ?? "count"));
  const [custom, setCustom] = useState<string | null>(null);
  const [amount, setAmount] = useState(props.initial?.amount ?? "1");
  const [attempted, setAttempted] = useState(false);
  const unitRef = useRef<HTMLSelectElement>(null);
  const customRef = useRef<HTMLInputElement>(null);
  const changed = useRef(false);
  const customMode = custom !== null;
  useLayoutEffect(() => {
    if (customMode) { changed.current = true; customRef.current?.focus(); }
    else if (changed.current) unitRef.current?.focus();
  }, [customMode]);
  const prefix = useOccasionFieldId();
  const chosen = custom === null ? unit : custom.trim();
  const failure = attempted ? amountError(amount) : null;
  return <Sheet open title={props.initial ? "Edit one-off item" : "Add one-off item"} onClose={props.onClose}>
    <form class="occasion-form" onSubmit={(event) => {
      event.preventDefault(); setAttempted(true);
      if (!name.trim() || !chosen || amountError(amount)) return;
      const resolved = resolveVocabValue(units, chosen);
      props.onAdd({ name: name.trim(), unit: resolved, amount: parseDec(amount)!, pantry_item_id: null,
        package_size: props.initial?.unit === resolved ? props.initial.package_size : null });
    }}>
      <label class="occasion-field">Name<input class="field-input" type="text" autocomplete="off" value={name}
        aria-invalid={attempted && !name.trim()} aria-describedby={attempted && !name.trim() ? `${prefix}-name` : undefined}
        onInput={(event) => setName(event.currentTarget.value)} /></label>
      {attempted && !name.trim() && <p class="field-error" role="alert" id={`${prefix}-name`}>Enter a name.</p>}
      {custom === null ? <>
        <label class="occasion-field">Unit<select ref={unitRef} class="field-input" value={unit} onChange={(event) => setUnit(event.currentTarget.value)}>
          {units.map((value) => <option key={value} value={value}>{unitLabel(value)}</option>)}
        </select></label>
        <button class="btn" type="button" onClick={() => setCustom("")}>Add new unit…</button>
      </> : <>
        <label class="occasion-field">New unit<input ref={customRef} class="field-input" type="text" autocomplete="off" value={custom}
          aria-invalid={attempted && !chosen} aria-describedby={attempted && !chosen ? `${prefix}-unit` : undefined}
          onInput={(event) => setCustom(event.currentTarget.value)} /></label>
        {attempted && !chosen && <p class="field-error" role="alert" id={`${prefix}-unit`}>Enter a unit, or choose an existing one.</p>}
        <button class="btn" type="button" onClick={() => setCustom(null)}>Choose existing unit</button>
      </>}
      <label class="occasion-field">Buy<input class="field-input" type="text" inputMode="decimal" autocomplete="off" value={amount}
        aria-invalid={failure !== null} aria-describedby={failure ? `${prefix}-amount` : undefined}
        onInput={(event) => setAmount(event.currentTarget.value)} /></label>
      {failure && <p class="field-error" role="alert" id={`${prefix}-amount`}>{failure}</p>}
      <p class="muted">Not tracked in pantry</p>
      {props.initial?.package_size && <p class="muted">{packageCaption(props.initial)}. Changing the unit clears this package context; enter Buy in the chosen unit.</p>}
      <button class="btn btn-primary btn-big" type="submit">{props.initial ? "Save changes" : "Add to list"}</button>
      <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
    </form>
  </Sheet>;
}
