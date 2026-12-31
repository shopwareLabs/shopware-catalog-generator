# Blueprint Module Documentation

Internal documentation for AI agents working on the blueprint module.

## Overview

The blueprint module implements Phases 1 and 2 of the 3-phase pipeline:

- **Phase 1 (Generator):** Create a complete structure without AI calls (~100ms)
- **Phase 2 (Hydrator):** Fill the structure with AI-generated content (parallel)

## Module Structure

```
blueprint/
├── generator.ts          # BlueprintGenerator - Phase 1 (no AI)
├── hydrator.ts           # BlueprintHydrator - Phase 2 orchestrator
├── fix-placeholders.ts   # Fix incomplete hydration (placeholder names)
├── variant-resolver.ts   # Variant configuration resolution via cache + AI
├── variant-settings.ts   # Variant settings (resolve, assign, pick, cap, re-pick) - no AI
├── cost-estimator.ts     # Hydration + translation cost forecast (no AI): tokens, images, USD
├── color-system.ts       # Colour system (no AI): normalise shades, "Color" + "Color family" groups
├── property-synonyms.ts  # Merge synonym property groups before upload (keeps multi-value groups), find single-option groups (no AI)
├── price-display.ts      # applyPriceDisplay: one product per product box price line, sale style split (no AI)
├── admin-demo-data.ts    # applyAdminDemoData: demo customers + orders for the administration (no AI)
├── customers.ts          # planCustomers, resolveSignUpDate (seeded per store)
├── orders.ts             # planOrders, resolveOrderDate (dates relative to the upload)
├── order-stock.ts        # Line items within the stock, variantOptionsAt
├── scale.ts              # scaleCatalog: copy a hydrated seed to N products for load tests (no AI)
├── index.ts              # Re-exports
└── hydrators/            # Specialized hydration modules
    ├── category.ts       # Category names/descriptions via AI
    ├── product.ts        # Product content via AI (parallel branches)
    ├── cms.ts            # CMS blueprint generation and AI text hydration
    ├── image.ts          # Product/category/CMS/theme image pre-generation + trimAndResize
    ├── variant-images.ts # hydrateVariantImages: recolour parent images per colour variant (editImage)
    ├── theme.ts          # AI brand color generation (primary + secondary)
    ├── color-shades.ts   # hydrateColorShades: AI hex + family for unknown shade names (store context)
    ├── translation.ts    # translateCatalog: native-sounding translation per locale, reuses unchanged entries by source hash
    ├── prices.ts         # hydratePrices: AI price range per product, seeded roll, fixes random pack units
    ├── packaging.ts      # hydratePackaging: packs for fitting products until MIN_PACKED_PRODUCTS (one AI call)
    ├── names.ts          # hydrateProductNames: variant values out of parent names, unique names
    ├── manufacturers.ts  # hydrateManufacturers: fictional brands per top-level category (one AI call)
    └── index.ts          # Re-exports
```

## Key Classes

### BlueprintGenerator

Creates the complete structure instantly without AI:

- 3 top-level categories (configurable via `BlueprintConfig`)
- 3 levels deep with 3-5 subcategories per level
- ~30 products per top-level branch (90 total default)
- Random metadata: prices, review counts, variant flags, image views
- Packaging (~15% of products, `PACKAGING_OPTIONS`) and custom field values (`cg_featured` always true for topsellers, `cg_launch_year`, `cg_internal_note`)
- Cross-category assignments for realistic distribution
- Storefront flags: `isTopseller` (~10%), `isNew` (~15%), `isShippingFree` (~8%)
- Physical attributes: `weight` (0.1-25kg), `width`/`height`/`length` (mm)
- Product identifiers: **collision-resistant EAN-13** (generated via `generateNumericHash` for 12 unique digits + check digit), manufacturer number
- Purchase constraints: `minPurchase`/`purchaseSteps` (~5%), `maxPurchase` (~10%)
- **No `releaseDate` in blueprint** — `isNew` products do not store a date in the blueprint. Phase 3 (`hydrateEnvWithProductsDirect`) sets `releaseDate = new Date().toISOString()` at upload time so the "New" badge is always fresh on the storefront and never ages out
- **Deterministic `deliveryTimeIndex`** — round-robin across `DELIVERY_TIME_SLOTS` by product index, ensuring idempotent Phase 3 uploads

```typescript
const generator = new BlueprintGenerator({ totalProducts: 90 });
const blueprint = generator.generateBlueprint("music", "Musical instruments");
// Output: blueprint.json (no AI calls, instant)
```

### BlueprintHydrator

Orchestrates AI hydration of the blueprint:

1. **Categories + Brand Colors:** Names/descriptions via `hydrateCategories()`, colors via `hydrateBrandColors()` (parallel)
2. **Products:** Names, descriptions, properties via `ProductHydrator`
3. **Variants:** Property group resolution via `VariantResolver`
4. **CMS:** Text content via `hydrateCmsBlueprint()`
5. **Images:** Product, category, CMS, and theme images via `hydrateProductImages()` / `hydrateCmsImages()` / `hydrateThemeMedia()`

### Colour System

Colours live on two levels:

| Group          | Options                                | `filterable` | Used for                       |
| -------------- | -------------------------------------- | ------------ | ------------------------------ |
| `Color`        | Shades ("Navy", "Dusty Rose", ...)     | `false`      | Product page, variant options  |
| `Color family` | 16 families (Blue, Red, Multicolor...) | `true`       | Listing filter (stable, short) |

After product hydration, `buildPropertyGroups()` (`services/blueprint-service.ts`) runs:

1. `normalizeProductColors()` — "Colour" → "Color", "navy blue" → "Navy", "3 colours" → "Multicolor"
2. `hydrateColorShades()` — one AI call per 50 unknown shade names, with the store context, returns
   hex + family. Results are saved per store in `color-shades.json` and reused, so re-runs make no
   AI call. On AI failure the no-AI estimate is used.
3. `PropertyCollector` builds the property groups
4. `applyColorSystem()` — hex + family on every shade, hides `Color` from the filter, adds the
   `Color family` group and gives every product the families of its shades (and colour variants)

`applyColorSystem()` is idempotent and needs no AI, so `generate` and the server also apply it to
older hydrated blueprints and templates (unknown shades are estimated). Family names have fixed
translations in `fixtures/color-families.ts`; shade names are translated by the AI translation pass.

**Brand color resilience:** `hydrateBrandColors()` catches all parse/schema errors and returns safe fallback colors (`#0070f3` / `#7928ca`) instead of throwing. One bad AI response cannot abort full hydration.

**Product hydration resilience:** `ProductHydrator.hydrateProducts()` uses `Promise.allSettled` so individual branch failures don't abort the entire hydration. However, if **all** branches fail (e.g., API credits exhausted), it throws an error instead of silently returning an empty product array. This prevents saving a broken 0-product blueprint to disk and keeps the pre-hydration state intact for retry.

Supports selective re-hydration modes:

- `categories` — Only update category names/descriptions
- `properties` — Only update product properties (preserves names for image stability)
- `cms` — Only hydrate CMS text blueprint
- `variants` — `hydrateVariantsOnly(blueprint, settings)`: re-pick variant options with new settings
- `variant-images` — `hydrateVariantImages()`: recolour the parent images per colour variant
- `prices` — `hydratePricesOnly()`: realistic prices via `hydratePrices()` (`hydrators/prices.ts`).
  The AI gives a price range per product (one call per 100 products), `rollPrice()` picks a shop
  price inside it (log-uniform, seeded by product ID, x.99 endings). The same call swaps or drops
  the random pack unit of packed products (`resolvePackaging()`, null = sold one by one). Full hydration runs it too
- `packaging` — `hydratePackagingOnly()` via `hydratePackaging()` (`hydrators/packaging.ts`): when
  fewer than `MIN_PACKED_PRODUCTS` simple products have a pack, one AI call picks products shops
  sell in a `PACKAGING_OPTIONS` pack and returns a price range for the whole pack. Full hydration
  runs it after the price pass
- `names` — `hydrateNamesOnly()` via `hydrateProductNames()` (`hydrators/names.ts`):
  `stripVariantValues()` drops variant values from variant parent names (no AI), then every
  product whose name is taken (`productNameKey()`: case, spaces and punctuation ignored) gets a
  new name from the AI (one call per 25). A taken proposal keeps the old name. Full hydration runs it too
- `manufacturers` — `hydrateManufacturersOnly()` via `hydrateManufacturers()`
  (`hydrators/manufacturers.ts`): one AI call per store returns fictional brands per top-level
  category. Each placeholder brand of a branch maps to one new brand, so the grouping stays, and
  the old name is replaced in the product descriptions too. A
  branch with too few unique proposals keeps its brands. Full hydration runs it too

### Variant colour images

`hydrators/variant-images.ts` runs after `hydrateProductImages` (full hydration) or alone with
`--only=variant-images`. The parent images show `variantColors[0]` (the default colour); every other
colour gets an edited copy of each parent view via `ImageProvider.editImage`:

- Cache: `product_media/{productId}-{view}--{shadeSlug}.webp` + `.json` (`shade`, `hex`, `sourceHash`)
- `planVariantImages()` splits tasks into pending, fresh and stale. A colour image is stale when the
  hash of its parent image changed; stale copies are deleted and made again
- Providers without `editImage` (Pollinations, none) are skipped with one warning, no fallback
- `VARIANT_IMAGE_VIEWS=cover` limits the pass to the first view
- `countVariantImages()` feeds the cost forecast before the colours are known (upper bound)
- Upload: the `variant-images` post-processor puts the cached copies on the colour variants
  (own gallery + cover, own `Color family`), see `src/post-processors/AGENTS.md`
- Products with `metadata.imageSourceId` (scale copies) get no tasks and are not counted: they
  use the colour images of their source product

### Demo customers and orders

`applyAdminDemoData(blueprint, { customers, orders })` (`admin-demo-data.ts`) fills
`blueprint.customers` (default 50) and `blueprint.orders` (default 300). `generate` calls it after
the variants are final, so older blueprints and templates get the data too. No AI.

- **Deterministic:** everything is seeded by the store name. IDs come from `deterministicUUID()`,
  emails are `first.last@<store>.example`, so two stores in one shop never collide.
- **Existing data stays** unless `--customers` / `--orders` ask for another amount, or an order
  points to a product, variant or customer that is gone. Then both lists are planned again.
  0 stores an empty list, which stays off. Scaled catalogs get data only for explicit amounts.
- **Buyers:** `{ type: "customer", customerId }` or `{ type: "demo-login", email }`. The demo logins
  (`DEMO_CUSTOMERS`) have random IDs in Shopware, so look them up by email. A guest has exactly
  one order; guests without one become normal accounts.
- **Dates are relative:** `daysAgo` and `minuteOfDay`, resolved at upload with
  `resolveOrderDate(order, now)` and `resolveSignUpDate(customer, now)`. An order is never in the
  future and never older than its customer.
- **States** come from `ORDER_STATE_COMBINATIONS` with a weight per order age. Cancelled orders have
  no promotion code, because Shopware counts them as redemptions.
  A fixed discount (SAVE15) only goes to orders worth at least three times its amount.
- **Order IDs** are a hash of the order's content (variants by their option names), not of its
  position. The upload skips existing orders, so other content must never reuse an ID. Stored
  orders keep their ID.
- **Stock:** orders use at most half of a product's stock and 5 units per variant; cancelled
  orders do not count. With too little stock there are fewer orders than requested.
- **Variants:** `variantIndex` counts through the variant groups (last group fastest).
  `variantOptionsAt(product, variantIndex, maxVariants)` returns the option names.

### Scale (load-test catalogs)

`scale.ts` has `scaleCatalog(seed, { name, products })`, a pure function used by
`blueprint scale` (`src/services/scale-service.ts`). It copies a hydrated seed until the
catalog has `products` products:

- One category tree: the seed's, with IDs `deterministicUUID("scale:{name}:category:{seedId}:0")`
  and its banners. Every copy goes into the categories of its seed product, so the navigation
  keeps the seed's size and listings get deeper (an earlier version copied the tree per copy:
  336 top-level menu entries at 10k products, unusable).
- Product IDs: `deterministicUUID("scale:{name}:product:{seedId}:{k}")`. Copy 0 keeps the seed
  name and price. Later copies get a model code (`scaledProductName`: "{seed name} KV-4821",
  brand initials + a number unique per copy, seeded), a seeded price within
  ±20%, a manufacturer number with `-{k}`, meta title and description derived from the new name,
  no `priceDisplay` role, and `metadata.imageSourceId` = the copy-0 product.
- Later copies keep the seed's `reviewCount` only in a seeded long tail (`COPY_REVIEW_SHARE`,
  10%, `copyReviewCount`); the rest get 0. Most products of a real store have no reviews.
- Every product gets a new EAN-13 (`generateEan13` from `generator.ts`).
- Property groups, brand colours and variant settings come from the seed.
- The returned blueprint holds only copy 0 plus `scale` (`ScaleRecipe`: total, `sliceSize`,
  copy-0 ID → seed ID). `catalogSlice(blueprint, i)` builds slice _i_ in memory from copy 0
  (`laterCopy`), so changes made to copy 0 at upload time (colour system, synonym merges,
  property IDs) reach every copy. `catalogProductCount`, `catalogSliceCount` and
  `catalogProductIds` (IDs only, for cleanup) read the recipe; a normal blueprint is one slice.
- The slice size is rounded up to whole copies, so slice 0 holds copy 0 (the products that
  own images and the price display roles) and every slice has each seed product.

### VariantResolver

Resolves variant configurations using a two-tier cache:

1. Check store-scoped property cache (`generated/sales-channels/{store}/properties/`)
2. Check universal property cache (`generated/properties/`)
3. Fall back to AI generation if not cached

### Variant Settings

`variant-settings.ts` holds all variant rules (no AI). `VariantSettings` (`colors`, `options`,
`maxVariants`, `share`) come from flags, then env vars, then the stored blueprint settings or
`DEFAULT_VARIANT_SETTINGS` (`resolveVariantSettings`). Invalid values throw `VariantSettingsError`.

- `assignVariantProducts()` — the generator marks exactly `round(n × share)` products as variant
  products, ranked by a seeded hash of their IDs (stable, a larger share keeps the smaller set)
- `pickOptions()` / `pickPreferredOptions()` — seeded picks (`variant-options:${productId}:${group}`);
  the product's default colour is always the first colour option. In other groups the product's
  own value comes first (its "Storage: 128GB" property), so the name, description and properties
  match a variant. Before, those options were random and the description could match none
- `capVariantConfigs()` — keeps the cartesian product under `maxVariants`: shrink the largest other
  group to 2, then the colours to 2, then drop other groups from the end. The variant processor
  applies it again at upload time
- `repickVariantConfigs()` — `--only=variants`: existing options first, AI colours next, then known
  options; new options get price modifier 1.0
- The product hydrator asks for `variantColors` (default colour first) with the product content.
  `hydrateVariantColors()` fills gaps for older blueprints in batches of 25

## Hydration Flow

```
Blueprint (Phase 1)
    │
    ├── hydrateCategories()       → Category names + descriptions  ┐
    ├── hydrateBrandColors()      → Brand colors (hex codes)       ┘ parallel (Promise.all)
    │
    ├── ProductHydrator.hydrate() → Product names + descriptions + properties + SEO metadata
    │   └── VariantResolver       → Variant configs from cache or AI
    │
    ├── hydrateCmsBlueprint()     → CMS page text content
    │
    ├── hydrateCmsImages()        → CMS block images → cache          ┐ each awaited in turn,
    ├── hydrateProductImages()    → Product + category images → cache ┤ but internally parallel
    └── hydrateThemeMedia()       → Logo, favicon, share icon → cache ┘ up to maxConcurrency
```

**Parallelism notes:**

- `hydrateCategories` and `hydrateBrandColors` run in parallel via `Promise.all` (both are fast single AI calls)
- Each image hydration function runs its own requests in parallel internally, up to `imageProvider.maxConcurrency`
- The three functions are called one after the other (not in a `Promise.all`) to avoid all three competing for the same rate-limit slots simultaneously

All image generation happens here in Phase 2. Post-processors in Phase 3 only upload from cache.

### Image Post-Processing (`trimAndResize`)

AI image generators (e.g. OpenAI) only support fixed canvas sizes (1024x1024, 1536x1024, etc.).
For theme media that requires exact dimensions, `trimAndResize()` uses `sharp` to:

1. **Trim** whitespace borders from the AI-generated image
2. **Resize** to the exact target dimensions (with `contain` fit, white background)
3. **Convert** to WebP format

Applied automatically to all theme media during `hydrateThemeMedia()`:

| Asset           | Target Size | Notes                       |
| --------------- | ----------- | --------------------------- |
| `store-logo`    | 474×70      | 2× of Shopware's 237×35 ref |
| `store-favicon` | 96×96       | Browser favicon             |
| `store-share`   | 1200×630    | OG/social media card        |

Brand colors from `hydrateBrandColors()` are passed to `hydrateThemeMedia()` and included
in image generation prompts for visual consistency across theme assets.

## Testing

```bash
bun test tests/unit/blueprint/
bun test tests/integration/blueprint.test.ts
```
