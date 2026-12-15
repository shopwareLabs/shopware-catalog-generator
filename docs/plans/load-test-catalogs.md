# Plan: load-test catalogs (push generator and Shopware to their limits)

Status: planned (2026-12-15)

## Goal

No fixed target. Raise products, categories, property groups/options and variants step by step
until the generator or Shopware breaks or becomes unusable, and record where and why.
Reference: large parts shops (for example partstree.com, behind a captcha, so not crawled).

Two separate questions:

1. **Generator:** how big a catalog can we build and upload (time, memory, disk, AI cost)?
2. **Shopware:** how does the shop behave with it (sync, indexing, admin, storefront listing,
   search, filters)?

## Research: what limits us today (verified 2026-12-15)

**Sizing**

- No upper bound on `--products` (`commands.ts`, `generate-request.ts`, `main.ts`).
- Categories grow with products: one top-level category per `PRODUCTS_PER_CATEGORY` (30)
  products (`blueprint-service.ts:90-92`), each with 3–5 children over 3 levels
  (`DEFAULT_BLUEPRINT_CONFIG`). 100k products → ~3,300 top-level categories → ~45k–100k
  categories. Depth and width are not CLI options.
- Products only go into their top-level category (`generator.ts:270`).
- Variants: colours 2–12, options 2–8, max variants 4–100 (`VARIANT_SETTING_LIMITS`).

**AI text**

- Every product name needs AI: at most 10 products per call (`product.ts:178`), so 100k
  products is at least 10k calls. Placeholder names (`Product 12`) fail
  `blueprint-validation.ts`.
- The whole category tree goes into one prompt (`category.ts:183`). Breaks for large trees.

**Shopware upload**

- Products: sync batches of 50, one after another (`shopware/hydrator.ts:610`).
- Categories: one unbatched sync with the whole tree (`hydrator.ts:1155`); existing categories
  read with `limit: 500` and no paging (`hydrator.ts:1187`, also `:1059`).
- Variants: one product at a time, several syncs each (`variant-processor.ts`).
- Images: every product has 1–3 own images, a new media per image; media is only reused when
  two products have the same name (`image-processor.ts:265`).
- Category matching walks the tree per product category (`findCategoryPathById`),
  products × categories.
- `PostProcessorOptions.batchSize` exists but no processor reads it.

**Disk / memory**

- Whole blueprint in memory, saved as one pretty-printed `hydrated-blueprint.json` plus one
  `metadata/{id}.json` per product (`cache.ts`).

**Cleanup**

- `fetchAllPages` stops after 100 pages of 500 = 50k items (`cleanup.ts:679`).
- Deletes go out in one unbatched sync; `limit: 500` without paging in
  `deleteProductsByCategory` (`:161`) and `deleteAllPropertyGroups` (`:274`).

## Approach

### Phase A: scaling fixes (separate PRs, useful for normal stores too)

1. Paging for category lookups and every cleanup fetch; batched deletes (reuse
   `deleteInBatches`).
2. Batched category sync (parents before children).
3. `Map<categoryId, path>` once instead of `findCategoryPathById` per product.
4. Category hydration per top-level branch instead of one prompt.
5. Configurable sync batch size (use or remove `batchSize`).
6. Research: Shopware sync API options for bulk writes (indexing behaviour, batch size,
   `fail-on-error`), and how to trigger indexing afterwards. Check the Shopware source first.

### Phase B: a stress blueprint without per-product AI

- **Seed:** hydrate a normal store (for example 200 products, AI text + images), or reuse a
  published template.
- **Multiply (no AI):** new step that expands the seed to N products:
    - deterministic names from seed name + model code/size/series ("… Series 0423"), unique
    - descriptions, prices (seeded spread), properties from the seed product
    - deterministic IDs, so re-runs upsert
    - products point at their seed's images (`metadata.imageSourceId`); the image processor
      uploads each seed image once and links many products to the same media
      (`product_media` can share a `media`). Disk and media stay at seed size.
- **Shape flags** (one stress profile, every dimension adjustable):
    - `--products`, `--category-depth`, `--category-width`, `--top-categories`
    - products in leaf categories and several categories per product (more listing load)
    - `--property-groups`, `--options-per-group` (filter load)
    - `--variant-share`, `--variant-colors`, `--variant-options`, `--max-variants`, with
      higher limits only in the stress profile (today max 100 variants)
- Validation accepts the generated names (no placeholders), so the normal upload runs.
- CLI + MCP + server parity as usual.

### Phase C: measure

- Per phase: wall time, peak memory (`process.memoryUsage()`), cache size on disk, Shopware
  sync times and errors, written to `e2e-results/<timestamp>/load.md`.
- Shopware side: admin product list, storefront category listing with filters, search,
  product page of a 100+ variant product (response times via `verify.ts`-style checks).
- Ramp: 1k → 10k → 50k → 100k → 250k products, then push one dimension at a time
  (categories, options, variants), until something breaks. Record the first failure.
- Local sw-dev lane only, never a shared shop. Clean up afterwards (store + media, all lanes).

## Open

- Shopware server sizing for the lane (PHP memory, MySQL, OpenSearch on or off) changes the
  results; record it with each run.
