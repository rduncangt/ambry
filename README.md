# Ambry

A pantry inventory and shopping list for Android and iPhone. Track your stock,
plan shopping, and add purchases to your pantry at checkout.

**[Open Ambry](https://ambry.sciomedes.com)**

No accounts or automatic sync. Your pantry stays in the browser or installed
app on your device. Once loaded, Ambry can be used offline.

## Get started

1. Open [Ambry](https://ambry.sciomedes.com) in your phone's browser. Installation
   is optional.
2. If available, use **Install** or **Add to Home Screen** in the browser's menu
   or share controls. Follow the prompts, then open Ambry's icon before entering
   your pantry. Options vary by browser and device.
3. Choose **Start empty**, **Start with the starter pantry** for common items,
   or **Restore backup** if you have an inventory file.

Different browsers and installed apps may keep separate pantry data. Return
through the same browser or app.

## Find and add items

In **Pantry**, tap a location to browse it, or type in **Search or add…**.
Search covers all locations, labelled **All items**.
Matching items appear immediately below the search controls. Tap an item's name
for its details, or adjust its quantity directly in the list.

To add an item, type its name in that field, then tap **Create “name”** below it.
Check the suggested existing items, choose the unit and quantity, and tap **Add**.
An exact match still offers **Create “name” anyway**.

Choose **Count (individual items)** for things like four beets or four oranges.
The **Unit & package** section also has a full unit selector, **Add new unit…**,
and optional **Package size**. Saved counts do not expire.

Use **Manage** in **Pantry**, or **Settings → Locations & categories**.
**Rename** updates all items using a name, including deleted items; existing
names stay separate.
**Edit multiple items** lets you move or recategorize selected items together.

![Pantry search with matching sample items and Create directly below the search field.](docs/images/pantry-search.png)

*Search and creation share one place. All screenshots use a sample pantry.*

## Shop, then check out

1. In **Pantry**, tap an item's cart icon to add it to the shopping list.
2. In **Shopping**, adjust its **Buy** amount, then tap its cart-plus button.
   It moves from **To buy** to **In the cart**; pantry stock has not changed.
3. Review your cart and tap **Check out** to add those purchases to the pantry.
   The button includes the number of items being checked out.

Use the cart-minus button to return an item to **To buy** without changing stock.

![Sample shopping list with items to buy, an item in the cart, and the Check out button.](docs/images/shopping-cart.png)

*Putting something in the cart is separate from updating pantry quantities.*

## Plan an occasion

In **Shopping → Lists → New list**, name the occasion, choose pantry names and
units with checkboxes, or add one-off items. Review each **Buy** amount; it starts
at one and is independent of what you have.

**This occasion only** leaves household stock unchanged. **Household pantry**
adds linked purchases to stock at checkout; one-offs stay on the list without
creating pantry items. Turn on **List options → Show with household shopping**
to shop together without changing where purchases go. Separate purpose groups
keep their own carts.

Stage purchases, then **Check out**. A named list checks out only its own cart;
the household view includes only lists you chose to show there. Bought rows
cannot be bought twice. Finished lists stay under **Completed**; use **Duplicate
list** to review a fresh copy, or **Reopen list** for remaining unbought items.

## Keep an inventory file

Use **Save** in **Pantry** or **Shopping**, or open **Settings → Inventory file**.
The suggested `ambry-inventory.json` includes pantry, shopping, occasion lists
and history.

Where supported, **Choose file and save…** remembers a default on this device.
**Save** updates it, with permission prompts when needed. **Settings** shows
its filename; **Change file…** chooses and saves another. This choice stays
outside your inventory files.

Other browsers open a share/save dialog or download each time. Choose a
destination when offered; use the same folder and replace the old file. Move
any downloaded duplicate over your previous `ambry-inventory.json`.
For an optional dated backup, use **Keep a separate copy → Save a dated copy**.

Edits save on your device; they do not automatically update this external file.
Browser storage can be cleared, so keep a file outside the app for recovery.
Saving it in a cloud folder does not turn on automatic pantry sync.

To recover, choose **Restore backup** on the starting screen, or
**Settings → Restore from a file…** in an existing pantry. Review the preview before
confirming. Restore replaces the current pantry and all occasion lists; it does
not merge two files.

![Inventory file controls in Settings, including saving an updated copy and restoring from a file.](docs/images/inventory-file.png)

*One regular filename for your current copy, with restore kept separate.*

## Run locally

Requires Node.js **22.12 or newer in the 22 series** and npm; 22.23.3 was tested.

```sh
git clone https://github.com/rduncangt/ambry.git
cd ambry
npm ci
npm run dev
```

`npm ci` installs the project dependencies; `npm run dev` starts a local server.
`npm test` runs the inventory and storage tests. `npm run build` checks TypeScript
and prepares app files in `dist/`; it does not publish them. `npm run preview`
serves those prepared files locally. Built with Preact, TypeScript and Vite.
