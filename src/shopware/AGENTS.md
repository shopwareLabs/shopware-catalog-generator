# Shopware Module Documentation

Internal documentation for AI agents working on the shopware module.

## Overview

The shopware module handles all API interactions with Shopware 6:

- Authentication (client credentials or user/password)
- Entity creation (products, categories, SalesChannels)
- Export/sync of existing data
- Cleanup operations

## Module Hierarchy

```
ShopwareClient (auth, base API)
 ├── ShopwareHydrator (create operations, SalesChannels, category trees)
 │    └── DataHydrator (adds ShopwareCleanup + ShopwareExporter via composition)
 ├── ShopwareExporter (export/sync existing data)
 └── ShopwareCleanup (delete operations, SalesChannel-centric)
```

## Official API Client

We use the official `@shopware/api-client` package wrapped in helper classes:

### admin-client.ts

Thin wrapper around `createAdminAPIClient`:

```typescript
import { createShopwareAdminClient, createAdminClientFromEnv } from "./admin-client.js";

const client = createShopwareAdminClient({
    baseURL: "http://localhost:8000",
    clientId: "SWIA...",
    clientSecret: "xxx",
});
```

### api-helpers.ts

Convenience methods wrapping the official client:

```typescript
import { ShopwareApiHelpers, createApiHelpers } from "./api-helpers.js";

const api = createApiHelpers(client, baseURL, getAccessToken);

// Search
const products = await api.searchEntities("product", filters, { limit: 100 });

// Sync
await api.syncEntities({ operation: { entity: "product", action: "upsert", payload: [...] }});

// Without flows and their mails (sw-skip-trigger-flow: 1), per call, for syncs and other POST actions
await api.syncEntities(operations, { skipFlows: true });
await api.post(`_action/order/${id}/state/process`, body, { skipFlows: true });

// Delete
await api.deleteEntities("product_review", ids);

// Utilities
import { generateUUID } from "../utils/index.js";
const id = generateUUID();
const currencyId = await api.getCurrencyId("EUR");    // By ISO code
const defaultId = await api.getDefaultCurrencyId();    // System base currency (factor=1), fallback EUR
```

## Key Classes

### ShopwareClient

Base client with authentication:

```typescript
const client = new ShopwareClient();
await client.authenticateWithClientCredentials(url, clientId, clientSecret);
const token = await client.getAccessToken();
```

**Storefront sales channel lookup** uses a two-step fallback:

1. Try exact name match (e.g., "Storefront")
2. If not found, search by Storefront type ID (`ShopwareClient.STOREFRONT_TYPE_ID`)

This ensures generation works even if the default Storefront was renamed or if the Shopware instance uses a different language.

**Property groups:** `searchAllPropertyGroups()` pages through all property groups (100 per
page, sorted by ID, options sorted by position). A single page missed groups on shops with
many of them, and an unmatched name then created a duplicate group.

**Failed property group sync:** Shopware 6.5 and 6.6 can answer 500 although the data was written:
clearing the cache of every product with a changed option exceeds the memory limit of large shops.
After a failed sync the groups are read back. Saved groups only log a warning, anything else throws
(`hydrateEnvWithPropertyGroups`, and `syncPropertyGroup` in the variant processor).

### ShopwareHydrator

Create entities in Shopware:

```typescript
const hydrator = new ShopwareHydrator();
await hydrator.createSalesChannel({ name: "furniture", ... });
await hydrator.createCategoryTree(categories, rootId, salesChannelId);
await hydrator.hydrateEnvWithProducts(products, category, salesChannelName);
```

**Product payload** includes: sale/list prices, `markAsTopseller`, `releaseDate` (for "New" badge), `shippingFree`, `weight`/`width`/`height`/`length`, `ean`, `manufacturerNumber`, `minPurchase`/`maxPurchase`/`purchaseSteps`, `metaTitle`/`metaDescription`, and `deliveryTimeId`.

Catalog fields added on top (all optional, old blueprints still upload):

| Field                                                                   | Source                                                                                        | Gate                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------- |
| `price[].regulationPrice` (lowest previous price)                       | Midpoint between sale and list price, only for `salePriceStyle` `regulation-price` (or unset) | none (6.4.10+)                      |
| `unitId`, `purchaseUnit`, `referenceUnit`, `packUnit`, `packUnitPlural` | `metadata.packaging` (~15% of products)                                                       | none (6.0+)                         |
| `customFields` (`cg_*`)                                                 | `metadata.customFields`                                                                       | none, skipped if set creation fails |
| `ogTitle`, `ogDescription`                                              | `metaTitle ?? name`, `metaDescription`                                                        | `productOpenGraph` (6.7.10)         |

- Products without `metadata.packaging` are sent with the unit fields set to `null`, so pack
  units from earlier runs are removed (the price hydration can drop a pack).
- A variant parent leaves out the properties of its own variant groups (the variants inherit
  them, so "Color: Navy" would show on every variant). Those `product_property` links from
  earlier runs are deleted after the upload.
- A new property group whose products all use the same option is created with
  `filterable: false` unless the blueprint sets `filterable`. Existing groups keep their setting.
- `ensureUnits(units)` finds units by short code and creates the missing ones (a fresh shop has
  no unit rows). It returns a short code → ID map. If it fails, products upload without `unitId`.
- `ensureProductCustomFieldSet(includeInSearch)` finds the `catalog_generator` set by name or
  creates it. `includeInSearch` is only sent when `customFieldSearchable` (6.7.7) is supported.
- `descriptionTeaser` (6.7.12+) is never sent: Shopware derives it from the description on write
  and rejects it from API clients (`WriteProtected`).

**Idempotency:** `deliveryTimeId` is read from the blueprint's `deliveryTimeIndex` (set deterministically in Phase 1) so delivery times are stable across re-runs. `releaseDate` for `isNew` products is intentionally set to `new Date().toISOString()` at upload time — this keeps the "New" badge permanently visible on the storefront regardless of when the blueprint was originally generated.

**Tiered pricing null-fallback:** `getAlwaysValidRuleId()` logs a warning and returns `null` when no "Always valid" / "Always true" rule is found. Tiered prices are only attached when the rule ID is non-null (`if (hasTieredPricing && ruleId)`). This prevents accidentally binding prices to arbitrary business rules on stores with custom rule configurations.

**Typed payloads:** The product sync payload is built using `ProductSyncPayload`, `PricePayload`, and `TieredPricePayload` types from `src/types/shopware.ts` instead of `Record<string, unknown>`. This provides compiler validation of required fields and prevents silent payload mismatches.

**Category ordering**: Categories use `afterCategoryId` to preserve blueprint order. The Testing category is always created last so it appears at the end of the navigation.

**Hidden empty categories:** the upload (`sync.ts`) sends categories without products in or
below them with `visible: false` (`hideEmptyCategories()` in `utils/category-tree.ts`), so they
do not show up in the navigation. The number of hidden categories is logged.

**Media folder "Property Images":** `getOrCreateMediaFolder()` creates it below the product media
folder, so it inherits that configuration (thumbnail sizes). Older versions stored the ID of the
`media_default_folder` row as `configurationId`, and Shopware made no thumbnails; such a folder is
repaired on the next upload. Its existing images need `bin/console media:generate-thumbnails`.

**Multi-domain SalesChannels**: `createSalesChannel()` creates the English domain plus one domain
per extra locale (`DEFAULT_DOMAIN_LOCALES`, currently `de-DE`, plus the requested `locales`):

| Domain                   | Language                     | Currency                             |
| ------------------------ | ---------------------------- | ------------------------------------ |
| `{name}.{host}`          | English (Storefront default) | USD                                  |
| `{name}-{suffix}.{host}` | Extra locale (e.g. `de-DE`)  | From `fixtures/locale-currencies.ts` |

A locale domain is skipped with a warning if its language or snippet set is not installed in
Shopware. USD and the locale currencies fall back to the Storefront's default currency if not
found. The lookups per locale run in parallel via `getLanguageId()`, `getSnippetSetId()` and
`getCurrencyId()`.

**Tax (`tax.ts`):** products get the shop's default tax (setting `core.tax.defaultTaxRate`, else the
tax with the lowest position), and net prices are calculated from its rate. Never pick a tax by
search order: shops also have reduced and 0% taxes. Demo orders use the rate of the shipping
country when the tax has a rule for the whole country, like Shopware's cart. Rules for zip codes
and states are ignored.

**Payment methods, shipping methods and countries** (`checkout-assignments.ts`): a new SalesChannel
gets every usable one that exists and is active in the shop. Nothing is created, and the defaults
(`paymentMethodId`, `shippingMethodId`, `countryId`) still come from the Storefront.

| Assigned         | Which                                                                            |
| ---------------- | -------------------------------------------------------------------------------- |
| Payment methods  | Active, with a core payment handler. Not direct debit, not plugin or app methods |
| Shipping methods | All active ones (their availability rules still apply at checkout)               |
| Countries        | US, DE, AT, CH, FR, NL, GB (active ones) plus the default country                |

Direct debit is left out because it is deprecated and collects no bank data; plugin and app methods
because they usually need an account. `ensureCheckoutAssignments(salesChannelId)` adds what an existing
SalesChannel is missing and never removes anything. It only touches SalesChannels whose navigation
category is named "{Name} Demo-Store" (`isGeneratedSalesChannel`), the root category the generator
creates. After renaming that category or the SalesChannel, the store is left alone.

**Imperial English domain:** with `imperialEnglishDomain: true` (callers pass `supports("measurementUnits")`, 6.7.1+) the English domain gets `measurementUnits: { system: "imperial", units: { length: "in", weight: "lb" } }`. The other domains stay metric.

### ShopwareCleanup

Delete entities (SalesChannel-centric):

```typescript
const cleanup = new ShopwareCleanup();
// Before anything is deleted: the groups are found through the store's products
const propertyGroupIds = await cleanup.findStorePropertyGroupIds("furniture");
await cleanup.cleanupSalesChannel("furniture", { propertyGroupIds, deleteSalesChannel: true });
```

Property groups are shared by all stores of a shop. `cleanupSalesChannel` only deletes the given
groups that no product uses any more after the store's products are gone.

**Page, banner and theme images (`store-media.ts`):** `findStoreMediaIds()` collects the store's
files by file name (`cms-<store>-<key>`, `<store>-logo|favicon|share`), by banner media ID from the
cache, and from its categories. `deleteUnusedMedia()` deletes those without any usage: 16 media
associations plus the JSON fields that hold media IDs without a foreign key (`cms_slot.config`,
`slotConfig` of categories, landing pages and products, theme settings). A new place that stores
media IDs must be added there. A usage search without a result list throws, nothing is deleted.

**Orders (`order-deletion.ts`):** `deleteOrders(api, orderIds, { dryRun })` deletes orders with
what Shopware leaves behind: documents (storno and credit notes first, they reference the invoice),
their files (kept by 6.6, private media no search finds), the order versions and the state history.
All without flows. When a step fails, the orders of that chunk (100) stay and the error names the
media or version IDs no later run can find. Versions come from documents and from opening an order
in the administration ("Draft ..."). The second kind is found in `version_commit_data`, which
Shopware empties after 30 days, so older drafts stay. `planOrderBatches()` (`order-batches.ts`)
keeps all orders of a customer in one request, apart from customers who keep completed orders:
otherwise 6.6 and 6.8 leave the order count and turnover of the others unchanged.

**Deleting a SalesChannel (`store-dependents.ts`):** Shopware refuses it while the SalesChannel has
orders, customers, newsletter recipients or reviews. `deleteStoreDependents()` deletes all of them,
found by `salesChannelId` only, also the ones added by hand. The cleanup service calls it only with
`deleteSalesChannel`, before the core cleanup, and stops when something stays. A product feed that
uses a domain of the store also blocks it; it belongs to another SalesChannel and is not deleted.

**Already deleted stores (`store-leftovers.ts`):** the processor cleanups need the SalesChannel.
When it is gone, `deleteStoreLeftovers()` deletes landing pages and layouts named `... [<store>]`
and the theme `<Store> Theme`, each only when nothing uses it.

Note: Manufacturer cleanup is now handled by ManufacturerProcessor.

### ShopwareExporter

Export existing data:

```typescript
const exporter = new ShopwareExporter();
const result = await exporter.exportSalesChannel(salesChannel);
// Returns: { categories, products, propertyGroups, validation }
```

### DataHydrator

Combined class for backwards compatibility:

```typescript
const hydrator = new DataHydrator();
// Has methods from all above classes
```

### Indexing after an import (indexing.ts)

`reindexShop(api)` reads the indexer names from `GET _action/cache_info` (registry order) and
runs them with `POST _action/indexing/{name}` `{ offset }` until `finish: true`. Send back the
inner `response.offset.offset`: the controller wraps the posted value in `['offset' => value]`,
and the whole object makes the indexer repeat its first batch forever. `runProcessors()` calls
it after processor syncs sent `indexing-behavior: disable-indexing`
(`api.setSyncIndexing(DISABLE_INDEXING)`, only `_action/sync` requests get the header).
Measured on 6.6 with 30k products: 254 s, product.indexer 226 s of it.

An iterate call that loses its connection (ECONNRESET, ECONNREFUSED) is sent again with the
same offset for about a minute (2+4+8+16+32 s), which only repeats one batch. A restarted proxy
(sw-dev recreates its Caddy container whenever a lane starts) otherwise ended a 100k reindex
after 17 minutes. Long indexers log a line every `INDEXING_PROGRESS_EVERY` (1,000) batches.

**Order:** `product_stream.indexer` runs before `product.indexer`. The product indexer writes
`product_stream_mapping` only for streams whose `api_filter` is built, and Shopware registers the
two the other way round, so the streams of a first import would get no mappings. On 6.5
`product.indexer` runs twice, because it maps streams before it builds the category tree.
`reindex_in_lane` in `test-e2e.sh` does the same.

**6.5:** its `cache_info` has no `indexers` field, so `listIndexers()` returns `FALLBACK_INDEXERS`
(6.5's registry). The indexing route itself works the same and answers `finish: true` for an
unknown name.

**Skipped and failing indexers:** `SKIPPED_INDEXERS` leaves out `media.indexer`. It only rebuilds
`media.thumbnails_ro` from thumbnail rows, which the generator never writes, and Shopware's
`ThumbnailService` calls it itself after creating thumbnails. Its cache invalidation loads every
product that uses a media, which exceeded 512 MB PHP memory at 1.49M product rows with shared
images. To repair thumbnails by hand: `bin/console dal:refresh:index --only=media.indexer`. A
failing indexer does not stop the later ones; `reindexShop()` throws at the end with every failed
name. A lost connection (after its retries) stops the run at once.

**Parallel ranges:** the indexers in `RANGED_INDEXERS` (`product.indexer`) iterate with
LastIdQuery on `auto_increment` (50 rows per batch, the offset is the last `auto_increment`
done), so a loop can start at any number. `runIndexerInRanges()` splits the rows into
`PRODUCT_INDEX_RANGES` (4) ranges of equal row count and runs them in parallel: an exact count
(admin search, `total-count-mode` 1), then `product.autoIncrement` of row k*total/4 for k = 1..3
(sort ASC, `limit` 1, `page` k*total/4; `Field` makes every field `ApiAware` for the admin API).
Equal parts of the `autoIncrement` span are uneven after deletes (lane 66: one range had 108k
rows, the others 450-465k). Range k starts after its start offset (the first at 0) and stops
when the returned offset reaches the next range's start; the last runs until `finish: true`.
Each finished range logs its batches and seconds. Below `MIN_ROWS_FOR_RANGES` (2,000 rows) it
uses one loop. When the count or a boundary is unusable it warns and splits the span
`[min-1, max]` equally, and uses one loop when that is unknown too. A failing range stops the
others before their next call and fails the reindex. Measured on 6.6 with 750k product rows:
one loop 142 products/s, 4 ranges 461/s, no deadlocks.

### Storefront domain checks (storefront-check.ts)

Pure functions used by the E2E verifier to confirm every SalesChannel domain answers with HTTP 200.
`fetchFn` and `timeoutMs` are injectable so the logic is unit-tested without a running shop.

```typescript
import { collectDomainUrls, verifyStorefrontDomains } from "./storefront-check.js";

const urls = collectDomainUrls(domainSearchResult.data); // drops missing/empty urls
const { checks, errors } = await verifyStorefrontDomains(urls); // sequential, one error per failing domain
// errors: ["SalesChannel has no domains"] when urls is empty
```

`getSalesChannelDomainUrls(api, salesChannelId)` reads the domain URLs from Shopware (empty list
on error). The `generate` summary prints them, since the blueprint's `salesChannel.baseUrl`
is a `localhost:8000` placeholder from blueprint creation and wrong on lanes or https shops.

### Languages and translation payloads (languages.ts, translation-payload.ts)

`getShopLanguages(api, salesChannelId)` reads the system language and the SalesChannel
languages (with locale codes). `planLanguageContent(languages, translations)` matches each
language to its content: the English source for English locales, the cached translation file
for others, nothing when no file exists. `buildTranslationOperations()` turns that plan into
`_action/sync` operations of the form `{ id, translations: { <languageId>: fields } }` for
products, categories, property groups/options, manufacturers and CMS slots
(slot key `"<sectionIndex>.<blockPosition>.<slot>"`). Only entities that already exist are
updated, so the IDs must be the ones in Shopware (see the manufacturer processor).

### Version detection (version.ts)

`detectShopwareCapabilities(api)` reads `/_info/version` and the active feature flags
(`/_action/feature-flag`, 6.6+) once per run. It never throws: an unreadable version yields
capabilities where every version check passes. The result is passed to post-processors as
`context.shopware`; the upload code receives it once a feature needs it.

```typescript
const shopware = await detectShopwareCapabilities(deps.apiHelpers);
shopware.describe(); // "6.7.16.0" or "6.7 dev build (6.7.9999999.9999999-dev), flags: v6.8.0.0"
shopware.supports("productType"); // feature from src/fixtures/shopware-features.ts
shopware.isAtLeast("6.7.1.0");
shopware.isFlagActive("v6.8.0.0");

// Tests: build capabilities for a fake shop
ShopwareCapabilities.fromVersion("6.6.10.0");
```

## Cleanup SSOT

Each module/processor is the Single Source of Truth for entities it creates:

| Entity Type                           | Owner                  |
| ------------------------------------- | ---------------------- |
| Products, Categories, Property Groups | ShopwareCleanup        |
| SalesChannel                          | ShopwareCleanup        |
| CMS pages, Landing pages              | CMS Processor          |
| Product media, Category media         | Image Processor        |
| Manufacturers                         | Manufacturer Processor |
| Reviews                               | Review Processor       |
| Variants                              | Variant Processor      |

## Adding New Operations

1. Add method to appropriate file:
    - `hydrator.ts` for create operations
    - `cleanup.ts` for delete operations
    - `export.ts` for read operations

2. If new type needed, add to `types/shopware.ts`

3. Export from `types/index.ts`

## Export/Sync from Shopware

When a SalesChannel already exists, data is synced before generation:

```typescript
const exported = await hydrator.exportSalesChannel(existingSalesChannel);
// Returns: { categories, products, propertyGroups, productCount, validation }
```

Validation stats track data quality:

- `categoriesWithoutDescription` - Placeholder added
- `productsWithoutDescription` - Placeholder added
- `productsWithDefaultPrice` - Default €29.99
