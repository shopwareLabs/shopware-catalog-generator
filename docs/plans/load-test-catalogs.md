# Plan: load-test catalogs (push generator and Shopware to their limits)

Status: Phase B in progress (2026-12-16)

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

**Progress (2026-12-16): first step done, not uploaded to a shop yet.**

- `blueprint scale --name=<new> --seed=<store> --products=N` (MCP `blueprint_scale`) copies a
  hydrated seed (cache or published template) to N products, no AI. Code:
  `src/blueprint/scale.ts` (`scaleCatalog`, pure) and `src/services/scale-service.ts`.
- Copy k gets its own category tree (top-level names "Audio 2", ...), product names
  "… Series 0001", seeded price ±20%, new EAN, deterministic IDs. Copy 0 is the seed.
- `metadata.imageSourceId` is in place. The `images` processor links the source media to the
  copies in sync batches of 250 (`shared-product-images.ts`). The `variant-images` processor
  uploads each colour image once and sets the galleries of every copy's variants.
- The server has no blueprint endpoints, so parity is CLI + MCP only.
- Local run without Shopware (electronics template, 90 products): 1,000 products in 0.9 s,
  155 MB peak RSS, 41 MB on disk; 10,000 products in 4.3 s, 570 MB peak RSS, 133 MB on disk.
  Validation passes.
- Open: shape flags (category depth/width, property groups, higher variant limits), products in
  leaf categories, the upload itself (Phase A fixes first).
- Risk found on the way: variant product numbers use the first 8 hex characters of the parent
  ID (`variant-processor.ts`). With many copies of the same seed product (same options), a
  prefix clash gives a duplicate product number. Fix before large variant runs.

### Phase C: measure

- Per phase: wall time, peak memory (`process.memoryUsage()`), cache size on disk, Shopware
  sync times and errors, written to `e2e-results/<timestamp>/load.md`.
- Shopware side: admin product list, storefront category listing with filters, search,
  product page of a 100+ variant product (response times via `verify.ts`-style checks).
- Ramp: 1k → 10k → 50k → 100k → 250k products, then push one dimension at a time
  (categories, options, variants), until something breaks. Record the first failure.
- Local sw-dev lane only, never a shared shop. Clean up afterwards (store + media, all lanes).

### Production-like lane

Measure against a lane tuned like a production shop, not the dev defaults (the lanes run
`APP_ENV=dev` with debug on). Source:
[Performance tweaks](https://developer.shopware.com/docs/guides/hosting/performance/performance-tweaks.html).
Apply to the 6.6 lane first, the same set to 6.7 later, and record the active set with each run.

- `APP_ENV=prod`, debug off; env dumped with `bin/console dotenv:dump prod`
- PHP: `opcache.validate_timestamps=0`, `zend.assertions=-1`, `realpath_cache_ttl=3600`
- MySQL: `group_concat_max_len` ≥ 320000, no `ONLY_FULL_GROUP_BY`
- Redis for cache, delayed cache invalidation (`shopware.cache.invalidation.delay_options`),
  increment storage (or `array`), locks and number ranges
- Cache and cart compression: `shopware.cache.cache_compression: true`, `zstd`;
  `shopware.cart.compress: true`, `zstd`
- Monolog: `main.level: error`, `buffer_size: 30` (`config/packages/prod/monolog.yaml`)
- Mails through the message queue
- Optional, with trade-offs: `shopware.product_stream.indexing: false`,
  `core.listing.partialDataLoading`, OpenSearch with `SHOPWARE_ES_THROW_EXCEPTION=1`
- To check in the 6.6 source before applying: admin worker off plus real
  `messenger:consume` workers and the scheduled task runner (the page does not cover them)

Compare runs with and without OpenSearch: listing, search and filters change the most there.
Decided 2026-12-16: from 10k on, every ramp step runs once without and once with OpenSearch
(same catalog, same lane settings). Switching follows the sw-dev README ("OpenSearch (opt-in
per lane)"): `COMPOSE_PROFILES=opensearch` in the checkout `.env`, `SHOPWARE_ES_ENABLED`,
`SHOPWARE_ES_INDEXING_ENABLED` and `SHOPWARE_ADMIN_ES_ENABLED` in `sw66.yaml`, `podman compose
up -d`, then `es:index --no-queue` and `es:admin:index --no-queue` (admin search is measured
too; record both index times). Recreating web stops the
workers, start them again. OpenSearch takes about 1.5 GB of the shared 16 GB VM, so other
lanes stay stopped during these runs.

**Applied on lane 66 (v6.6.10.34, 2026-12-16):**

- `~/shopware-dev/instances/sw66.yaml` (web environment): `APP_ENV=prod`, `PHP_PROFILER=''`
  (no Xdebug), `PHP_OPCACHE_VALIDATE_TIMESTAMPS=0`, opcache 256 MB / 20k files,
  `FPM_PM_MAX_CHILDREN=12`. Then `sw-dev compose recreate-web sw66`.
- `config/packages/loadtest.yaml` in the lane checkout (git-ignored): Redis (Valkey) for app
  cache, sessions, lock, delayed invalidation, cart and number ranges; increment storage
  `array`; admin worker off; cache and cart compression `zstd`.
- Already as recommended: `zend.assertions=-1`, `realpath_cache_ttl=3600`, MariaDB 10.11 with
  `group_concat_max_len=320000`, no `ONLY_FULL_GROUP_BY`, 1 GB InnoDB buffer pool.
- Workers in the web container (gone after a container recreate, start again):
  2 × `messenger:consume async low_priority --time-limit=600` in a loop, 1 × `scheduled-task:run`.
- Not yet: OpenSearch (compose profile `opensearch`, off), monolog buffer tweak (prod default
  `fingers_crossed` at `error` is in place).
- Host: podman VM with 8 CPUs and 16 GB RAM, shared with the other lanes.
- Revert: remove the env lines from `sw66.yaml`, delete `loadtest.yaml`, recreate web.

## Open

- Shopware server sizing for the lane (PHP memory, MySQL, OpenSearch on or off) changes the
  results; record it with each run.
- Revert the lane to dev settings after the load tests (other work uses it).

## Run log

### 2026-12-16, lane 66 (v6.6.10.34, production-like, no OpenSearch), 1,000 products

Seed: electronics (local cache), `blueprint scale --products=1000`: 12 copies, 840 categories,
1.9 s, 151 MB RSS. Upload via `./test-e2e.sh --sw-dev=66 --reuse=loadtest --skip-hydrate
--languages=none`: 692 s wall in total (the script runs the processors several times).

- Upload: 840 categories, 36 property groups, 1,000 of 1,000 products, no errors.
- Shopware data: 2,964 product visibilities (1,000 parents + variants), 4,329 reviews,
  5,557 `product_media` on 765 `media` (copies share the seed images, as planned).
- First processor pass: reviews 187 s, variants 131 s, images 74 s, variant-images 46 s,
  cross-selling 43 s; everything else < 16 s.
- **First failure: `tests/e2e/verify.ts`**, not Shopware. It reads categories and products with
  `limit: 500` and no paging ("Expected at least 840 categories, found 500"). Same pattern in
  `checks/catalog-checks.ts` and `checks/price-checks.ts`.
- Fixed: `verify.ts` pages through every count (500 rows per page, sorted by ID, rows are not
  kept). The two checks were fine (`price-checks` only loads the role products, the variant
  query is capped at 5 parents × 100 variants), but the variants check sent all parent batches
  at once and hit ECONNRESET; it now runs 4 in parallel. Re-run of verify on the 1k store:
  passed (855 categories, 2,964 products).
- Fixed: variant product numbers used an 8-char parent ID prefix; copies share option names,
  so two parents with the same prefix collided (~10% chance at 100k products). They now use
  the full parent ID.

### 2026-12-16, lane 66 (same settings, no OpenSearch), 10,000 products

`blueprint scale --products=10000 --force`: 112 copies, 7,840 categories, 3.5 s, 570 MB RSS,
543 MB on disk. Same `test-e2e.sh` command: 4,586 s wall (76 min), exit 1, client peak RSS
680 MB. Verify did not run, because `generate` failed on processor errors.

- Upload: 7,840 categories in 14 s, 10,000 of 10,000 products in 79 s.
- Post-processors (one pass, 75 min): reviews 2,004 s, variants 1,864 s, variant-images 619 s,
  cross-selling 140 s, images 50 s (10,000 products, media linked in bulk), the rest < 32 s.
  Reviews and variants grow faster than linear (1k: 187 s and 131 s).
- **Failure 1: Admin API token expiry (401 "Access token could not be verified").** The
  official client (`@shopware/api-client` 1.8.1) only renews a token once it is expired, with
  no margin; our 30 s early renewal called `invoke()`, which just sent the old token. Requests
  that waited behind 12 busy FPM workers reached Shopware after the token expired. Hit
  reviews, variants (shown as "500") and variant-images. Fixed: the session is marked expired
  before renewal (one shared renewal for parallel requests, margin 60 s), and a 401 is retried
  once with a new token.
- **Failure 2: MySQL deadlock in cross-selling** (SQLSTATE 40001 on `_action/sync`). It was
  the one processor without `syncWithRetry`. Fixed.
- Next: re-run 10k with the fixes, then the same with OpenSearch.

**Re-run with the token and cross-selling fixes (same data, not a fresh upload):** 2,855 s wall
(48 min), exit 1, client peak RSS 636 MB. No 401s, no cross-selling errors. Reviews 1,940 s
(all reviews are upserted again, stable IDs), variant-images 593 s, variants 182 s (2,997
existing parents skipped), images 57 s. One error: a deadlock in variant-images (product media
and covers, written while reviews update the same products). It also synced without retry.
Fixed: `syncOrThrow` (in `processor-utils.ts`, `syncWithRetry` that throws) is now used by
cross-selling and variant-images. Both now write with `syncInChunks` (retry per chunk), and `syncOrThrow` was removed.

### 2026-12-16, lane 66: why the processors are slow (indexing per request)

Measured against the 10k `loadtest` data, one sync per request, sequential, samples interleaved:

| Write                           | Default indexing | `indexing-behavior: disable-indexing` | `use-queue-indexing` |
| ------------------------------- | ---------------- | ------------------------------------- | -------------------- |
| Review upsert                   | 254 ms median    | 72 ms                                 | 82 ms                |
| Variant parent upsert (1 field) | 245 ms           | 69 ms                                 | 85 ms                |
| Simple product upsert (1 field) | 285 ms           | 82 ms                                 | 106 ms               |
| `search-ids/product-review`     | 54 ms            |                                       |                      |

- Indexing in the request is ~180 ms of ~260 ms per sync. The product upload is batched (79 s);
  the reviews and variants processors send one sync per product, so they pay it ~10k times.
- The remaining ~70 ms per request is round trip and DAL overhead: batching is the second lever.
- Processors read no indexed fields during the run (`cms-testing` already avoids `childCount`).
  Product streams need `product_stream.indexer` (`api_filter`), verify reads `childCount`, so the
  reindex has to finish before verify.
- Decision (user, 2026-12-16): large runs only send `disable-indexing` on processor syncs, then
  `generate` runs every indexer synchronously and waits. Batch reviews and variants afterwards.
- Indexer list: `GET /api/_action/cache_info` → `indexers` (registry order, PostUpdateIndexers left
  out). Sync run: `POST /api/_action/indexing/{name}` with `{offset}`, loop until `finish: true`.
  **Send back `response.offset.offset`**, not the object: the controller wraps the value in
  `['offset' => …]`, and a nested object makes the iterator repeat the same batch forever
  (landing_page.indexer: 8,455 calls without progress).
- product.indexer: ~500 ms per call of ~50 products.
- Full synchronous reindex of lane 66 (30,063 products incl. variants, 7.8k+ categories), all
  20 indexers from `cache_info`: **254 s** total. product.indexer 603 calls / 226 s (~7.5 ms per
  product), category.indexer 161 calls / 20 s, media.indexer 6 s, the rest under 1 s each.
  Compared with ~180 ms of indexing per processor sync × ~20k syncs (~60 min), that is ~4 min.
- Decision update (user, 2026-12-17): **one import path for every run**, not only large ones.
  Processor syncs always send `disable-indexing`, are chunked, and `runProcessors` reindexes
  once at the end. Order: chunked-sync helper + indexing switch + reindex, then reviews,
  variant-images, variants, cross-selling, the unchunked single syncs, image lookups/cleanup.
- Reviews (user, 2026-12-17): scale copies inherited the seed's `reviewCount`, so 10k products
  had reviews on ~83% (~37k reviews, the same fixture templates over and over). Later copies now
  keep them only in a seeded long tail (`COPY_REVIEW_SHARE = 0.1`). New blueprints use a long
  tail too: 0 (50%), 1-2 (25%), 3-5 (15%), 8-10 (10%); was 17/28/33/22%.
- 2026-12-17, lane 66, `process --only=reviews` on the existing 10k `loadtest` (old blueprint,
  83% with reviews): bulk lookup + `syncInChunks` + `disable-indexing` wrote 40,112 reviews for
  8,335 products in **22.8 s** (was 1,940 s), then the shop reindex took 240.9 s. Whole command
  265 s, exit 0, 378 MB RSS.
- 2026-12-17, lane 66, `process --only=variant-images` on the same data: galleries and covers of
  all products collected first, then `syncInChunks` (`product_media` before `product`, the cover
  points at the gallery rows). 2,776 variant products, 159 colour images (all already uploaded)
  in **40.7 s** (was 593-619 s), then the shop reindex took 279.8 s. Whole command 322 s,
  exit 0, 0 errors, 464 MB RSS.
- 2026-12-17, lane 66, `process --only=variants` on the same data: property groups resolved per
  product (cached), existing variants loaded in one bulk search (`equalsAny`, 100 IDs, `includes`
  keep ~1.4 KB per parent), then deletes, configurator settings, variants and visibilities in
  chunks. All 2,998 parents were already complete: **9.4 s** (was 182 s), reindex 251.3 s, whole
  command 262 s, exit 0, 358 MB RSS. Only the check path was measured; variant creation itself
  is measured in the next fresh 10k run.
- 2026-12-17, lane 66, `process --only=cross-selling` on the same data: streams of all categories,
  then all cross-selling entries, in chunks (was one stream sync plus one cross-selling sync per
  category). Existing streams are now read over all pages: one page of 500 would miss streams at
  larger catalogs and create a duplicate per re-run. All 10,000 products already had
  cross-selling: **5.4 s** (was 140 s), reindex 231.5 s, whole command 238 s, exit 0, 276 MB
  RSS. Again only the check path; creation is measured in the fresh 10k run.
- 2026-12-17, lane 66: manufacturer assignment and the variant listing config now go through
  `syncInChunks` (were one sync with every row); translations send one sync per operation of
  100 rows (were all operations of every language in one request).
- 2026-12-17, lane 66, `process --only=images` (unchanged code, measured before step 5):
  **20.5 s** (was 50-57 s with indexing per request), reindex 234.0 s, exit 0, 352 MB RSS.
  From the log timestamps: 90 products with own images 1.8 s, 29 category banners 5 s, bulk
  linking of 9,910 copies 13.8 s. Decision: the planned bulk media lookup by file name would
  save < 2 s here (only seed products have own images), so it is not done now. Found on the
  way: every run clears and re-uploads all category banners (`uploadAllCategoryBanners` passes
  `shouldCleanup: true`), so banners are never reused. Pre-existing.
- Banners fixed (user, 2026-12-17): the media ID comes from the category and a hash of the
  cached image (`categoryBannerMediaId`), the file name carries the hash. An unchanged banner is
  reused without writes; a regenerated one (`image fix --type=category`) gets a new media, the
  category is switched and the old media is deleted unless another category still shows it.
- 2026-12-17, lane 66, `cleanup --salesChannel=loadtest --delete` before the fresh run:
  **failed** after 119 s. `deleteProductsInSalesChannel` sent all 10,000 product deletes in one
  sync, which hit the lane's ~2 min request timeout (the request kept running server-side and
  deleted most products). Fixed: product and category deletes go in syncs of 250
  (`deleteInBatches`). The re-run deleted the rest, then the category delete hit a MySQL
  deadlock (queue workers still indexing the deleted products); the root category delete
  removed the rest, nothing of `loadtest` was left (verified: 95 categories, 299 products, the
  Music store). Fixed: cleanup delete batches retry deadlocks and lock timeouts (3 attempts),
  `isTransientShopwareSyncError` moved to `utils/retry.ts`.
- `blueprint scale --products=10000 --force` with the review long tail: 5.6 s, 541 MB RSS,
  892 products with reviews, 4,215 reviews (was 8,335 products, ~40k reviews).
- 2026-12-17, lane 66, fresh 10k e2e (`test-e2e.sh --reuse=loadtest --skip-hydrate
  --languages=none`, all bulk writes): **passed**, exit 0, 762 MB RSS, 4,407 s in total.
  First upload (create path), processors in one pass: variants 39.7 s (2,998 parents),
  variant-images 45.6 s, images 38.4 s, cross-selling 22.4 s, manufacturers 29.1 s, reviews
  7.7 s, everything else < 8 s; reindex 357 s. Second pass (check path): variants 11.0 s,
  cross-selling 7.4 s, images 22.9 s with all 29 banners reused, variant-images 46.3 s.
  **Finding:** `test-e2e.sh` calls `process` once per step, and each call reindexes the whole
  shop (323-515 s), so 10 reindexes are ~65 of the 73 minutes. The generator itself needs one.
- Browser check of that store (user, 2026-12-17): not a usable shop. 336 top-level menu entries
  (one category tree per copy: "Computers & Tablets 2" ... "112"), names "... Series 0005",
  product numbers with the full UUID. Fixed in `scale.ts`: the seed tree is used once and every
  copy goes into its seed product's categories; copies get a model code ("{name} KV-4821",
  brand initials + seeded number); every store gets short product numbers
  (`productNumberFor`: `AI-` + 10 base36 characters, variants add the option suffix).
- Two catalog bugs found in that browser check, not caused by scaling (every store has them):
    - Blue variant showed "Color family: Gray": `mergeSynonymPropertyGroups` deduped every
      product's properties by group whenever any synonym merge ran ("Features" into "Feature"),
      so a variant parent kept only its first colour family. The variant-image processor only
      sets a variant's family when the parent has it, so all variants inherited "Gray". In the
      10k store 2,776 of 2,776 colour variant parents had one family. Fixed: only values of a
      second synonym name are dropped.
    - The description said "128GB" while the variants were 256GB/1TB/2TB: options of non-colour
      variant groups were picked at random, without the product's own value. Fixed for new
      hydrations (own value first, like the default colour). Existing templates keep the mismatch.
- 2026-12-17, lane 66, rebuilt `loadtest` with the new shape (cleanup 87 s in batches, scale
  5.7 s, `generate` 605 s with one reindex of 341 s, exit 0; re-run with the family fix 615 s).
  Browser check: 3 top-level categories plus Testing, product numbers `AI-JL6ORRBTK1-blue-256gb`,
  every colour variant has its own family, all CMS, Testing and footer pages return 200 with
  content. Still open:
    - Listings sort by name, so page 1 of a category is 24 copies of one seed product (a 90-product
      seed repeats every 90 products).
    - 75 of 90 seed products have no front view first (the generator shuffled the views), so the
      cover is often a side or packaging shot. New stores always get the front view first; the
      templates need new images to change.
    - The homepage says "1000 Products and 840 Categories": the layout is created once and never
      updated, and `cleanup --delete` keeps processor entities.
- Target raised to 1M products (user, 2026-12-17), with no AI spend: one ~90-product seed is
  reused for every copy, repetition in listings is accepted. Ramp: 100k, streaming scale and
  upload with 250k, then 1M with and without OpenSearch.
- 50k limits fixed before the 100k run: cleanup `fetchAllPages` stopped at page 100 (50,000 rows)
  and asked for a total count; it now reads until a page comes back short. The products-in-category
  cleanup read only one page of 500. `validateCategoryAssignments` used `assigned.includes(p)`
  (O(n²)); upload walked the category tree per product category (now one
  `buildCategoryPathById` map). Category reads with `limit: 500` stay: with one category tree
  they no longer grow with the product count.
- 2026-12-17, `blueprint scale --products=100000`: 28.9 s, **4.2 GB RSS**, hydrated blueprint
  413 MB, cache 1.4 GB. One JSON file in memory will not reach 1M (~4 GB file).
- 2026-12-17, lane 66, `generate --name=loadtest` with 100k products (90k new): **failed in
  the reindex**, exit 1, 3,902 s, 5.5 GB RSS. Product upload 100k in ~18 min (~98 products/s,
  syncs of 50 with indexing on, no progress output until now). Processors: variants 292 s
  (27,000 new parents), variant-images 393 s, manufacturers 201 s, images 186 s, cross-selling
  140 s, reviews 39 s (40,607 reviews for 8,404 products); small CMS processors 17 s each (3 s
  at 10k, they run in parallel with the bulk writes). Reindex: `product.indexer` failed with
  MySQL 1114 "The table 'product_search_keyword' is full": the podman VM disk (100 GB) was
  full, 28 KB left. Lane 66 database: 6.1 GB at 100k products, of that
  `product_search_keyword` 2.5 GB (~25 KB per product), `product` 1.0 GB, `seo_url` 364 MB,
  `product_keyword_dictionary` 348 MB. Linear: ~60 GB at 1M for this lane alone. The other
  ~70 GB in the VM are the source volumes and images of the other lanes.
- VM disk grown to 175 GB (user, 2026-12-17; `podman machine set --disk-size 175`, then
  `growpart /dev/vda 4` and `xfs_growfs /var`, `/sysroot` is read-only on CoreOS), unused images
  pruned, `fstrim`: 76 GB free. sw-dev got `lane clean` (regenerable caches, themes, logs,
  thumbnails opt-in), uncommitted in `~/shopware-dev`.
- 2026-12-17, lane 66, reindex only (`process --only=translations`) at 100k: **failed again**
  after 1,038 s. `landing_page.indexer` finished, the next indexer's first iterate request ran
  17 min and then the connection was reset (ECONNRESET); the retries got ECONNREFUSED. The lane
  answered again right after (no OOM, containers not restarted, DB volume 6.2 GB). Not yet
  known: which indexer, and whether the HTTP layer (proxy, PHP timeouts) or the database is the
  limit. Next: time `bin/console dal:refresh:index` in the lane (no HTTP) and look at the
  indexer order and the MySQL processlist during the slow call.
- 2026-12-18, cause of that failure: **not Shopware, not the database.** The indexer after
  `landing_page` is `product.indexer` (`GET _action/cache_info`). The web container's access log
  shows it answering a steady 0.43-0.47 s per 50-product batch for the whole 17 minutes, the last
  one at 19:05:40.38 UTC with 200 (~2,350 of 5,963 batches, so ~40% done). The generator log only prints an indexer when it ends, which made it look like
  one 17-minute request. At 19:05:51 the shared `sw-dev-https` Caddy proxy was recreated, and the
  trunk and 6.5 web containers started at 19:05:58: starting a lane runs `sw-dev proxy restart`
  (`lib/lanes.sh:294`), which dropped the open connection; the retries (250 + 500 ms) hit the
  proxy before it listened again. Web container: no restart, no OOM. MySQL idle afterwards; one
  iterate call at offset 0 takes 1.6 s. Fix: iterate calls retry a lost connection for ~1 min
  (2+4+8+16+32 s; the same offset repeats one batch, which is safe), and long indexers log a line
  every 1,000 batches.
- 2026-12-18, lane 66, reindex only at 100k, with the retry fix: **passed**, exit 0, 3,096 s,
  1.8 GB RSS. The shop has 298,063 product rows (100,092 main products, 197,971 variants), so
  `product.indexer` ran 5,963 batches of 50 in 3,052 s (~0.51 s per batch, ~98 rows/s, steady
  from the first to the last 1,000). Everything else together took 42 s, of that `media.indexer`
  38 s. No connection was lost this time. Linear: 1M main products with the same variant share are
  ~3M rows, ~8.5 h for `product.indexer` over HTTP. That is the next limit to address
  (CLI `dal:refresh:index`, queue workers, or several iterate calls in parallel).
- 2026-12-18, lane 66, browser QA at 100k (298,063 product rows), production-like, no
  OpenSearch: every page type answers 200 with content (homepage, listings incl. page 50 of
  1,252, name/price order, product and variant pages, search, Testing > Products and Price
  display, all six Testing > CMS pages, footer pages). Navigation stays at 3 categories plus
  Testing. Repeat requests come from the HTTP cache in 20-45 ms; first (uncached) requests:
  listings 3-6 s, product pages 0.7-1.5 s, CMS pages 0.2-0.3 s, search "tablet" 6.8 s (4,445
  hits), "wireless headphones" 16.1 s. Uncached listing and search time is the MySQL-only limit
  to compare with OpenSearch. Known open items still visible: name order shows copies of one
  seed product side by side, and covers are often side views.
- 2026-12-18, environment: after a macOS and podman update (podman 6.2.1) the VM's
  `/etc/subuid` and `/etc/subgid` were empty, so rootless containers could not switch users
  (`setresgid`, `chown: Invalid argument`), old containers could not start (`devpts`) or be
  removed (stale overlay temp dirs with files owned by uid 100998). Fixed by restoring
  `core:100000:1000000`, `podman system migrate`, removing the stale temp dirs as root and
  recreating the lane 66 containers. Volumes and data were untouched. The reboot also cleared
  `/tmp` (measure logs, the `m-test` secret, the `sw66.yaml` backup; the diff is in git).
  sw-dev now checks this at lane start and in `doctor` (`shopware_dev_check_vm_subids`) and
  prints the fix; it does not run sudo itself.
- 2026-12-18, lane 66, reindex at 100k inside the lane (no HTTP):
    - Sequential `bin/console dal:refresh:index --only=product.indexer`: ~92 rows/s, no faster
      than the Admin API (~98 rows/s). HTTP is not the limit, `product.indexer` itself is.
    - `dal:refresh:index --use-queue` dispatched 6,089 messages in 4 s. 6
      `messenger:consume async` workers: the queue shrank by ~8.5 msg/s, later ~2.5 msg/s.
      10 workers gave no gain (load 9-11 on 8 CPUs).
    - Those rates understate the work: an `IterateEntityIndexerMessage` handler queues the next
      iterate message of its indexer (`EntityIndexerRegistry.php:48-72`, 6.6), so the queue
      count is net and stays flat while work goes on. Duplicate offsets were seen (more than one
      chain per indexer); the cause was not investigated.
    - No clean total: the first drain was stopped at the background time limit, the last drain
      took 508 s for the tail. Afterwards async 0, failed 33 (unchanged from before the test).
      The next run (250k) measures the total with `reindex_in_lane()`.
- Changes after these measurements:
    - `generate` and `process` take `--skip-reindex` (MCP `skipReindex`): no reindex at the end
      of `runProcessors()`, a "⊘ Reindex skipped" line instead.
    - `test-e2e.sh` indexed the shop ~10 times per run (one per `process` step). Every step now
      runs with `--skip-reindex`. On a sw-dev lane `reindex_in_lane()` indexes once at the end
      (`dal:refresh:index --use-queue`, `E2E_REINDEX_WORKERS` workers, default 6, polls until
      the async queue is empty, fails when the `failed` count grew). Without a lane the last
      `process` step reindexes over the API. Not run yet.
    - Homepage counts ("1000 Products and 840 Categories" at 10k): `cms-home` now rewrites the
      hero and reference text slots of an existing homepage with the current counts (default
      language). Page ID and root category assignment stay. `loadCmsPage` moved to
      `cms/cms-page-loader.ts`, shared with the translations processor.
- 2026-12-18, streaming scale implemented (unit tests only, no lane run yet): `blueprint scale`
  saves copy 0 plus `blueprint.scale` (total, slice size, copy-0 → seed IDs), `--slice-size`
  (default 10,000, rounded up to whole copies). `generate` uploads slice 0, then
  `runProcessorsInSlices` uploads and processes one slice at a time; per-product processors
  (`perProduct`) run per slice, the rest with slice 0, one reindex at the end. `process` builds
  the slices without uploading. Homepage count from the recipe, cleanup over all slice IDs,
  variant-images cleanup too. Found on the way: reviews and variants read only
  `metadata/{id}.json`, which copies built in memory do not have; they now fall back to the
  blueprint metadata (`productMetadata`). Local check (no Shopware): `blueprint scale --products=250000` 1.3 s, 95 MB RSS, 438 KB hydrated blueprint (100k before: 28.9 s, 4.2 GB, 413 MB); building all 25 slices 6.8 s, 460 MB peak RSS, 250,000 unique IDs and names. Not yet measured: upload and processors per slice, and the
  `images` processor re-checks the 29 category banners on every slice (cost not measured yet).
- Next: a 250k run on lane 66 with `test-e2e.sh` (one queue reindex in the lane), then 1M, with
  and without OpenSearch, then lane 67.

### 2026-12-18/19, lane 66 (same settings, no OpenSearch), 250,000 products

Seed: electronics (~90 products), `blueprint scale --products=250000`, 25 slices of up to
10,080 products (whole copies). Run with
`./test-e2e.sh --sw-dev=66 --reuse=loadtest --skip-hydrate --languages=none`.

- **Cleanup of the old 100k store: 6,322 s (1 h 45 min), 2.8 GB peak RSS.**
    - "Found 297764 products" and "514423 product media entries" (variants and earlier runs).
    - The core cleanup deleted 100,000 products by blueprint ID, 70 categories, 29 unused
      property groups and 343 orphaned media.
    - The `images` cleanup failed after 2,934 s and the `cross-selling` cleanup after 2,564 s,
      both with `_action/sync` 500. Cause not investigated yet (one delete with 514k
      `product_media` IDs is a suspect).
    - Most of the time was paging, not deleting: `searchAllByFilter` sent
      `total-count-mode: 1`, so every page ran a `COUNT(*)` over product ⨝ visibility,
      4-10+ s per page (seen in `information_schema.processlist`). Fixed: pages are read
      until a short page, without a count (`total` without exact mode is the page length,
      `EntitySearcher.php:160-165` in 6.6). Pages then took under a second. Deep offsets
      are still slow (~5 min to list 100k IDs).
- **Scale to 250k: 11.6 s, 112 MB RSS.**
- **Upload with processors: 6,270 s (1 h 44 min, ~4 min per slice), 961 MB max RSS.**
  Per slice: variants ~28 s, manufacturers ~17 s, images ~15 s, cross-selling ~12 s,
  reviews ~2 s; the rest is the product upload (syncs of 50, indexing on).
- **Failure: the admin token expired.** Shopware answered 401 "Access token could not be
  verified" for 1 batch (50 products) in slice 6 and 65 batches (3,250 products) in slice 12;
  `generate` failed with "3300 of 250000 products failed to upload". The official client renews
  only an already expired token, so a token sent shortly before expiry can arrive expired.
  The next slice's per-product processors then failed whole 250-row chunks: cross-selling and
  review rows with FK error 1452, image, manufacturer and variant updates with "taxId should
  not be blank" (an update of a missing product is an insert).
- Changes after this run:
    - `sync()` retries once with a new token on 401 (Shopware rejects the token before it runs
      the sync, so the retry is safe).
    - `--from-slice=N` on `generate` and `process` (1-based, matches "Slice N/25"): resume a
      scaled upload. Slices before N are neither uploaded nor processed, the store setup
      (SalesChannel, categories, property groups) still runs because it maps the IDs.
    - `test-e2e.sh`: `E2E_GENERATE_ARGS` (e.g. `--from-slice=6`) and `--skip-processors`
      (phase 4 would run every processor over all 25 slices again).
- **Repair run 2026-12-19** (`E2E_GENERATE_ARGS=--from-slice=6 ... --skip-processors`):
    - Upload of slices 6-25 (190k products): 13:11-14:12, ~3 min per slice, 0 rejected
      batches, no 401 retry needed, "Post-processors: 222156 processed, 0 errors", 951 MB max RSS.
      Per slice: images ~17 s, variants ~9.5 s, manufacturers ~8 s, cross-selling ~6.5 s,
      reviews ~3.4 s.
    - **Reindex in the lane: 13,958 s (3 h 53 min)** for 744,751 product rows (250,092 parents).
      Two problems made it that slow:
        - The workers had `--time-limit=7200` and stopped at 2 h with 15 messages left; the
          queue count never reached 0 and the script waited (stalled ~35 min). Fixed: workers
          restart every 15 min until the queue is empty, then `messenger:stop-workers`.
        - 8 parallel `product.indexer` chains walked the same offsets (`IterateEntityIndexerMessage`
          at the same `auto_increment` offset), so every batch was indexed up to 8 times. After
          deleting the duplicate undelivered messages (one chain left) the offset moved ~25k
          per minute, and the last ~330k rows took ~15 min. Cause of the duplicate chains not
          investigated yet (also seen at 10k).
    - `test-e2e.sh` was edited while the run executed it; bash read the shifted file and failed
      with a syntax error before verify ("e2e exit 0" despite that). Verify ran separately.
    - **Storefront at 250k (MySQL, no OpenSearch): not usable.** The homepage (home listing over
      the root category, all 250k products) and the DE homepage end with a 502 after 120 s
      (proxy timeout); search "pro" took 77 s ("11115 products found"). The listing filter
      aggregations run over all products in MySQL (`shipping-free-filter` alone >11 s, plus
      manufacturer, price, rating and property filters). Next: the same catalog with OpenSearch.
      Later the same day, with warm caches (curl, the browser MCP could not connect): homepage 200 in
      0.03 s, also with an unknown query parameter (0.19 s, the listing route cache), and a search
      with no hits 0.14 s, but an uncached search with hits ("usb") still took 50.7 s.
    - **Verify did not finish at first** (stopped after 40 min in "Verifying products"). Measured
      on the indexed store with the Admin API: `search/product` with the visibility filter and
      `sort: id` (what `forEachPage` sent) took 20-23 s per page for full entities and 25-30 s
      for `search-ids`, at page 2 as at page 2000, so the sort over the joined rows is the cost,
      not the offset. Without the sort: 0.76 s at page 2000, but the order is not stable.
      Paging by `autoIncrement` (sort + range filter) was slower: 18 s for the first page.
    - **Fixed:** `tests/e2e/paging.ts` `forEachVisibleProductPage` pages `product_visibility`
      (filter `salesChannelId`, sort by its own id, `includes: productId`; 0.08-0.17 s per page
      at pages 2-1000) and loads each page of 500 products by `ids` (0.16 s with `prices`). A
      product has one visibility per SalesChannel, so pages do not overlap. A token renewal one
      minute before expiry (like `api-helpers.ts`) fixed "Access token could not be verified"
      in the product fields pass of the first 27-minute run.
    - **Verify at 250k: passed in 30m51s** (four passes over all visible products, then the
      feature checks). 744,452 visible products (250,092 parents plus variants), 250,000 with
      weight, EAN and meta title, 264,450 with images, 13 manufacturers, 58 property groups,
      both domains 200, all feature checks pass (6.7-only ones skipped).
    - Processors get the slice without the rejected products (`withoutRejectedProducts`).
    - `deleteEntities` deletes in syncs of 1,000 rows. The images and cross-selling cleanups
      sent every ID in one delete (514k `product_media` rows), the likely cause of the 500s;
      to be confirmed with the 250k cleanup.
- **250k with OpenSearch (2026-12-20, lane 66, OpenSearch 2, 2 GB heap, 3 GB container):**
    - Setup: `COMPOSE_PROFILES=opensearch` in the lane `.env`, `SHOPWARE_ES_ENABLED=1` and
      `SHOPWARE_ES_INDEXING_ENABLED=1` on `web`, heap via `OPENSEARCH_JAVA_OPTS` in
      `instances/sw66.yaml`.
    - `es:index --no-queue` ran out of memory after 2m17s (2 GB `memory_limit`, ~253k rows,
      `OutOfMemoryError` in the opensearch-php `Connection.php`). With the queue
      (`es:index`, then 6 `messenger:consume async low_priority --memory-limit=768M` workers
      in restart loops) the index was done in **~3 min** (7,481 messages). The alias stayed on
      the half-built index of the failed run until `es:create:alias`; `es:index:cleanup -f`
      removed that index.
    - Index: 15.5M documents (nested docs included), 5.5 GB. MySQL: 14.7 GB, of which
      `product_search_keyword` 7.4 GB, `product` 1.9 GB, `seo_url` 1.3 GB.
    - **Storefront, cold caches** (`cache:clear` + `cache:pool:clear --all`, curl):

        | Request                                 | MySQL           | OpenSearch                |
        | --------------------------------------- | --------------- | ------------------------- |
        | Homepage (listing over all 250k)        | 502 after 120 s | 3.3 s, then 0.03 s cached |
        | Homepage `?p=2`                         | 502             | 0.72 s                    |
        | Search "usb" (25,125 hits)              | 50.7 s          | 0.52 s                    |
        | Category listing, page 2, sort by price | n/a             | 0.28-0.49 s               |
        | Product page (variant)                  | n/a             | 0.28-0.47 s               |
        | DE homepage                             | 502             | 0.90 s                    |

    - **Deep pages fail:** homepage `?p=500` is a 500. OpenSearch rejects `from + size` over
      `index.max_result_window` (10,000; page 500 x 24 = 12,000), and Shopware does not catch
      the `BadRequest400Exception`. MySQL has no such limit (but was too slow to get there).
    - Disk: 250k needs ~20 GB (MySQL + index). 1M would need ~80 GB; the Podman VM disk
      (175 GB) has 58 GB free.
- **Import speed, where the time goes (2026-12-20, lane 66, 250k store):**
    - 250k run per slice of 10,080 products: product upload 150-170 s (60-65 products/s),
      processors ~45 s. 200k products: ~1 h upload, then **3 h 53 min reindex**.
    - Product upload (`hydrateEnvWithProductsDirect`): sequential syncs of 50, indexing in the
      request, although the whole shop is reindexed afterwards anyway.
    - Benchmark (`/tmp/lt-measure/bench/bench-upload.ts`, real payloads of 1,000 products of
      slice 25, products/s):

        | Case                                        | Update existing | Insert new |
        | ------------------------------------------- | --------------- | ---------- |
        | A batch 50, indexing on, 1 request (today)  | 59              | 57         |
        | B batch 50, `disable-indexing`              | 329             | 171        |
        | C batch 250, `disable-indexing`             | 470             | 269        |
        | D batch 250, `disable-indexing`, 4 parallel | 882             | 616        |
        | E batch 250, `disable-indexing`, 8 parallel | 1,162           | 676        |

    - In-request indexing per updater (`indexing-skip`, update case, 11.0 s per 1,000): skipping
      `product.stream` alone 6.4 s (42% of the time), every other updater alone within noise,
      all updaters 4.2 s (`disable-indexing` 3.0 s). The stream updater runs one query per
      product stream; lane 66 has 337 streams, the loadtest cross-selling uses 6 of them.
    - **Fixed:** the product upload now sends `disable-indexing` (it was only wired into the
      processor syncs, the upload used `DataHydrator.sync` without the header), in syncs of 250,
      4 at a time. `generate` without processors now reindexes too (`finishImport`).
    - **Duplicate reindex chains, cause found in code:** 6.6 `CategoryTreeMovedSubscriber` queues
      a full `category.indexer` + `product.indexer` chain for every SalesChannel write whose
      payload contains `footerCategoryId`, `serviceCategoryId` or `navigationCategoryId`, also
      for unchanged values (`getPrimaryKeysWithPropertyChange` only checks `array_key_exists`).
      `cms-footer-pages` wrote both IDs to every SalesChannel on every run, so each run queued one
      chain per SalesChannel. Fixed: it skips SalesChannels whose roots are already set. Not yet
      confirmed on a lane run. Doctrine queues do not deduplicate messages (6.6 nor trunk).
    - **Trunk indexing work to backport to 6.6** (research, not measured yet):
      [#23212](https://github.com/shopware/shopware/pull/23212) batches single-row UPDATEs of
      the tree, category denormalizer, rating, variant listing and cheapest price updaters
      (`MultiUpdateQueryQueue`, moderate backport);
      [#22856](https://github.com/shopware/shopware/pull/22856) InheritanceUpdater 30 → 3
      UPDATEs; [#18763](https://github.com/shopware/shopware/pull/18763) cheapest price one
      SELECT per chunk. [#12651](https://github.com/shopware/shopware/pull/12651) only helps
      re-runs. Nothing on trunk removes the one-search-per-stream cost of `product.stream`.
    - MariaDB on the lane runs with dev settings: `innodb_buffer_pool_size` 1 GB for 14.7 GB of
      data (177M page reads from disk since start, ~2.8 TB), `innodb_log_file_size` 128 MB
      (368 GB redo written), `innodb_flush_log_at_trx_commit=1`, `innodb_io_capacity=200`,
      binlog off.
- **Reindex speed, measured (2026-12-20, lane 66, 250k store, OpenSearch on):** `product.indexer`
  through `POST _action/indexing/product.indexer` from a fixed offset (`LastIdQuery` on
  `auto_increment`, 50 products per batch). Cost depends on the range (variant blocks are
  slower), so each comparison runs on the same or alternating ranges.
    - **DB tuning** (buffer pool 2.5 GB, redo log 1 GB, `innodb_flush_log_at_trx_commit=2`,
      `innodb_io_capacity=2000`; 2.5 GB rather than 3 GB because the shared VM had 3.6 GB free
      and no swap): full indexer 2.66 / 2.77 → 3.17 / 3.00 batches/s (+13%, ABBA order, fresh
      ranges); with `product.stream` skipped no difference (5.2–5.5 batches/s both). Upload of
      1,000 products: too noisy to call (57 → 58–77 products/s per batch of 50, 616 → 609–968 for
      250 × 4). A small gain, the import does not wait on the database settings.
    - **Per updater**, same warm range (910000–920000), ms per batch of 50: full 352,
      `product.stream` 164, `product.seo-url` 38, inheritance 16, category denormalizer 15,
      many-to-many id fields 11, cheapest price 9, variant listing 7, the others within noise,
      86 left with every updater skipped (iteration, Elasticsearch update ~21 ms, events).
      The trunk backports above target updaters worth ~58 ms of 352, at most ~16% even if they
      removed them completely: not worth patching the lane.
    - With `SHOPWARE_ES_INDEXING_ENABLED=0` the updaters got slower (stream skipped 272–283 ms
      instead of 185–191 ms, reproduced after switching back). Cause not found; ES stays on.
    - **Skipping `product.stream` and rebuilding the mapping afterwards does not pay off.**
      `product_stream_mapping.indexer::iterate()` returns null and `product_stream.indexer` only
      rebuilds `api_filter`, so neither rebuilds the mapping. The rebuild is an empty upsert
      (`{id}`) of every product_stream, which queues one message per stream. All 337 streams
      with 4 workers: **1,950 s**, back to the same 744,749 rows. Three loadtest streams map
      372k, 211k and 161k products and page serially, so the largest stream sets the time.
    - **Parallel offset ranges** (disjoint ranges, one request loop each, no errors or
      deadlocks seen in 60 s windows), products/s:

        | Ranges | `product.stream` skipped | Full indexer |
        | ------ | ------------------------ | ------------ |
        | 1      | 282                      | ~142         |
        | 2      | 533                      |              |
        | 4      | 772                      | 461          |
        | 6      | 1,067                    |              |
        | 8      | 1,279                    |              |

        For 750k products `product.indexer` takes ~88 min sequential today, ~27 min with 4 ranges
        (full indexer), and ~10 min with 8 ranges and the stream skipped plus 32 min of mapping
        rebuild. **Next: run `product.indexer` in parallel ranges in `reindexShop`** (split the
        `auto_increment` range, stop each loop at the next range's start), and measure 8 ranges
        with the full indexer.

    - **331 of the 337 streams were our own leftovers** (`cross-sell-<categoryId>` from the 1k/10k
      runs of 2026-12-16, category deleted, no cross-selling, no matches). After deleting them
      (6 streams left, mapping unchanged at 744,749 rows) the full indexer on the same warm range
      takes **194–198 ms per batch instead of 352** (stream skipped: 188 ms). The stream cost was
      almost entirely the leaked streams; the cross-selling cleanup now deletes them.
- Still open from this run: storefront check in the browser, 250k cleanup, worker-restart reindex.

### 2026-12-21, lane 66 (OpenSearch on, MariaDB tuned), 500,000 products

Seed: electronics (~90 products), `blueprint scale --products=500000`, 50 slices of up to
10,080 products. The first 250k product IDs already existed from the 250k run (update, not
insert). 6 product streams (the leaked cross-sell streams were deleted). Run with
`./test-e2e.sh --sw-dev=66 --reuse=loadtest --skip-hydrate --languages=none`.

- **Scale to 500k: 0.4 s**, 442 MB cache on disk.
- **`generate` (upload + every processor per slice): ~56 min** for 500k products
  (08:46 → 09:42), 0 processor errors, 869,676 processed. About one slice of 10,080 per
  minute, slowing to ~2 min per slice for the last ones; new slices (26+) were no slower than
  the updated ones. The 250k run uploaded at 60-65 products/s.
- **test-e2e step 4** (`process` per processor group, again over all 50 slices) then ran
  until the `images` step, when **the VM ran out of memory and the kernel killed `mariadbd`**
  (3.0 GB RSS, `innodb_buffer_pool_size=2560M`). The podman VM has 16 GB and no swap and is
  shared with other lanes and other people's containers (~6 GB). With
  `innodb_flush_log_at_trx_commit=2` a process kill loses no committed data (only an OS crash
  does). Buffer pool lowered to 2048M.
- The remaining steps (images, digital/media product, cms-testing, theme) passed afterwards
  with 0 errors.
- **First real run of the parallel API reindex** (`reindexShop`, 4 ranges, full
  `product.indexer`, 1,489,199 product rows): ranges 1-3 finished after 381-415 s (1,000
  batches each); range 4 failed with a 502 after ~650 s. No OOM kill at that moment, but the
  VM had ~150 MB free. 15 min later the kernel OOM-killed OpenSearch (2.7 GB RSS, 2 GB heap).
  OpenSearch heap lowered to 1 GB. The container has no data volume, so the restart lost the
  product index.
- With `SHOPWARE_ES_INDEXING_ENABLED=1` the product indexer writes to OpenSearch in the same
  request: with the index gone every batch fails (`index_not_found_exception`). Order after
  losing OpenSearch: `es:index` first, then the DAL reindex.
- **12,302 `ProductIndexingMessage`s were queued during `generate`** (07:46-08:42 UTC),
  although every `_action/sync` sends `disable-indexing`. Some other write (single-entity
  request or a core subscriber) queues product indexing. Not found yet; they were deleted
  before inspecting the payload, because the full reindex follows anyway.
- **On a sw-dev lane test-e2e does not use `reindexShop`**: it runs
  `dal:refresh:index --use-queue` with `E2E_REINDEX_WORKERS` (6) workers at up to 1 GB PHP
  memory each, too much for this VM at 500k.
- **Second API reindex attempt** (after `es:index` via the queue with 3 workers, ~10 min of worker time for
  ~15k messages, and `es:create:alias`): 4 ranges ran for 6,440 s and indexed about 1.4M of the
  1.49M product rows (~230 rows/s, half of the 461/s benchmark without memory pressure and
  with an existing OpenSearch index). Then the kernel OOM-killed `mariadbd` a third time
  (another person's container held 6.4 GB, the VM had ~190 MB available).
  A phpstan run of another person (4 GB) caused the second kill in between.
- **Result: the 500k upload works (~56 min), but the shared 16 GB VM cannot hold MariaDB,
  OpenSearch and the reindex next to other people's work.** The shop is not fully indexed,
  verify and the browser check did not run.
- **1M needs a dedicated or bigger VM** (memory and disk, one VM restart agreed with the
  other lane owners), not more tuning of the generator.

#### 2026-12-24 retry: reindex on a quiet VM

Only the trunk lane was in use (VM ~8.3 GB available the whole time, no OOM kill). Pool
2048M, OpenSearch heap 1g. The OpenSearch product index survived the restarts this time
(`sw_product_1797857073`, alias set), so no `es:index` was needed.

- **`product.indexer` with 4 ranges: 1,489,199 rows in 2,931 s, ~508 rows/s** (second attempt
  under memory pressure: ~230 rows/s; 750k benchmark without OpenSearch: 461/s). MariaDB stayed
  at ~2.4 GB, OpenSearch at ~1.7 GB.
- **The ranges are unbalanced.** They split the `auto_increment` span (302 - 1,861,941) into
  equal parts, but earlier deletes left gaps: range 1 held 108,118 rows (done after ~760 s),
  ranges 2-4 held 450-465k rows each (~2,930 s). For 36 minutes only 3 ranges ran. Splitting
  by row count (quantiles of `auto_increment`) would give ~372k rows per range, ~2,350 s
  instead of ~2,930 s. Range completion is not logged either, so a finished range looks stuck.
- **`media.indexer` fails at 512 MB PHP memory** (`Allowed memory size of 536870912 bytes
  exhausted (tried to allocate 96473088 bytes)`). Cause, read in the 6.6 code: after each batch
  of 50 media, `MediaIndexer` dispatches `MediaIndexerEvent`, and
  `CacheInvalidationSubscriber::invalidateMedia` loads every product and variant that uses
  those media in one query (`product_media` left join `product` on `parent_id`). Scale copies
  share the seed's images (`imageSourceId`), so one media is used by up to 5,556 products
  (1,571 on average over 650 media); the first batch of 50 media returns **423,609 rows**.
  Real shops share images too (brand banners, placeholders), but rarely across thousands of
  products; not an upstream issue before checking real shops and prototyping (see the
  upstream rule). The `reindexShop` run stops at the first failing indexer, so every indexer
  after `media.indexer` did not run either.
- Finished the remaining 10 indexers (media, cms_page_media_usage, media_folder*, rule, flow,
  payment_method, promotion, theme) on the lane with
  `php -d memory_limit=2G bin/console dal:refresh:index --skip=<the 6 done>`: **3 min 9 s**.
- **Source of the queued `ProductIndexingMessage`s found and fixed** (`d308e19`): after each
  product upload, `unlinkRemovedProductOptions()` sent the `product_property` delete without
  `indexing-behavior`. Reproduced on lane 66: one such delete for a variant parent with 12
  variants, for a link that does not exist (`notFound`), still reports the product as written
  and queues one `ProductIndexingMessage` with the 12 variant IDs (`ProductIndexer::update`
  dispatches parent/child chunks to the bus even in synchronous mode). One delete per slice
  over all variant parents gives the ~12k messages seen during `generate`. Now sent with
  `disable-indexing` like the product upload.
- **Storefront (browser, both domains): usable.** Homepage 24 product boxes; category listing
  200 in ~480 ms with 7,011 pages; product page ~430 ms (8 images, buy button, reviews);
  variant parent from a late slice (auto_increment > 1.5M) 200 in ~510 ms with colour and
  material groups; search "tablet" 94,731 hits in ~680 ms; Testing > CMS (7 pages) and
  Testing > Products (simple, variant, digital, media) 200 in 200-370 ms; DE footer pages 200.
  **Deep listing pages still fail:** `?p=500` gives a 500: OpenSearch "Result window is too
  large, from + size must be less than or equal to: [10000] but was [12000]"
  (`BadRequest400Exception`, known from 250k). Page 20 works.
- **Verify passed:** 1,488,900 visible products, 85 categories, 4 promotions, features 10 pass
  and 4 skip (6.6 lacks them), child theme with colours, both domains 200. **But verify took
  64 min**, nearly all in the product step. Cause: four full passes over the catalog
  (count, fields, properties, images), ~12,000 requests. The offset paging is a small part: the
  `product_visibility` query grows from 0.04 s (page 1) to 0.15 s (page 2976).
- **Result: 500k with OpenSearch works end to end on lane 66** when the VM is not shared with
  heavy work: upload ~56 min, reindex ~52 min (product.indexer 49 min + the rest), storefront
  usable.
- **Fixes after the run (2026-12-25), measured in parts, not yet in a full 500k run:**
    - **Reindex ranges split by row count:** 372,299 / 372,300 / 372,300 / 372,300 rows on
      lane 66. Reading the count and boundaries takes ~11 s. Each range logs when it finishes.
    - **`reindexShop` skips `media.indexer`:** it only rebuilds `media.thumbnails_ro` from thumbnail
      rows the generator never writes, and Shopware's `ThumbnailService` calls the indexer itself
      after creating thumbnails. A failing indexer no longer stops the ones after it.
    - **Verify reads the products once:** one pass with prices, properties and media takes
      0.32 s (start) to 0.42 s (end) per page of 500, so ~18 min for 2,978 pages instead of ~64.
      Paging by `autoIncrement` was tried and dropped (~13% less time for a second code path).
      Keyset paging by `id` does not work over the Admin API: a range filter compares the hex ID
      with the binary column.

### Core issue: a review write reindexes the whole product (https://github.com/shopware/shopware/issues/24401)

- `ProductReviewDefinition::getParentDefinitionClass()` returns `ProductDefinition` (`:56-59`), so
  `EntityWriteResultFactory::resolveParents` adds the product to the written event and
  `ProductIndexer::update()` (`:90`) reindexes it fully: inheritance, variant listing, child count,
  categories, cheapest price, rating average (`:203`), search keywords, streams (`:222`), many-to-many
  ids, SEO URLs. A review only changes `rating_average`.
- `ProductStreamUpdater::updateProducts` (`:164-191`) runs one `searchIds` per product stream.
  Lane 66 has 337 streams (our cross-selling processor creates one per category).
- `indexing-skip` breakdown, one review re-upsert, n=10, product 52bdb89e…: all updaters 194 ms,
  without `product.stream` 108 ms, without stream + SEO 102 ms, all but rating average 61 ms,
  `disable-indexing` 55 ms. A second product measured by a subagent (n=15) gave the same picture.
- SQL (subagent, MariaDB slow log, 3 requests per mode): 487 statements with indexing vs 17
  without, 337 of them stream searches; slowest single statement 1.9 ms. No missing index.
- Trunk source has the same path (`ProductReviewDefinition:62-65`, stream updater still one search
  per stream, now skips unchanged mapping writes).
- Proposal: handle review writes with a light path (only `RatingAverageUpdater` + cache
  invalidation), and/or evaluate streams in one query or only streams whose filters reference
  changed fields.
- Our side: one stream per category makes every product write scale with the category count.
  Check whether cross-selling can share streams.
