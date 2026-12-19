import { roundQty, type AmbryDoc, type Item, type ShoppingExtra } from "../types";
import { occasionAmount, occasionLinkIssue } from "./occasions";

export interface CheckoutScope {
  household: boolean;
  occasionIds: string[];
}

/** A cart is a saved intention to buy, independent of quantity history. */
export function isCartItem(item: Item): boolean {
  return item.deleted_at === null && item.flagged && item.carted_at !== undefined;
}

export function isCartExtra(extra: ShoppingExtra): boolean {
  return extra.deleted_at === null && extra.carted_at !== undefined;
}

export function validShoppingAmount(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isFinite(amount) && amount >= 0 &&
    Number.isFinite(roundQty(amount));
}

/** Validate every line before the store books any purchase. Use current stock
 *  so a recount made during the trip survives checkout. No writes or events. */
export function planCheckout(doc: AmbryDoc): {
  purchases: { itemId: string; quantity: number }[];
  extras: ShoppingExtra[];
} {
  const purchases = doc.items.filter(isCartItem).map((item) => {
    if (!validShoppingAmount(item.shopping_amount) || !validShoppingAmount(item.quantity)) {
      throw new Error(`Check the amount for ${item.name} before checkout.`);
    }
    const quantity = roundQty(item.quantity + item.shopping_amount);
    if (!Number.isFinite(quantity)) {
      throw new Error(`The amount for ${item.name} is too large.`);
    }
    return { itemId: item.id, quantity };
  });
  return { purchases, extras: doc.extras.filter(isCartExtra) };
}

/** Distinct purpose rows retain their own receipts. Compatible pantry additions
 * accumulate into one observation per item in this checkout, so buying rhythm
 * does not mistake purpose groups for separate shopping occasions. */
export function planScopedCheckout(doc: AmbryDoc, scope: CheckoutScope) {
  const household = scope.household ? planCheckout(doc) : { purchases: [], extras: [] };
  const purchases = new Map<string, { itemId: string; quantity: number; amount: number; household: boolean; purposes: string[] }>();
  const add = (itemId: string, amount: number, fromHousehold: boolean, purpose?: string) => {
    const item = doc.items.find((candidate) => candidate.id === itemId)!;
    const previous = purchases.get(itemId);
    const total = roundQty((previous?.amount ?? 0) + amount);
    const quantity = roundQty(item.quantity + total);
    if (!validShoppingAmount(item.quantity) || !Number.isFinite(total) || !Number.isFinite(quantity)) {
      throw new Error(`Check the amount for ${item.name} before checkout.`);
    }
    const purposes = previous?.purposes ?? [];
    if (purpose !== undefined && !purposes.includes(purpose)) purposes.push(purpose);
    purchases.set(itemId, { itemId, amount: total, quantity, household: fromHousehold || previous?.household === true, purposes });
  };
  for (const purchase of household.purchases) {
    const item = doc.items.find((candidate) => candidate.id === purchase.itemId)!;
    add(item.id, item.shopping_amount!, true);
  }
  const occasionRows: { listId: string; rowId: string; pantryItemId: string | null }[] = [];
  for (const id of new Set(scope.occasionIds)) {
    const list = doc.occasions.find((candidate) => candidate.id === id && candidate.deleted_at === null);
    if (!list) throw new Error("A selected occasion list is no longer available. Return to Shopping and review the cart.");
    if (list.completed_at !== null) continue;
    for (const row of list.rows) {
      if (row.deleted_at !== null || row.purchase !== null || row.carted_at === null) continue;
      const amount = occasionAmount(row.amount);
      const target = list.destination === "pantry" ? row.pantry_item_id : null;
      if (target !== null) {
        if (occasionLinkIssue(doc, row) !== null) {
          throw new Error(`Review pantry link for ${row.name} in ${list.name} before checkout.`);
        }
        add(target, amount, false, list.name);
      }
      occasionRows.push({ listId: id, rowId: row.id, pantryItemId: target });
    }
  }
  return { purchases: [...purchases.values()], extras: household.extras, occasionRows, householdCount: household.purchases.length };
}
