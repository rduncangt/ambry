import { useEffect, useRef, useState } from "preact/hooks";
import { fmtQty, fmtQtyUnit, parseDec } from "../../domain/format";
import { duplicateOccasion, occasionAmount, occasionLinkIssue, pendingOccasionRows, type OccasionInput } from "../../domain/occasions";
import { alpha, liveItems } from "../../store/selectors";
import type { OccasionList, OccasionRow } from "../../types";
import { CartMinusIcon, CartPlusIcon, Sheet, Stepper, TrashIcon, qtyLines } from "../components";
import { useDoc, useStore, useToast } from "../hooks";
import { SaveFileButton } from "../SaveFileButton";
import { OccasionEditor, destinationLabel, packageCaption, useOccasionFieldId } from "./OccasionEditor";
import "./occasions.css";

export function OccasionListsSheet(props: { onClose: () => void; onOpen: (id: string) => void }) {
  const doc = useDoc();
  const [creating, setCreating] = useState(false);
  const lists = doc.occasions.filter((list) => list.deleted_at === null).sort((a, b) => alpha(a.name, b.name));
  const active = lists.filter((list) => list.completed_at === null);
  const completed = lists.filter((list) => list.completed_at !== null);
  const row = (list: OccasionList) => {
    const pending = pendingOccasionRows(list);
    const cart = pending.filter((entry) => entry.carted_at !== null).length;
    return <button class="occasion-list-row" key={list.id} type="button" onClick={() => props.onOpen(list.id)}>
      <span class="row-title">{list.name}</span>
      <span class="row-sub">{destinationLabel(list.destination)} · {pending.length - cart} to buy · {cart} in cart</span>
    </button>;
  };
  return <Sheet open title="Occasion lists" onClose={props.onClose}>
    <div class="occasion-form">
      <button class="btn btn-primary btn-big" type="button" onClick={() => setCreating(true)}>New list</button>
      {active.length === 0 && <p class="muted">Plan an occasion separately, or show it beside household shopping.</p>}
      {active.map(row)}
      {completed.length > 0 && <details class="occasion-details"><summary>Completed ({completed.length})</summary>{completed.map(row)}</details>}
    </div>
    {creating && <OccasionEditor initial={{ name: "", destination: "occasion", show_with_household: false, rows: [] }}
      onClose={() => setCreating(false)} onSaved={props.onOpen} />}
  </Sheet>;
}

function editInput(list: OccasionList): OccasionInput {
  return { name: list.name, destination: list.destination, show_with_household: list.show_with_household,
    rows: pendingOccasionRows(list).map((row) => ({ id: row.id, name: row.name, unit: row.unit, package_size: row.package_size, amount: row.amount, pantry_item_id: row.pantry_item_id })) };
}

export function OccasionListView(props: { id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const doc = useDoc();
  const store = useStore();
  const toast = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = doc.occasions.find((candidate) => candidate.id === props.id && candidate.deleted_at === null);
  const [draft, setDraft] = useState<{ input: OccasionInput; editing: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingAmounts, setEditingAmounts] = useState(new Set<string>());
  const onEditingAmount = (id: string, open: boolean) => setEditingAmounts((old) => {
    if (old.has(id) === open) return old;
    const next = new Set(old); if (open) next.add(id); else next.delete(id); return next;
  });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [props.id]);
  if (!list) return <section class="view"><button class="back-btn" type="button" onClick={props.onBack}>‹ Back to shopping</button><p>This list is no longer available.</p></section>;
  const pending = pendingOccasionRows(list);
  const cart = pending.filter((row) => row.carted_at !== null);
  const bought = list.rows.filter((row) => row.deleted_at === null && row.purchase !== null);
  const run = (action: () => void): void => { try { action(); setError(null); } catch (failure) { setError((failure as Error).message); } };
  return <section class="view">
    <header class="sticky-head">
      <button class="back-btn" type="button" onClick={props.onBack}>‹ Back to shopping</button>
      <div class="file-heading occasion-heading"><h1 class="view-title" ref={heading} tabIndex={-1}>{list.name}</h1><SaveFileButton /></div>
    </header>
    <p class="occasion-destination">Purchases go to: <strong>{destinationLabel(list.destination)}</strong></p>
    <p class="muted">{list.destination === "pantry" ? "Linked items update pantry counts. One-off items stay on this list." : "Purchases stay on this list. Household counts won't change."}</p>
    {list.completed_at === null ? <button class="btn occasion-edit" type="button" onClick={() => setDraft({ input: editInput(list), editing: true })}>Edit list</button>
      : <p class="occasion-finished" role="status">This list is finished. Reopen it to continue any unbought items.</p>}
    {list.completed_at === null && <>
      <OccasionPurposeGroup list={list} mode="to-buy" onEditingAmount={onEditingAmount} />
      {pending.length === 0 && <p class="shop-empty">{bought.length === 0 ? "No items yet." : "No items left to buy."} Use Edit list to add items, or Duplicate list to buy these again.</p>}
      {cart.length > 0 && <div class="shop-section">
        <h2 class="shop-section-title">In the cart</h2>
        <OccasionPurposeGroup list={list} mode="cart" onEditingAmount={onEditingAmount} />
        {editingAmounts.size > 0 && <p class="muted">Save or cancel the amount edit before checkout.</p>}
        <p class="row-sub">{list.destination === "pantry"
          ? "Household pantry — linked items update counts; one-offs stay on the list."
          : "This occasion only — household counts won’t change."}</p>
        <button class="btn btn-primary shop-finish" type="button" disabled={editingAmounts.size > 0} onClick={() => {
          if (editingAmounts.size > 0) return;
          const outcome = store.checkout({ household: false, occasionIds: [list.id] });
          if (!outcome.ok) { setError(outcome.error); return; }
          setError(null);
          const count = outcome.occasionCount ?? 0;
          if (count > 0) toast(`Checked out ${count} list ${count === 1 ? "item" : "items"}${(outcome.pantryCount ?? 0) > 0 ? " — pantry updated" : " — household counts unchanged"}`);
        }}>Check out ({cart.length})</button>
      </div>}
    </>}
    {error && <p class="settings-error" role="alert">{error}</p>}
    {bought.length > 0 && <details class="occasion-details"><summary>Bought ({bought.length})</summary>
      {bought.map((row) => <div class="occasion-bought" key={row.id}>
        <div class="row-title">{row.name}</div><div class="row-sub">{fmtQtyUnit(row.amount, row.unit)} · Bought · {row.purchase!.destination === "pantry" ? "Household pantry" : "Not tracked in pantry"}</div>
      </div>)}
    </details>}
    <details class="occasion-details"><summary>List options</summary>
      <div class="occasion-form">
        {list.completed_at === null && <label class="occasion-choice"><input type="checkbox" checked={list.show_with_household}
          onChange={(event) => { const checked = event.currentTarget.checked; run(() => store.editOccasion(list.id, { show_with_household: checked })); }} />
          <span>Show with household shopping<span class="row-sub">Show these purchases in the same shopping view. Their destination stays the same.</span></span>
        </label>}
        {list.completed_at === null ? <button class="btn" type="button" onClick={() => {
          if (window.confirm(`Finish “${list.name}”? ${pending.length} unbought ${pending.length === 1 ? "item will" : "items will"} NOT be marked bought. Items in the cart will return to To buy.`)) run(() => store.finishOccasion(list.id));
        }}>Finish list</button> : <button class="btn" type="button" onClick={() => run(() => store.reopenOccasion(list.id))}>Reopen list</button>}
        <button class="btn" type="button" onClick={() => setDraft({ input: duplicateOccasion(list), editing: false })}>Duplicate list</button>
        <button class="btn btn-danger" type="button" onClick={() => {
          if (!window.confirm(`Delete “${list.name}”? This removes the list. Purchases already recorded in your pantry will stay.`)) return;
          run(() => { store.deleteOccasion(list.id); props.onBack(); });
        }}>Delete list</button>
      </div>
    </details>
    {draft && <OccasionEditor initial={draft.input} existing={draft.editing ? list : undefined}
      onClose={() => setDraft(null)} onSaved={(id) => { setDraft(null); props.onOpen(id); requestAnimationFrame(() => heading.current?.focus({ preventScroll: true })); }} />}
  </section>;
}

/** Used in the named list and combined Shopping view, with one saved row state. */
export function OccasionPurposeGroup(props: { list: OccasionList; mode: "to-buy" | "cart"; onOpen?: (id: string) => void; onEditingAmount: (id: string, open: boolean) => void }) {
  const rows = pendingOccasionRows(props.list).filter((row) => (row.carted_at !== null) === (props.mode === "cart"));
  if (rows.length === 0) return null;
  const standaloneCart = !props.onOpen && props.mode === "cart";
  return <section class={`${standaloneCart ? "" : "shop-section "}occasion-purpose`} aria-label={`${props.list.name}, ${props.mode === "cart" ? "in cart" : "to buy"}`}>
    {props.onOpen ? <div class="occasion-purpose-heading">
      <button class="occasion-purpose-open" type="button" onClick={() => props.onOpen!(props.list.id)}>{props.list.name}</button>
      <p class="row-sub">Purchases go to: {destinationLabel(props.list.destination)}</p>
    </div> : props.mode === "to-buy" && <h2 class="shop-section-title">To buy</h2>}
    {rows.map((row) => <OccasionRowCard key={row.id} list={props.list} row={row} onEditingAmount={props.onEditingAmount} />)}
  </section>;
}

function OccasionRowCard(props: { list: OccasionList; row: OccasionRow; onEditingAmount: (id: string, open: boolean) => void }) {
  const store = useStore();
  const doc = useDoc();
  const toast = useToast();
  const [review, setReview] = useState(false);
  const [editingAmount, setEditingAmount] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editingNotice = useRef(props.onEditingAmount);
  editingNotice.current = props.onEditingAmount;
  useEffect(() => () => editingNotice.current(props.row.id, false), [props.row.id]);
  const onEditing = (open: boolean) => { setEditingAmount(open); props.onEditingAmount(props.row.id, open); };
  const { list, row } = props;
  const issue = list.destination === "pantry" ? occasionLinkIssue(doc, row) : null;
  return <div class="shop-card" id={`occasion-row-${row.id}`} tabIndex={-1}>
    <div class="shop-card-top"><div class="shop-card-main">
      <div class="row-title">{row.name}</div><div class="row-sub">{packageCaption(row)}{row.pantry_item_id === null ? " · Not tracked in pantry" : ""}</div>
    </div><button class="shop-trash" type="button" aria-label={`Remove ${row.name} from ${list.name}`} onClick={() => {
      const receipt = store.removeOccasionRow(list.id, row.id);
      toast(`${row.name} removed`, () => store.undoOccasionRemoval(receipt));
    }}><TrashIcon /></button></div>
    {issue && <div class="occasion-link-warning"><p>{issue}</p><button class="btn" type="button" disabled={editingAmount}
      onClick={() => setReview(true)}>Review pantry link</button></div>}
    <div class="shop-card-acts">
      <OccasionBuy listId={list.id} row={row} open={editingAmount} onOpen={onEditing} onError={setError} />
      <button class={`shop-check ${row.carted_at === null ? "shop-check-add" : "shop-check-remove"}`} type="button" disabled={editingAmount}
        aria-label={row.carted_at === null ? `Add ${row.name} to cart for ${list.name}` : `Put ${row.name} back for ${list.name}`}
        onClick={() => {
          try {
            if (row.carted_at === null) store.stageOccasionRow(list.id, row.id);
            else store.putBackOccasionRow(list.id, row.id);
            setError(null);
          } catch (failure) { setError((failure as Error).message); }
        }}>{row.carted_at === null ? <CartPlusIcon /> : <CartMinusIcon />}</button>
    </div>
    {error && <p class="field-error" role="alert">{error}</p>}
    {review && <LinkReview list={list} row={row} onClose={() => setReview(false)} onSaved={() => {
      setReview(false);
      // Reviewing unstages the row and can unmount this cart card. Its saved
      // identity finds the surviving To-buy card in either shopping view.
      requestAnimationFrame(() => document.getElementById(`occasion-row-${row.id}`)?.focus({ preventScroll: true }));
    }} />}
  </div>;
}

function OccasionBuy(props: { listId: string; row: OccasionRow; open: boolean; onOpen: (value: boolean) => void; onError: (error: string | null) => void }) {
  const store = useStore();
  const [raw, setRaw] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLSpanElement>(null);
  const errorId = useOccasionFieldId();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (props.open) { input.current?.focus(); input.current?.select(); } }, [props.open]);
  const close = () => { props.onOpen(false); requestAnimationFrame(() => target.current?.querySelector<HTMLButtonElement>(".stepper-value")?.focus({ preventScroll: true })); };
  const save = (amount: number): boolean => {
    try { store.editOccasionRow(props.listId, props.row.id, { amount }); setError(null); props.onError(null); return true; }
    catch (failure) { const message = (failure as Error).message; setError(message); if (!props.open) props.onError(message); return false; }
  };
  const lines = qtyLines(props.row.amount, props.row.unit);
  return <div class="shop-buy-amount">
    <span class="shop-buy-label">{props.row.carted_at === null ? "Buy" : "In cart"}</span>
    {props.open ? <form class="occasion-amount-form" onSubmit={(event) => {
      event.preventDefault();
      const amount = parseDec(raw);
      if (amount === null) { setError("Enter a buy amount greater than zero, or remove this item."); return; }
      if (save(amount)) close();
    }}>
      <input ref={input} class="field-input" type="text" inputMode="decimal" autocomplete="off" aria-label={`Buy ${props.row.name}`}
        aria-invalid={error !== null} aria-describedby={error ? errorId : undefined} value={raw} onInput={(event) => setRaw(event.currentTarget.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }} />
      <div class="occasion-actions"><button class="btn" type="submit">Save amount</button><button class="btn" type="button" onClick={close}>Cancel</button></div>
      {error && <p class="field-error" role="alert" id={errorId}>{error}</p>}
    </form> : <span class="shop-stepper" ref={target}><Stepper value={lines.num} unit={lines.unit} valueTitle="Amount to buy — tap to type an exact amount"
      onDelta={(delta) => save(props.row.amount + delta)} onTapValue={() => { setRaw(fmtQty(props.row.amount)); setError(null); props.onOpen(true); }} /></span>}
  </div>;
}

function LinkReview(props: { list: OccasionList; row: OccasionRow; onClose: () => void; onSaved: () => void }) {
  const doc = useDoc();
  const store = useStore();
  const items = liveItems(doc).sort((a, b) => alpha(a.name, b.name));
  const [target, setTarget] = useState(() => items.some((item) => item.id === props.row.pantry_item_id) ? props.row.pantry_item_id! : "");
  const [raw, setRaw] = useState(fmtQty(props.row.amount));
  const [error, setError] = useState<string | null>(null);
  const errorId = useOccasionFieldId();
  const chosen = items.find((item) => item.id === target);
  return <Sheet open title="Review pantry link" onClose={props.onClose}>
    <form class="occasion-form" onSubmit={(event) => {
      event.preventDefault();
      try {
        const amount = parseDec(raw);
        if (amount === null || !chosen) throw new Error("Choose a pantry item and enter a buy amount greater than zero.");
        occasionAmount(amount);
        store.reviewOccasionLink(props.list.id, props.row.id, chosen.id, amount); props.onSaved();
      } catch (failure) { setError((failure as Error).message); }
    }}>
      <p>{props.row.name}: previously {fmtQtyUnit(props.row.amount, props.row.unit)} · {packageCaption(props.row)}</p>
      <label class="occasion-field">Pantry item<select class="field-input" value={target} aria-describedby={error ? errorId : undefined}
        onChange={(event) => setTarget(event.currentTarget.value)}>
        <option value="">Choose a pantry item</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name} — {item.unit}{item.location ? ` · ${item.location}` : ""}</option>)}
      </select></label>
      {chosen && <p>Current unit: {packageCaption(chosen)}. Review the Buy amount in {chosen.unit}; no conversion is applied.</p>}
      <label class="occasion-field">Buy<input class="field-input" type="text" inputMode="decimal" autocomplete="off" value={raw} aria-invalid={error !== null} aria-describedby={error ? errorId : undefined}
        onInput={(event) => setRaw(event.currentTarget.value)} /></label>
      {error && <p class="field-error" role="alert" id={errorId}>{error}</p>}
      <button class="btn btn-primary btn-big" type="submit" disabled={!chosen}>Save pantry link</button>
      <p class="muted">Returns the item to To buy so you can check it before checkout.</p>
      <div class="occasion-extra-choice"><p>This purchase won't update pantry counts. Keep the original {fmtQtyUnit(props.row.amount, props.row.unit)}.</p>
        <button class="btn btn-big" type="button" onClick={() => {
          store.reviewOccasionLink(props.list.id, props.row.id, null, props.row.amount); props.onSaved();
        }}>Keep as extra</button></div>
      <button class="btn btn-big" type="button" onClick={props.onClose}>Cancel</button>
    </form>
  </Sheet>;
}
