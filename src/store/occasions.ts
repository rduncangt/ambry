import type { AmbryDoc, OccasionDestination, OccasionList, OccasionRow } from "../types";
import { completeOccasionIfBought, copyPackage, isOccasionDestination, occasionAmount, occasionName, pendingOccasionRows, samePackage, validateOccasions, type OccasionInput, type OccasionRowInput } from "../domain/occasions";

/** A removal receipt is session-local; a completed checkout retires it. */
export interface OccasionRemoval {
  listId: string;
  rowId: string;
  at: string;
  cartedAt: string | null;
  completedAt: string | null;
  included: boolean;
}

export interface OccasionCommands {
  createOccasion(input: OccasionInput): OccasionList;
  saveOccasion(id: string, input: OccasionInput): void;
  editOccasion(id: string, fields: { name?: string; destination?: OccasionDestination; show_with_household?: boolean }): void;
  addOccasionRows(id: string, rows: OccasionRowInput[]): void;
  editOccasionRow(id: string, rowId: string, fields: { name?: string; unit?: string; amount?: number }): void;
  stageOccasionRow(id: string, rowId: string): boolean;
  putBackOccasionRow(id: string, rowId: string): void;
  reviewOccasionLink(id: string, rowId: string, itemId: string | null, amount: number): void;
  removeOccasionRow(id: string, rowId: string): OccasionRemoval;
  undoOccasionRemoval(receipt: OccasionRemoval): void;
  finishOccasion(id: string): void;
  reopenOccasion(id: string): void;
  deleteOccasion(id: string): void;
}

export function occasionCommands(context: {
  doc: () => AmbryDoc;
  now: () => string;
  uuid: () => string;
  commit: () => void;
  removals: Map<string, OccasionRemoval>;
}): OccasionCommands {
  const listById = (id: string): OccasionList => {
    const list = context.doc().occasions.find((candidate) => candidate.id === id && candidate.deleted_at === null);
    if (!list) throw new Error("This list is no longer available.");
    return list;
  };
  const active = (id: string): OccasionList => {
    const list = listById(id);
    if (list.completed_at !== null) throw new Error("Reopen this list before editing its remaining items.");
    return list;
  };
  const pending = (id: string, rowId: string): { list: OccasionList; row: OccasionRow } => {
    const list = active(id);
    const row = list.rows.find((candidate) => candidate.id === rowId && candidate.deleted_at === null);
    if (!row || row.purchase !== null) throw new Error("Bought items cannot be changed. Duplicate the list to buy them again.");
    return { list, row };
  };
  const makeRows = (inputs: OccasionRowInput[], at: string): OccasionRow[] => inputs.map((input) => ({
    id: context.uuid(), name: occasionName(input.name), unit: occasionName(input.unit, "unit"),
    package_size: copyPackage(input.package_size ?? null), amount: occasionAmount(input.amount),
    pantry_item_id: input.pantry_item_id ?? null,
    carted_at: null, purchase: null, created_at: at, updated_at: at, deleted_at: null,
  }));
  const changed = (list: OccasionList, at: string): void => { list.updated_at = at; context.commit(); };
  const retireRemovals = (id: string): void => {
    for (const [key, receipt] of context.removals) if (receipt.listId === id) context.removals.delete(key);
  };

  return {
    createOccasion(input) {
      if (!isOccasionDestination(input.destination)) throw new Error("Choose where purchases go.");
      const at = context.now();
      const list: OccasionList = {
        id: context.uuid(), name: occasionName(input.name, "list name"), destination: input.destination,
        show_with_household: input.show_with_household, rows: makeRows(input.rows, at),
        created_at: at, updated_at: at, completed_at: null, deleted_at: null,
      };
      validateOccasions([...context.doc().occasions, list]);
      context.doc().occasions.push(list);
      context.commit();
      return list;
    },

    saveOccasion(id, input) {
      const list = active(id);
      const name = occasionName(input.name, "list name");
      if (!isOccasionDestination(input.destination)) throw new Error("Choose where purchases go.");
      if (input.destination !== list.destination && pendingOccasionRows(list).some((row) => row.carted_at !== null)) {
        throw new Error("Put this list's items back before changing where purchases go.");
      }
      const at = context.now();
      const pendingRows = pendingOccasionRows(list);
      const retained = new Set<string>();
      const rows = input.rows.map((value) => {
        if (value.id === undefined) return makeRows([value], at)[0]!;
        const row = pendingRows.find((candidate) => candidate.id === value.id);
        if (!row || retained.has(row.id)) throw new Error("This list changed. Close and reopen Edit list to review it.");
        retained.add(row.id);
        if ((value.pantry_item_id ?? null) !== row.pantry_item_id ||
          (row.pantry_item_id !== null && (value.unit !== row.unit || !samePackage(value.package_size ?? null, row.package_size)))) {
          throw new Error("Use Review pantry link to change this item's pantry link or unit.");
        }
        const next = { ...row, name: occasionName(value.name), unit: occasionName(value.unit, "unit"), amount: occasionAmount(value.amount) };
        if (row.pantry_item_id === null && next.unit !== row.unit) next.package_size = null;
        if (next.name !== row.name || next.unit !== row.unit || next.amount !== row.amount) next.updated_at = at;
        return next;
      });
      for (const row of list.rows) {
        if (row.purchase !== null || row.deleted_at !== null) rows.push(row);
        else if (!retained.has(row.id)) rows.push({ ...row, carted_at: null, deleted_at: at, updated_at: at });
      }
      const next = { ...list, name, destination: input.destination, show_with_household: input.show_with_household, rows };
      completeOccasionIfBought(next, at);
      validateOccasions(context.doc().occasions.map((candidate) => candidate === list ? next : candidate));
      if (JSON.stringify(next) === JSON.stringify(list)) return;
      list.name = next.name;
      list.destination = next.destination;
      list.show_with_household = next.show_with_household;
      list.rows = next.rows;
      list.completed_at = next.completed_at;
      list.updated_at = at;
      retireRemovals(id);
      context.commit();
    },

    editOccasion(id, fields) {
      const list = active(id);
      const name = fields.name === undefined ? list.name : occasionName(fields.name, "list name");
      const destination = fields.destination ?? list.destination;
      if (!isOccasionDestination(destination)) throw new Error("Choose where purchases go.");
      if (destination !== list.destination && pendingOccasionRows(list).some((row) => row.carted_at !== null)) {
        throw new Error("Put this list's items back before changing where purchases go.");
      }
      const included = fields.show_with_household ?? list.show_with_household;
      if (name === list.name && destination === list.destination && included === list.show_with_household) return;
      list.name = name;
      list.destination = destination;
      list.show_with_household = included;
      changed(list, context.now());
    },

    addOccasionRows(id, inputs) {
      const list = active(id);
      if (inputs.length === 0) return;
      const at = context.now();
      const rows = makeRows(inputs, at);
      validateOccasions(context.doc().occasions.map((candidate) => candidate === list ? { ...list, rows: [...list.rows, ...rows] } : candidate));
      list.rows.push(...rows);
      changed(list, at);
    },

    editOccasionRow(id, rowId, fields) {
      const { list, row } = pending(id, rowId);
      const name = fields.name === undefined ? row.name : occasionName(fields.name);
      const unit = fields.unit === undefined ? row.unit : occasionName(fields.unit, "unit");
      if (unit !== row.unit && row.pantry_item_id !== null) throw new Error("Review pantry link before changing this unit.");
      const amount = fields.amount === undefined ? row.amount : occasionAmount(fields.amount);
      if (name === row.name && unit === row.unit && amount === row.amount) return;
      if (unit !== row.unit) row.package_size = null;
      row.name = name;
      row.unit = unit;
      row.amount = amount;
      row.updated_at = context.now();
      changed(list, row.updated_at);
    },

    stageOccasionRow(id, rowId) {
      const { list, row } = pending(id, rowId);
      if (row.carted_at !== null) return false;
      occasionAmount(row.amount);
      row.carted_at = context.now();
      row.updated_at = row.carted_at;
      changed(list, row.updated_at);
      return true;
    },

    putBackOccasionRow(id, rowId) {
      const { list, row } = pending(id, rowId);
      if (row.carted_at === null) return;
      row.carted_at = null;
      row.updated_at = context.now();
      changed(list, row.updated_at);
    },

    reviewOccasionLink(id, rowId, itemId, value) {
      const { list, row } = pending(id, rowId);
      const amount = occasionAmount(value);
      const item = itemId === null ? null : context.doc().items.find((candidate) => candidate.id === itemId && candidate.deleted_at === null && candidate.merged_into === null);
      if (itemId !== null && !item) throw new Error("Choose an available pantry item.");
      row.pantry_item_id = item?.id ?? null;
      if (item) {
        row.name = item.name;
        row.unit = item.unit;
        row.package_size = copyPackage(item.package_size);
      }
      row.amount = amount;
      row.carted_at = null;
      row.updated_at = context.now();
      changed(list, row.updated_at);
    },

    removeOccasionRow(id, rowId) {
      const { list, row } = pending(id, rowId);
      const at = context.now();
      const receipt = { listId: id, rowId, at, cartedAt: row.carted_at, completedAt: list.completed_at, included: list.show_with_household };
      row.deleted_at = at;
      row.updated_at = at;
      row.carted_at = null;
      completeOccasionIfBought(list, at);
      context.removals.set(rowId, receipt);
      changed(list, at);
      return receipt;
    },

    undoOccasionRemoval(receipt) {
      if (context.removals.get(receipt.rowId) !== receipt) return;
      context.removals.delete(receipt.rowId);
      const list = context.doc().occasions.find((candidate) => candidate.id === receipt.listId && candidate.deleted_at === null);
      const row = list?.rows.find((candidate) => candidate.id === receipt.rowId);
      if (!list || !row || row.deleted_at !== receipt.at || row.purchase !== null || list.updated_at !== receipt.at) return;
      row.deleted_at = null;
      row.carted_at = receipt.cartedAt;
      row.updated_at = context.now();
      list.completed_at = receipt.completedAt;
      list.show_with_household = receipt.included;
      changed(list, row.updated_at);
    },

    finishOccasion(id) {
      const list = active(id);
      retireRemovals(id);
      const at = context.now();
      for (const row of pendingOccasionRows(list)) {
        if (row.carted_at !== null) { row.carted_at = null; row.updated_at = at; }
      }
      list.completed_at = at;
      list.show_with_household = false;
      changed(list, at);
    },

    reopenOccasion(id) {
      const list = listById(id);
      if (list.completed_at === null) return;
      retireRemovals(id);
      list.completed_at = null;
      list.show_with_household = false;
      changed(list, context.now());
    },

    deleteOccasion(id) {
      const list = listById(id);
      retireRemovals(id);
      const at = context.now();
      list.deleted_at = at;
      list.show_with_household = false;
      for (const row of pendingOccasionRows(list)) {
        if (row.carted_at !== null) { row.carted_at = null; row.updated_at = at; }
      }
      changed(list, at);
    },
  };
}
