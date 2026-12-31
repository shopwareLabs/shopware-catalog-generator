# Post-Processors Documentation

Internal documentation for AI agents working on the post-processors module.

## Overview

Post-processors run after the initial Shopware upload to handle resource-intensive tasks:

- Image generation and upload
- Manufacturer creation
- Review generation
- Variant creation
- Cross-selling relationships
- Demo customer accounts (B2B group)
- CMS page setup
- Theme customization (brand colors, logo, favicon, share icon)

## Architecture

### Post-Processor Interface

```typescript
interface PostProcessor {
    readonly name: string;
    readonly description: string;
    readonly dependsOn: string[]; // Dependency ordering
    readonly perProduct?: boolean; // Runs once per slice of a scaled catalog

    process(context: PostProcessorContext): Promise<PostProcessorResult>;
    cleanup?(context: PostProcessorContext): Promise<PostProcessorCleanupResult>;
}
```

### PostProcessorContext

All processors receive a shared context:

```typescript
interface PostProcessorContext {
    salesChannelId: string;
    salesChannelName: string;
    blueprint: HydratedBlueprint;
    cache: DataCacheApi; // Cache API interface (not the full DataCache class)
    textProvider?: TextProvider;
    imageProvider?: ImageProvider;
    api: ShopwareApi; // Required — always use this for API calls
    shopware: ShopwareCapabilities; // Detected version + flags, use shopware.supports(feature)
    options: PostProcessorOptions;
}
```

`shopwareUrl` and `getAccessToken` have been removed. All API calls MUST go through `context.api`.

`PostProcessorOptions`:

```typescript
interface PostProcessorOptions {
    batchSize: number; // Batch size for parallel operations (default: 5)
    dryRun: boolean;
    activeProcessors?: string[]; // List of selected processors for conditional rendering
    skipReindex?: boolean; // No reindex after the batches (generate/process --skip-reindex)
}
```

### Registry and Execution

Processors are registered in a global registry and run with dependency ordering:

```typescript
// Register a processor
registry.register(MyProcessor);

// Run selected processors
const results = await runProcessors(context, ["images", "reviews"]);

// Run processor cleanup
const cleanupResults = await cleanupProcessors(context, ["images", "reviews"]);
```

While the batches run, `context.api.setSyncIndexing("disable-indexing")` makes every
`_action/sync` skip indexing in the request (~70 ms instead of ~250 ms per sync, measured on
6.6). After all batches, `runProcessors()` runs the shop's indexers synchronously (`reindexShop()` in
`src/shopware/indexing.ts`: `GET _action/cache_info`, then `POST _action/indexing/{name}` until
`finish`), so processors must not read indexed fields (`childCount`, `categoriesRo`,
`cheapestPrice`, ...) of rows written in the same run. A failed reindex returns an `indexing`
error result. Then it clears the shop HTTP cache once (`DELETE _action/cache`). Dry runs skip
indexing and the cache clear; a failed cache clear is only a warning. With
`options.skipReindex` the reindex is left out and a "⊘ Reindex skipped" line is logged (the
cache is still cleared); the caller must run `bin/console dal:refresh:index` afterwards.

**Scaled catalogs** (`blueprint scale`): `runProcessorsInSlices(context, selected, slices)`
loads one slice at a time (`slices.load(i)`, which uploads it in `generate`). Slice 0 runs
every selected processor, later slices only those with `perProduct: true` (images,
manufacturers, variants, variant-images, reviews, cross-selling). Results are summed per
processor and the shop is indexed once at the end. Per-product processors must only use
`context.blueprint.products` and must not depend on a `metadata/{id}.json` file: copies are
built in memory and have none. `slices.start` (0-based) resumes a run: the slices before it are
never loaded, slice 0 and its store-level processors are skipped, and a line like "Resuming at
slice 6/25 (slices 1-5 skipped)" is logged. Every slice gets the whole selection as
`activeProcessors`, also when it runs only the per-product ones. `productMetadata(context, product)` (`processor-utils.ts`)
reads the file and falls back to the blueprint metadata.

## Demo orders

`order-prices.ts` and `order-payload.ts` are pure functions without API calls:

- `calculateOrderPrices()` mirrors Shopware's cart (gross and net, several tax rates, promotion,
  shipping), because the administration recalculates an order when it is saved. Free shipping is a
  second delivery with negative costs plus a promotion line of 0, as in Shopware.
- `buildOrderPayload(order, options)` returns the `_action/sync` row. Everything from the shop comes
  in as `OrderReferences`. All row IDs derive from the order ID. It throws when the customer or a
  product is missing, so the caller can skip that order.

`order-references.ts` looks up everything in bulk, for all missing orders at once. Variants are
found by group and option names (`variantOptionsAt()`). When a group has another name in the shop,
the option names alone decide, if they fit exactly one variant. Each order picks one of the
SalesChannel's active payment and shipping methods, seeded by the order ID.

`order-processor.ts` (`orders`):

- **Existing orders are never sent again.** A second write would lower the stock twice, and a
  `stateId` on an existing order rejects the whole sync.
- **Missing references:** orders whose customer or product is not in the SalesChannel are skipped
  and counted in one warning. The demo logins exist once per shop, so their orders are skipped in
  every store after the first.
- **Customer totals:** the first new completed order per customer is inserted as "in progress" and
  completed with `_action/order/{id}/state/complete`, so Shopware counts the customer's orders.
- **Interrupted runs:** a planned completed order that exists is completed only when it is still
  "in progress", has no `updatedAt`, and has no state history for the order, its deliveries or its
  transactions. Anything else means somebody worked on it, so it stays as it is.
- **Changed plan:** `DEMO-` orders of this SalesChannel that are not in `blueprint.orders` are
  deleted first, which gives their stock back. `[]` deletes all of them, `undefined` none.
- **Cleanup** finds orders by SalesChannel and number prefix (or planned ID), so it works without
  a cache, and deletes them with `deleteOrders()`. It runs before the `customers` cleanup when
  both are selected. Do not clean up `customers` alone while the orders stay.

## Available Processors

| Processor        | Name               | Dependencies                                                                                                         | Has Cleanup | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CMS Homepage     | `cms-home`         | `customers`, `promotions`, `cross-selling`                                                                           | Yes         | Conditionally renders credential table, promotion codes, and Cross-Selling bullet based on `activeProcessors`. When the page exists, its hero and reference text slots are rewritten (default language) with the current counts; page ID and root category assignment stay                                                                                                                                                                                                                                                                                                                                                                                |
| CMS Text         | `cms-text`         | none                                                                                                                 | Yes         |
| CMS Images       | `cms-images`       | none                                                                                                                 | Yes         |
| CMS Video        | `cms-video`        | none                                                                                                                 | Yes         |
| CMS Text+Images  | `cms-text-images`  | none                                                                                                                 | Yes         |
| CMS Commerce     | `cms-commerce`     | `images`                                                                                                             | Yes         |
| CMS Form         | `cms-form`         | none                                                                                                                 | Yes         |
| CMS Footer Pages | `cms-footer-pages` | none                                                                                                                 | Yes         |
| CMS Testing      | `cms-testing`      | all `cms-*`, demo products                                                                                           | Yes         | Links Simple, Variant, Digital and Media Product under Testing > Products, plus the "Price display" listing with the price display role products (stale ones are unassigned). The Media link is only expected on shops with `spatialMedia` (6.6+)                                                                                                                                                                                                                                                                                                                                                                                                         |
| Cross-Selling    | `cross-selling`    | none                                                                                                                 | Yes         | One stream per category with 2+ products (`categoriesRo.id`), then one "Similar Products" entry per product. Streams of all categories, then all entries, are written with `syncInChunks`; existing streams are read over all pages. Streams of deleted categories (`cross-sell-<categoryId>` whose category is gone) are deleted before creating and on cleanup, which also deletes the streams of the store's categories when the entries are already gone (core cleanup cascades them): Shopware's ProductStreamUpdater searches every stream per indexed batch                                                                                        |
| Customers        | `customers`        | none                                                                                                                 | Yes         | B2B demo accounts are business accounts (`accountType`, `company`, `vatIds`, address company). Existing private demo accounts are upgraded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Digital Product  | `digital-product`  | none                                                                                                                 | Yes         |
| Images           | `images`           | none                                                                                                                 | Yes         | Product media get `alt`/`title`; cover becomes `openGraphMediaId` when `productOpenGraph` is supported (6.7.10). Linked media without a file (failed upload) get their file re-uploaded on the next run. Products with `metadata.imageSourceId` (`blueprint scale` copies) upload nothing: the source's media are linked to them in sync batches of 250 (`shared-product-images.ts`). Category banners are reused: the media ID is derived from the category and a hash of the cached image, so an unchanged banner causes no writes and a regenerated one (`image fix --type=category`) replaces the old media (deleted when no other category shows it) |
| Media Product    | `media-product`    | none                                                                                                                 | Yes         | Shared "Media Showcase" product (deterministic IDs) with GLB models (`spatialMedia`, 6.6.0) and MP4 videos (`productVideo`, 6.6.1) from `src/fixtures/media/`. Skipped before 6.6. Cleanup removes only the visibility                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Manufacturers    | `manufacturers`    | none                                                                                                                 | Yes         | Shopware is the source of truth: existing manufacturers are matched by name, the cache is rewritten with their IDs (cached IDs can be stale). The product assignment sync retries deadlocks (`syncWithRetry`)                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Orders           | `orders`           | `customers`, `variants`, `promotions`                                                                                | Yes         | Uploads `blueprint.orders`, see [Demo orders](#demo-orders)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Promotions       | `promotions`       | none                                                                                                                 | Yes         |
| Reviews          | `reviews`          | none                                                                                                                 | Yes         | Review _i_ goes to SalesChannel language _i % n_ (translated text when cached). Stable IDs, so re-runs upsert; products with legacy random-ID reviews are skipped with a cleanup hint. One bulk lookup of existing reviews, then `syncInChunks` (250 rows per sync)                                                                                                                                                                                                                                                                                                                                                                                       |
| Translations     | `translations`     | `manufacturers`, `variants`, `cms-testing`, `cms-home`, `cms-footer-pages`, `images`, `variant-images`, `promotions` | No          | Writes `translations/{locale}.json` as entity translations (products, categories, properties, manufacturers, CMS + home slots, promotions, units, footer categories, media alt texts). No AI                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Theme            | `theme`            | none                                                                                                                 | Yes         |
| Variants         | `variants`         | `manufacturers`                                                                                                      | Yes         | Sets `variantListingConfig` per parent after the variants exist (`variant-listing.ts`): `displayParent` for the `variant-parent-price` role, `mainVariantId` (most expensive variant) for `variant-cheapest-price`, null for the rest. Existing variants are loaded in one bulk search, then stale deletes, configurator settings, variants and visibilities are written with `syncInChunks`; a product in a failed chunk is left out of the later steps. A failed variant check creates nothing (it would add a second set)                                                                                                                              |
| Variant Images   | `variant-images`   | `variants`, `images`                                                                                                 | Yes         | Uploads cached colour images (`{id}-{view}--{shade}`, from `blueprint hydrate --only=variant-images`) and gives each colour variant its own gallery + cover. Missing views use the parent image; the default colour keeps inheriting. Sets the variant's `Color family` when the parent has it. Deterministic media IDs, files are uploaded once. Scale copies use the colour images of their source product, also in later slices that hold only copies. Galleries and covers of all products are collected first and written with `syncInChunks` (gallery rows before covers)                                                                           |

## Cleanup Implementation

All processors should implement cleanup with SalesChannel scoping:

```typescript
async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
    // Step 1: Get products in THIS SalesChannel only
    const products = await context.api.searchEntities("product", [
        { type: "equals", field: "visibilities.salesChannelId", value: context.salesChannelId }
    ]);

    // Step 2: Find related entities
    const productIds = products.map(p => p.id);

    // Step 3: Delete only entities for those products
    // ... cleanup logic

    return { name: this.name, deleted: count, errors: [], durationMs: 0 };
}
```

### Cleanup Order

`cleanupProcessors()` cleans dependents before the processors they depend on (`dependsOn` among the
selected processors), so a cleanup can still find the entities of its dependencies. Unrelated
processors keep the order of the selection. A processor that needs another one's entities during
cleanup must list it in `dependsOn`.

### Critical: SalesChannel Scoping

All cleanup queries MUST filter by SalesChannel to avoid deleting entities from other SalesChannels.

### Critical: Shared Media Files

Stores can share image files. Shopware does not refuse to delete a file that is in use: it deletes
every `product_media` row of the file with it, also those of other SalesChannels. Remove the own
links first, then delete only what `findMediaWithoutProducts()` (`src/shopware/api-helpers.ts`) returns.

## Shopware Version Gating

Use `context.shopware.supports("<feature>")` to leave out fields or entities an older shop
rejects. Features and their first supporting version live in `src/fixtures/shopware-features.ts`.
Never drop data from the blueprint; only skip it in the payload. In tests, pass
`shopware: ShopwareCapabilities.fromVersion("6.6.10.0")` to `createTestContext()`
(default: `TEST_SHOPWARE_VERSION`, 6.7.16.0).

## Conditional Rendering with `activeProcessors`

The `HomeProcessor` and similar processors can conditionally render content based on which processors are actually running. Use `context.options.activeProcessors` to gate optional features:

```typescript
// Only show "Create an account" section when customers processor is active
const showCustomers = context.options.activeProcessors?.includes("customers") ?? true;
if (showCustomers) {
    html += `<p>Create an account for faster checkout.</p>`;
}
```

The `runProcessors()` function populates `context.options.activeProcessors` automatically with the full list of selected processor names before execution.

The `HomeProcessor` checks all three related processors (`customers`, `promotions`, `cross-selling`) and gates each feature section independently. The `HomeFeatures` interface used by `buildHeroText`/`buildReferenceText`/`buildFeaturesHtml` has:

```typescript
interface HomeFeatures {
    includeCredentials: boolean; // customers processor active
    includePromotions: boolean; // promotions processor active
    includeCrossSelling: boolean; // cross-selling processor active
}
```

## Adding a New Processor

1. Create `src/post-processors/my-processor.ts`:

```typescript
import type { PostProcessor, PostProcessorContext, PostProcessorResult } from "./index.js";

class MyProcessorImpl implements PostProcessor {
    readonly name = "my-processor";
    readonly description = "Does something";
    readonly dependsOn: string[] = []; // Add dependencies if needed

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        // Implementation
    }

    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        // Cleanup implementation (recommended)
    }
}

export const MyProcessor = new MyProcessorImpl();
```

2. Register in `src/post-processors/index.ts`:

```typescript
import { MyProcessor } from "./my-processor.js";
registry.register(MyProcessor);
export { MyProcessor } from "./my-processor.js";
```

3. Add tests in `tests/unit/post-processors/my-processor.test.ts`

## Shared Utilities

### Currency resolution

Processors that need a currency ID for product prices should use `context.api.getDefaultCurrencyId()` directly. This resolves the system base currency (`factor = 1`), falling back to EUR by ISO code -- the same currency used by `ShopwareHydrator` for parent product prices.

```typescript
const currencyId = await context.api.getDefaultCurrencyId();
```

> Product prices must be in the system base currency or Shopware rejects the sync with "No price for default currency defined".

Used by `variant-processor` and `digital-product-processor`.

### Request helpers (`apiPost`, `apiPatch`)

`apiPost`/`apiPatch` from `utils/shopware-request.ts` wrap `context.api.post`/`patch` and
return a `Response`. Many processors use them (images, theme, CMS, reviews, variants, ...).
They still go through `context.api`.

### Sync with deadlock retry (`processor-utils.ts`)

Parallel processors write the same tables, so MySQL deadlocks happen. `syncWithRetry(context,
label, operations)` posts `_action/sync` and retries transient errors (deadlock, SQLSTATE 40001,
savepoint, lock wait timeout) with backoff (3 attempts, 500 ms doubled per retry). It never throws and returns `{ ok, status,
errorText }`. Used by the image, manufacturer and variant processors.

`syncInChunks(context, operationName, entity, action, rows)` writes many rows in syncs of
`SYNC_CHUNK_SIZE` (250), one after another, each through `syncWithRetry`. A failed chunk is an
error message (`rows 251-500 of 1200`), the other chunks are still written. Use it instead of
one sync per product: at 10k products the request overhead alone is ~70 ms × 10k.

Both take `skipFlows: true` in their options (`syncInChunks(..., { chunkSize, skipFlows })`), which sends
`sw-skip-trigger-flow: 1`. Use it for customers and orders: Shopware starts a flow (and its mails) for every
customer written over the Admin API. `api.post(endpoint, body, { skipFlows: true })` does the same for
other actions, such as order state transitions. It is off by default.

### Demo tags (`demo-tags.ts`)

Shared by processors that tag customers or orders.

- `ensureDemoTags(context, names)` returns name → tag ID. A tag of the shop with the same name is
  reused, missing ones are created with a deterministic ID (`demoTagId(name)`).
- `deleteUnusedDemoTags(context, names, { entity, ids })` deletes only tags with one of our IDs that
  nothing else has (products, media, categories, customers, orders, shipping methods, newsletter
  recipients, landing pages, rules). `ids` are the customers or orders this cleanup removes; they
  do not count as users. In a dry run it only counts.

### Demo customers (`customer-processor.ts`, `planned-customers.ts`)

`customers` creates the demo logins from `src/fixtures/demo-customers.ts` and the planned customers of
`blueprint.customers`. Existing planned customers are skipped, not overwritten.

- Customer numbers are `DEMO-{STORE}-{1001 + index}`, outside the shop's number range.
- `createdAt` and `firstLogin` are the sign-up date (`resolveSignUpDate`), `lastLogin` is a seeded date since
  then. Guests get no `lastLogin` and no password.
- Accounts whose email another account of the shop already uses are left out with a warning. Shopware
  6.7+ rejects the whole sync request for one of them. Orders of these customers are skipped.
- The password is hashed once locally (bcrypt, `$2y$`), so Shopware does not hash it per customer.
- Cleanup deletes customers of this SalesChannel that have a demo login email, our number prefix or a
  planned ID, so it works without a cached blueprint. Other customers stay, and the B2B group stays
  while one of them is in it.

## Using API Helpers

Processors should use `context.api` for Shopware operations:

```typescript
// Search entities
const products = await context.api.searchEntities("product", filters, { limit: 100 });

// Sync (create/update)
await context.api.syncEntities({
    operation: { entity: "product", action: "upsert", payload: [...] }
});

// Delete
await context.api.deleteEntities("product_review", reviewIds);

// Generate UUID
import { generateUUID } from "../utils/index.js";
const id = generateUUID();
```

## Testing

Each processor should have comprehensive tests:

```typescript
describe("MyProcessor", () => {
    describe("metadata", () => {
        test("has correct name", () => { ... });
        test("has description", () => { ... });
        test("has dependencies", () => { ... });
    });

    describe("process - dry run mode", () => {
        test("logs actions without making API calls", async () => { ... });
    });

    describe("cleanup", () => {
        test("filters by SalesChannel", async () => { ... });
        test("deletes related entities", async () => { ... });
    });
});
```
