# Plan: Demo data for the administration (customers, orders and more)

Status: PR 1 (SalesChannel basics, customers, orders, cleanup) done on 2026-12-31, PR 2 open

## Goal

A generated store looks complete in the storefront, but most of the administration is empty: no
orders, no documents, four customers, no statistics on the dashboard. The blueprint gets customers,
orders and other back-office data, so these areas can be demoed and tested right after `generate`.

Two rules apply to everything in this plan:

1. **Blueprint first.** The data is planned in the blueprint (seeded, no AI) and uploaded by
   post-processors, like products.
2. **Everything can be removed again.** Every entity has a cleanup, and a check proves the shop is
   back in its previous state (see [Cleanup](#cleanup)). No PR is done without it.

Not in scope: CSV files for the Import/Export module.

## Priorities

| #   | Data                                                                                      | Makes testable                                                    | Size | PR    |
| --- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---- | ----- |
| 1   | SalesChannel basics: several payment methods, shipping methods, countries                 | Realistic orders, order filters, checkout                         | S    | 1     |
| 2   | ~50 customers: private/business, several countries, inactive, guests, tags, sign-up dates | Customer list, filters, customer groups, rules                    | M    | 1     |
| 3   | ~300 orders over 12 months, some today: mixed states, promotions, comments, tags          | Order list, order detail, dashboard, state changes, customer KPIs | L    | 1     |
| 4   | Documents: invoice, delivery note, cancellation, credit note                              | Document list, download, sending                                  | S    | 2     |
| 5   | Pending reviews                                                                           | Review moderation                                                 | S    | 2     |
| 6   | Newsletter recipients in every status                                                     | Newsletter list and filters                                       | S    | 2     |
| 7   | More promotions: expired, scheduled, individual codes                                     | Promotion list, code management                                   | S    | 2     |
| 8   | Clearance and sold-out products                                                           | Stock filters, sold-out behaviour                                 | S    | 2     |
| 9   | Commercial data: returns, quotes, B2B employees (only if the extension is installed)      | Commercial modules                                                | L    | Later |

Orders give the most value, but need 1 and 2 first. Item 9 gets its own plan.

## Research (verified 2026-12-25)

Read in the code of this repo and of Shopware 6.6, 6.7, 6.8 and trunk. What was run against a shop
is listed under [Lane check results](#lane-check-results).

**Today**

- 4 fixed customers (`src/fixtures/demo-customers.ts`), all in the SalesChannel's default country.
- No orders, documents, newsletter recipients or tags. Every review is approved.
- A new SalesChannel gets one payment method, one shipping method and one country
  (`salesChannelPayload` in `src/shopware/hydrator.ts`).
- Variant children get a random ID and a random stock at upload, but a deterministic product number
  (`variantRow` in `variant-processor.ts`).

**Creating orders**

- `_action/sync` accepts an order in any state. Only later changes need a state transition.
- `orderDateTime` is writable, so orders can be spread over the past. Totals are derived from
  `price` and `shippingCosts`; `amountTotal`, `amountNet` and `orderDate` are write-protected.
- Inserting line items lowers the stock and raises `product.sales`. Orders inserted as cancelled
  are left out (6.6 to trunk).
- The customer's order count, total and last order date cannot be written. Shopware recalculates
  them from all completed orders when one order enters or leaves "completed".
- State transitions accept `sendMail: false`.
- Version gates: `primaryOrderDelivery` / `primaryOrderTransaction` from 6.7.1.0 (the trunk order
  list uses them), `internalComment` from 6.7.0.0.

**Deleting**

- Orders and customers block the deletion of their SalesChannel, documents block their order, and
  customers block their customer group.
- Deleting an order removes its addresses, deliveries, line items and transactions.
- Deleting a customer keeps the order, without the link to the customer.
- Deleting a document removes its media files from 6.7 on. **6.6 has no such subscriber.**
- State transitions write `state_machine_history` rows that only store the order ID, without a
  foreign key. **They stay behind when the order is deleted.**
- Documents take their number from the shop's number range unless `documentNumber` is given in the
  config (checked for invoices).

## Approach

### Blueprint

New optional fields, so older blueprints and templates keep working:

```typescript
interface Blueprint {
    // ...
    customers?: BlueprintCustomer[];
    orders?: BlueprintOrder[];
}

interface BlueprintOrder {
    id: string;
    customerId: string;
    daysAgo: number; // Relative, so a template never gets old
    state: OrderState;
    paymentState: PaymentState;
    deliveryState: DeliveryState;
    items: { productId: string; variantIndex?: number; quantity: number }[];
    promotionCode?: string;
    customerComment?: string;
    internalComment?: string;
    tags?: string[];
}
```

- `src/blueprint/customers.ts` and `src/blueprint/orders.ts` build the data with the seeded random
  generator. Names, addresses and comments come from fixtures, not from AI, and fit any store type.
- Orders are planned after hydration, because they need the final products, prices and variants.
  `generate` adds them to older blueprints and templates, like the colour system does.
- The blueprint stores **no prices, names or Shopware IDs** for orders. These are resolved at upload.
- The four existing demo logins stay as they are and get orders too.
- States only appear in combinations that make sense (no "shipped" on a cancelled order).
- Default on for normal stores, off for scaled load-test catalogs. `--customers=N` and `--orders=N`
  change the amount and `0` turns it off, with the same options in the CLI, MCP and server.

### Upload

| Processor            | Creates                                          | Runs after                            |
| -------------------- | ------------------------------------------------ | ------------------------------------- |
| `customers` (extend) | Customers, addresses, B2B group, tags            | none                                  |
| `orders` (new)       | Orders with line items, deliveries, transactions | `customers`, `variants`, `promotions` |
| `documents` (new)    | Documents for a part of the orders (PR 2)        | `orders`                              |
| `newsletter` (new)   | Newsletter recipients (PR 2)                     | `customers`                           |

Payment methods, shipping methods and countries are assigned when the SalesChannel is created. Only
ones that already exist and are active in the shop are used; none are created.

Rules for the `orders` processor:

- Written through `_action/sync` in chunks (`syncInChunks`) with deterministic IDs. A second run
  skips existing orders, so stock is not lowered twice.
- Variants are looked up in Shopware, because their IDs are random.
- Prices, taxes and totals are calculated by us in one tested module, for gross and net customers.
- Never order more than the available stock.
- Order numbers have their own prefix (`DEMO-…`) instead of using the shop's number range, so the
  next real order continues where it was. Document numbers work the same way.
- One completed order per customer is inserted as "in progress" and then completed with
  `sendMail: false`. That makes Shopware calculate the customer's order count and total.
- Every write sends `sw-skip-trigger-flow: 1`, so no mail is sent and no flow runs.
- Dates are resolved from `daysAgo` on the first upload and are not changed by later runs.
- Alternative considered: `_proxy-order` lets Shopware calculate prices, but needs several calls per
  order and a date change afterwards.

## Cleanup

`bun run cleanup -- --salesChannel=NAME --full --delete` must bring the shop back to the state it had
before `generate`. Single areas work too, for example `--processors=orders`.

**Order of deletion**

1. Documents, and their media files on 6.6
2. Orders, then their `state_machine_history` rows
3. Newsletter recipients and customers, then the B2B customer group if it is empty
4. Tags created by us, if nothing else uses them
5. Promotions, products, categories and the SalesChannel (existing cleanup)

**What has to change**

- Processor cleanup must run in reverse dependency order. Today it follows the selection, and
  `customers` before `orders` would leave orders without a customer.
- The core cleanup (without processors) also has to delete orders and customers when it is called
  with `--delete`, otherwise Shopware refuses to delete the SalesChannel.
- IDs are derived from the blueprint. Leftovers are also found by SalesChannel, so cleanup works
  without a cache.
- Orders and customers that somebody added by hand to a generated store also block its deletion.
  With `--delete` they are removed too, and the output (also `--dry-run`) lists them separately.
- Shared data is never deleted: payment methods, shipping methods, countries, other tags.

**Acceptance check: clean state**

A new E2E step takes a snapshot of the shop before `generate` and after the cleanup, and fails on any
difference:

- Row counts: customer, order and its child entities, document, media, newsletter recipient,
  promotion, tag, customer group, state machine history, product, SalesChannel
- Next number of the order, customer and document number ranges (preview, does not use a number)

A second check deletes only the orders and keeps the store. Stock, `product.sales`, promotion usage
and customer totals must then be back at their values from before the orders.

Not restorable: internal auto-increment counters of the database. They are not visible to users.

## Lane check results

Run on 2026-12-31 with a script on 6.6 (dev build) and trunk (6.7 dev build). Both behave the same
unless noted. "Source" marks points read in the code or git tags, not run.

**Creating**

- Orders in their final state, with past dates and `DEMO-` numbers, are accepted for gross and net.
- An insert lowers stock and raises `sales` once. Orders inserted as cancelled leave both alone, but
  still count as a promotion redemption.
- Sending an existing order again with a `stateId` rejects the whole sync, so existing orders are
  skipped.
- An order with a promotion but without `orderCustomer` returns a 500 and **is stored anyway**.
- Orders inserted as completed do not fill the customer's order count and total. The `complete`
  transition does. It works from "in progress", not from "open".
- A customer sync sends a sign-up mail per customer. The header `sw-skip-trigger-flow: 1` stops mails
  and flows. `sendMail: false` on a transition only stops the mail, flows still run.

**Documents (PR 2)**

- `documentNumber` is respected for all four types, and the number ranges do not move.
- Errors come back as HTTP 200 with an `errors` object.
- A credit note needs a credit line item. On trunk that item must be added after the invoice was
  created (source: since 6.7.10.0).
- Each PDF creates two private media files. They cannot be searched in the API, so their IDs have to
  be read from the document before it is deleted. Trunk deletes them with the document, 6.6 does not.
- Invoices and delivery notes each store a version of the order. It **survives** the deletion of the
  document and the order, and blocks the SalesChannel. `POST _action/version/{versionId}/order/{id}`
  removes it once no document is attached. Before 6.6.10.33 and 6.7.16.0 this may leave commit rows
  behind (source). Test one older release before documents are created by default there.

**Deleting**

- Deleting orders gives back stock, `sales`, promotion usage and customer totals.
- `state_machine_history` rows stay, but can be found by `referencedId` (order, delivery and
  transaction IDs) and deleted through sync.
- The SalesChannel can be deleted once customers, orders and order versions are gone.
- Order: storno and credit notes, other documents, their media, order versions, orders, state
  history, customers, SalesChannel.
- Not removed by Shopware: rows in `product_keyword_dictionary` after products are deleted. This
  is existing behaviour of every product, not of the demo data.

If something cannot be cleaned up, it is not created by default.

## Tests

- **Unit:** same seed gives the same customers and orders; valid state combinations; quantity within
  stock; totals for gross, net, several tax rates and promotions; version gates; second run creates
  nothing; cleanup order; `--dry-run` deletes nothing.
- **Parity:** cases for `customers` and `orders` in `generate-request-parity.test.ts`.
- **E2E:** feature checks for customers, orders and customer totals, plus the clean state check.
- **Lanes:** 6.6, 6.7, 6.8 and trunk. Look at the dashboard, order list, order detail and customer
  detail in the browser.

## Acceptance on real lanes

Required before a PR is opened, on 6.6, 6.7, 6.8 and trunk, one lane after the other: generate a
throwaway store, check it, clean it up, run the clean state check.

In the administration, in a real browser (Chromium driven by Playwright):

- [x] Dashboard: order count and turnover are shown, today's orders are listed
- [x] Order list: numbers, customers, dates, amounts and all three states are filled; filters work
- [x] Open at least five orders: gross customer, net B2B customer, promotion, variant, cancelled.
      Line items, taxes, shipping costs and total add up; addresses, payment and shipping method,
      comments and tags are shown
- [x] Change the state of one order and edit and save another one, without errors
- [x] Customer list and detail: group, addresses, order count, total and the customer's orders
- [x] No errors in the browser console or failed requests on these pages

In the storefront:

- [x] Log in as a demo customer: the order history shows the orders, one opens correctly
- [x] Place a real order: checkout offers the assigned payment and shipping methods, and the order
      number continues the shop's own number range

The amounts of the opened orders are also compared with the Admin API. After the cleanup, the order
and customer lists no longer show anything from the store.

### Results (2026-12-31)

Done on 6.6, 6.7, 6.8 and trunk with a throwaway store of 90 products, 50 customers and 273 orders.
The other 27 planned orders belong to demo logins that already existed in another store.

- **Drafts:** opening an order in the administration stores a draft version of it. The cleanup finds
  these through the version commits and deletes them too.
- **Customer totals:** on 6.6 and 6.8 Shopware leaves old totals behind when the orders of one
  customer are deleted in several requests. All orders of a customer now go in one batch.
- **Email in use:** one planned email that another account has made Shopware reject all customers of
  the request (seen on 6.8). Only that customer is left out now.
- **What stays after a full cleanup:** logs, tokens, version commits, number ranges moved on by orders
  and documents created by hand, and property groups without `--props` / `--unused-props`.

Known limits:

- On the 6.6 lane (1.5 million products) `generate` ends with an error in `translations`, because PHP
  runs out of memory. Customers and orders are complete there.
- A product feed that somebody creates by hand with a domain of the store has to be deleted by hand
  first. Shopware does not delete a domain that a feed uses.

## Delivery

1. **PR 1:** lane checks, then SalesChannel basics, customers and orders, with cleanup and the clean
   state check.
2. **PR 2:** documents, pending reviews, newsletter recipients, promotions, clearance products. Each
   with cleanup, added to the clean state check.
3. **Later:** Commercial data, and order volumes for load tests (`--orders=N` on scaled catalogs).

Every PR updates `AGENTS.md`, the module docs and the README. The published templates get the new
data through `generate`, so they do not have to be exported again.
