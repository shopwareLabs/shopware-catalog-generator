# Agent Documentation

Internal documentation for AI agents working on this codebase.

## Runtime

This project uses **Bun** as the runtime instead of Node.js:

- Native TypeScript execution (no compilation for dev)
- Built-in test runner with `bun:test`
- Built-in HTTP server with `Bun.serve`
- Native fetch API (no axios)

**Key dependencies:** `zod` (schema validation), `openai` (API client), `sharp` (image post-processing — trim whitespace, resize to exact dimensions), `@shopware/api-client` (official Shopware client).

## Project Structure

```
src/
├── types/                    # All types - import from here
│   ├── AGENTS.md             # Types documentation
│   ├── index.ts              # Re-exports all types and schemas
│   ├── shopware.ts           # Shopware entities + Zod schemas
│   ├── blueprint.ts          # Blueprint types
│   ├── cost-estimate.ts      # Cost forecast types (ModelSelection, TokenUsage, CostEstimate)
│   ├── variant-settings.ts   # VariantSettings, VARIANT_SETTING_LIMITS, defaults + Zod schemas
│   ├── translation.ts        # Translation file + source types (TranslationFile, LanguageSelection)
│   ├── providers.ts          # AI provider interfaces (+ tokenLimit)
│   ├── cache.ts              # Cache configuration types
│   ├── export.ts             # Export types (ExportValidation, ExportResult)
│   ├── property-cache.ts     # Property cache types
│   ├── color.ts              # ColorFamily, ColorShade, LearnedColorShades
│   ├── template.ts           # Template metadata (generation.json, template.json) + Zod schemas
│   └── shopware-version.ts   # ShopwareVersion, ShopwareFeatureRequirement
│
├── shopware/                 # Shopware API operations
│   ├── AGENTS.md             # Shopware module documentation
│   ├── index.ts              # DataHydrator (combines all) + exports
│   ├── admin-client.ts       # Official @shopware/api-client wrapper
│   ├── api-helpers.ts        # Convenience methods (searchEntities, syncEntities, etc.)
│   ├── api-types.ts          # API type definitions
│   ├── client.ts             # Legacy auth, base client with fetch API
│   ├── sync.ts               # Sync operations
│   ├── hydrator.ts           # Create products/categories/SalesChannels
│   ├── export.ts             # Export/sync existing data + getExistingPropertyGroups
│   ├── storefront-check.ts   # Storefront domain checks (expects HTTP 200, injectable fetch)
│   ├── checkout-assignments.ts # Payment methods, shipping methods and countries of a generated SalesChannel
│   ├── tax.ts                # loadStandardTax (shop's default tax), netFromGross
│   ├── indexing.ts           # reindexShop: the shop's indexers synchronously after the processors
│   ├── version.ts            # Shopware version + feature flag detection, supports(feature)
│   ├── languages.ts          # SalesChannel languages, locale → translation file matching
│   ├── translation-payload.ts # Sync payloads that write translations per language
│   ├── order-deletion.ts     # deleteOrders: orders with documents, files, versions, state history
│   ├── order-batches.ts      # planOrderBatches: delete batches that keep the customer totals right
│   ├── store-dependents.ts   # Orders, customers, newsletter, reviews that block deleting a SalesChannel
│   ├── store-leftovers.ts    # Pages and theme of a store whose SalesChannel is gone
│   ├── store-media.ts        # Page, banner and theme images of a store: find, delete unused
│   └── cleanup.ts            # Delete operations (SalesChannel-centric)
│
├── providers/                # AI provider implementations
│   ├── AGENTS.md             # Provider documentation
│   ├── index.ts              # Exports + factory
│   ├── factory.ts            # Provider creation logic
│   ├── openai-provider.ts    # OpenAI (text + images)
│   ├── openai-compatible-provider.ts # Shared chat completions text provider (usage, error hook)
│   ├── pollinations-provider.ts   # Pollinations (text + images, pollen)
│   ├── ollama-provider.ts    # Ollama (local text, no key)
│   ├── local-image-provider.ts # Local images (stable-diffusion.cpp sd-server, OpenAI images API)
│   └── noop-provider.ts      # Disabled image provider
│
├── cli/                      # CLI command modules (main.ts delegates here)
│   ├── AGENTS.md             # CLI reference (all commands, flags, options)
│   ├── blueprint.ts          # blueprint create, hydrate, translate, fix, scale (thin wrappers)
│   ├── languages.ts          # --languages / TRANSLATION_LANGUAGES / interactive language prompt
│   ├── generate.ts           # generate (full pipeline), process (thin wrappers)
│   ├── image-fix.ts          # image fix - thin wrapper
│   ├── template.ts           # template metadata - thin wrapper
│   ├── command.ts            # runCliCommand: CLI flags → command spec params
│   └── shared.ts             # CLIError, validation helpers, executePostProcessors
│
├── blueprint/                # Blueprint-based generation
│   ├── AGENTS.md             # Blueprint module documentation
│   ├── index.ts              # Re-exports all blueprint modules
│   ├── generator.ts          # Generate blueprint structure (no AI)
│   ├── hydrator.ts           # Orchestrates category + product hydration
│   ├── fix-placeholders.ts   # Fix incomplete hydration (placeholder names)
│   ├── variant-resolver.ts   # Variant configuration resolution via cache + AI
│   ├── cost-estimator.ts     # Hydration cost forecast (tokens, images, USD)
│   ├── variant-settings.ts   # Variant settings: resolve, assign variant products, pick, cap, re-pick
│   ├── color-system.ts       # Colour system: shades in "Color", families in "Color family" (no AI)
│   ├── property-synonyms.ts  # Merge property groups that name the same thing ("Outlet" / "Outlets")
│   ├── price-display.ts      # One product per product box price line (list, regulation, From, ...)
│   ├── admin-demo-data.ts    # applyAdminDemoData: demo customers + orders for the administration (no AI)
│   ├── customers.ts          # planCustomers, resolveSignUpDate (seeded per store)
│   ├── orders.ts             # planOrders, resolveOrderDate (dates relative to the upload)
│   ├── order-stock.ts        # Line items within the stock, variantOptionsAt
│   ├── scale.ts              # scaleCatalog: copy a hydrated seed to N products (load tests, no AI)
│   └── hydrators/            # Specialized hydration modules
│       ├── index.ts          # Re-exports all hydrators
│       ├── category.ts       # Category names/descriptions via AI
│       ├── product.ts        # Product content via AI (parallel branches)
│       ├── cms.ts            # CMS blueprint generation and AI text hydration
│       ├── image.ts          # Product/category/CMS/theme image pre-generation
│       ├── variant-images.ts # Recolour parent images per colour variant (editImage)
│       ├── translation.ts    # AI translation pass (native-sounding, per locale, reuses unchanged)
│       ├── color-shades.ts   # AI hex + family for unknown shade names (store context)
│       ├── theme.ts          # AI brand color generation
│       ├── prices.ts         # Realistic prices (AI price range per product, seeded roll)
│       ├── packaging.ts      # A few products in fitting packs (reference price line)
│       ├── manufacturers.ts  # Fictional brands per category branch (one AI call per store)
│       └── names.ts          # Unique product names, variant values out of parent names
│
├── post-processors/          # Post-processors (parallel execution)
│   ├── AGENTS.md             # Post-processor documentation
│   ├── index.ts              # Interface, registry, ordered runner
│   ├── cms/                  # CMS demo page processors
│   │   ├── AGENTS.md         # CMS processor documentation
│   │   ├── index.ts          # Re-exports all CMS processors
│   │   ├── base-processor.ts # Abstract base class for CMS processors
│   │   ├── home-processor.ts # Homepage layout (root category)
│   │   ├── cms-page-loader.ts # loadCmsPage: one store CMS page with its slots (home, translations)
│   │   ├── text-processor.ts # Text elements demo page
│   │   ├── images-processor.ts # Image elements demo page
│   │   ├── video-processor.ts # Video elements demo page
│   │   ├── text-images-processor.ts # Text & Images demo page
│   │   ├── commerce-processor.ts # Commerce elements demo page
│   │   ├── form-processor.ts # Form elements demo page
│   │   ├── footer-pages-processor.ts # Shared footer and legal pages
│   │   ├── price-display-category.ts # Testing > Products > Price display listing
│   │   └── testing-processor.ts # Orchestrator (Testing hierarchy)
│   ├── cross-selling-processor.ts # Category-based cross-selling
│   ├── customer-processor.ts     # Demo logins + planned customers, B2B group, cleanup
│   ├── planned-customers.ts  # Upload blueprint.customers, find our customers in Shopware
│   ├── demo-tags.ts          # Create and clean up tags of demo customers and orders
│   ├── digital-product-processor.ts # Digital product with download
│   ├── media-product-processor.ts # Media Showcase product (3D models + videos)
│   ├── image-processor.ts    # Multi-view product image generation
│   ├── category-image-processor.ts # Category banner images
│   ├── image-utils.ts        # Shared image utilities
│   ├── shared-product-images.ts # Link source images to scale copies in bulk (imageSourceId)
│   ├── processor-utils.ts    # errorMessage, syncWithRetry (deadlocks), syncInChunks (250 rows per sync), skipFlows
│   ├── order-prices.ts       # calculateOrderPrices: order amounts like Shopware's cart (pure)
│   ├── order-payload.ts      # buildOrderPayload: sync row of a demo order (pure)
│   ├── order-references.ts   # Bulk lookups for demo orders (buyers, products, states, methods)
│   ├── order-processor.ts    # Upload blueprint.orders, complete one per customer, cleanup
│   ├── manufacturer-processor.ts # Fictional manufacturer creation
│   ├── promotion-processor.ts # Demo promotion codes (WELCOME10, SUMMER20, SAVE15, FREESHIP)
│   ├── variant-processor.ts  # Variant product creation
│   ├── variant-reconcile.ts  # Plan missing/stale variants of half-created variant products
│   ├── variant-listing.ts    # variantListingConfig per variant parent (price display roles)
│   ├── variant-image-processor.ts # Colour images + gallery per colour variant
│   ├── review-processor.ts   # Variable review counts, spread across SalesChannel languages
│   ├── translation-processor.ts # Writes cached translations (no AI)
│   └── theme-processor.ts    # Child theme with brand colors + media
│
├── fixtures/                 # Reusable data configurations
│   ├── AGENTS.md             # Fixtures documentation
│   ├── index.ts              # Re-exports all fixtures
│   ├── types.ts              # Fixture type definitions
│   ├── cms/                  # CMS page fixtures
│   │   ├── index.ts          # Re-exports all CMS fixtures
│   │   ├── testing-placeholder.ts # Testing entry page
│   │   ├── welcome.ts        # CMS Element Showcase page
│   │   ├── text.ts           # Text elements page
│   │   ├── images.ts         # Image elements page
│   │   ├── video.ts          # Video elements page
│   │   ├── text-images.ts    # Text & Images page
│   │   ├── commerce.ts       # Commerce elements page
│   │   ├── form.ts           # Form elements page
│   │   └── home-listing.ts   # Home listing page (root category)
│   ├── color-images/         # SVG color swatch images
│   ├── custom-fields.ts      # Product custom field set (catalog_generator)
│   ├── demo-customers.ts     # Demo customer accounts + B2B group
│   ├── digital-products.ts   # Gift card fixture (GIFT_CARD_50)
│   ├── footer-navigation.ts  # Footer category trees + legal pages (cms-footer-pages)
│   ├── media-showcase.ts     # Media Showcase product + gallery files (GLB, MP4)
│   ├── media/                # Licence-safe 3D models and videos (see LICENSES.md)
│   ├── locale-currencies.ts  # Locale → currency, DEFAULT_DOMAIN_LOCALES (de-DE)
│   ├── model-pricing.ts      # OpenAI list prices for the cost forecast (PRICING_AS_OF)
│   ├── packaging-units.ts    # Units + packaging options (reference prices)
│   ├── promotions.ts         # Demo promotions (WELCOME10, SUMMER20, SAVE15, FREESHIP)
│   ├── customer-data.ts      # Fictional names, streets and companies per country (demo customers)
│   ├── order-data.ts         # Order state combinations, hours, comments, tags (demo orders)
│   ├── color-families.ts     # 16 colour families for the listing filter (fixed translations)
│   ├── property-groups.ts    # Curated shades (name, hex, family) + aliases
│   ├── review-data.ts        # Reviewer names, review templates, buildProductReviews (seeded)
│   ├── shopware-features.ts  # Feature → first Shopware version (version gating)
│   └── translatable-texts.ts # Fixture texts that are translated with the catalog
│
├── templates/                # Pre-generated catalog templates
│   ├── AGENTS.md             # Templates documentation
│   ├── index.ts              # Exports
│   └── fetcher.ts            # TemplateFetcher for cloning template repo
│
├── utils/                    # Utility functions
│   ├── AGENTS.md             # Utilities documentation
│   ├── index.ts              # Re-exports all utilities
│   ├── validation.ts         # Subdomain validation
│   ├── blueprint-validation.ts # Validate blueprints before sync (duplicates, placeholders)
│   ├── retry.ts              # executeWithRetry, sleep, rate limit handling
│   ├── strings.ts            # normalizeString, stripHtml, capitalizeString, createShortHash, generateNumericHash
│   ├── category-tree.ts      # countCategories, getLeafCategories, etc.
│   ├── property-collector.ts # Collect, deduplicate, merge properties
│   ├── concurrency.ts        # ConcurrencyLimiter for parallel processing
│   ├── color-palette.ts      # HEX color values, fuzzy matching
│   ├── color-normalize.ts    # normalizeColorName, resolveShade, estimateShade, familyFromHex
│   ├── image-compress.ts     # compressImage (WebP q80 before caching, single lossy pass)
│   ├── image-format.ts       # detectImageFormat (magic bytes → extension + mime type)
│   ├── image-prompt.ts       # withFictionalBranding (no real trademarks in images)
│   ├── generator-version.ts  # getGeneratorInfo (package.json version + git commit)
│   ├── uuid.ts               # UUID generation, deterministicUUID(seed), productNumberFor (AI-XXXXXXXXXX), orderNumberFor (DEMO-XXXXXXXXXX)
│   ├── seeded-random.ts      # Deterministic PRNG (stable reviews, demo customers and orders), weighted picker
│   ├── arrays.ts             # Array utilities (randomPick, etc.)
│   ├── shopware-request.ts   # Shopware API request helpers
│   ├── clone.ts              # cloneDeep - typed structuredClone wrapper
│   └── logger.ts             # File-based logging (logs/ folder)
│
├── services/                 # Shared application logic (CLI, MCP and server)
│   ├── AGENTS.md             # Services documentation
│   ├── blueprint-service.ts  # createBlueprint, hydrateBlueprint, fixBlueprint
│   ├── generate-service.ts   # runGenerate (one pipeline for CLI, MCP, server), runProcessorsForSalesChannel
│   ├── scale-service.ts      # scaleBlueprint: load-test catalog from a hydrated seed store (no AI)
│   ├── image-fix-service.ts  # fixProductImages, fixCategoryImages, fixCmsImages, fixThemeImages
│   ├── translation-service.ts # parseLanguageSelection, resolveTargetLocales, translateBlueprint
│   ├── template-service.ts   # template.json: generation log, lane results, template metadata
│   ├── commands.ts           # Command specs (params + run) shared by CLI and MCP
│   ├── cache-service.ts      # listCache, clearCache, listTrash, restoreFromTrash, emptyTrash
│   ├── cleanup-service.ts    # cleanupSalesChannelData, cleanupGlobal (injectable Shopware)
│   ├── store-dependents-report.ts # Cleanup output: orders and customers added by hand
│   ├── generate-request.ts   # buildGenerateRequest, generateRequestParams (input → options, all surfaces)
│   ├── variant-params.ts     # variantSettingParams (MCP tools + server body)
│   └── shopware-context.ts   # ShopwareConnection, connectShopware, createProcessorDeps
│
├── server/                   # HTTP server infrastructure
│   ├── AGENTS.md             # Server documentation
│   ├── index.ts              # Exports ProcessManager + types
│   ├── generate-route.ts     # POST /generate → runGenerate (thin wrapper)
│   ├── routes.ts             # Request handler: POST /generate, GET /status/:id, GET /health
│   └── process-manager.ts    # Background task management
│
├── crawlers/                 # Website crawling for store inspiration
│   ├── AGENTS.md             # Crawler documentation
│   ├── index.ts              # Exports crawlForInspiration, InspirationData, InspirationDataSchema
│   ├── types.ts              # InspirationData + ExampleProduct types with Zod schemas
│   ├── site-crawler.ts       # crawlForInspiration(url, options): fetches URL, assembles InspirationData
│   ├── page-classifier.ts    # classifyPage: product, category, cms or unknown
│   └── extractors/           # Cheerio-based HTML extractors
│       ├── index.ts          # Re-exports all extractors
│       ├── image-color.ts    # Brand color extraction from brand images (apple-touch-icon, SVG, PNG)
│       ├── json-ld.ts        # Extract schema.org JSON-LD (BreadcrumbList, Product, Organization)
│       ├── meta.ts           # Extract theme-color, og:description, CSS vars, nav categories
│       └── sitemap.ts        # discoverFromSitemap, sampleUrls (page URLs from sitemap.xml)
│
├── mcp/                      # MCP server for Cursor AI integration
│   ├── AGENTS.md             # MCP server documentation
│   ├── index.ts              # MCP server entry point (stdio transport)
│   └── tools/                # Tool definitions by category
│       ├── index.ts          # Re-exports all tools
│       ├── command-tool.ts   # registerCommandTool (specs from services/commands.ts)
│       ├── blueprint.ts      # blueprint_create, blueprint_hydrate, blueprint_estimate, blueprint_translate, blueprint_fix, blueprint_inspire, blueprint_scale
│       ├── generate.ts       # generate, process, list_processors
│       ├── image-fix.ts      # image_fix (regenerate product/category/CMS/theme images)
│       ├── template.ts       # template_metadata
│       ├── cache.ts          # cache_list, cache_clear, cache_trash, cache_restore, cache_empty_trash
│       └── cleanup.ts        # cleanup, cleanup_media, cleanup_unused_props, cleanup_unused_options, list_saleschannels
│
├── cache.ts                  # DataCache class (+ blueprint storage)
├── image-cache.ts            # ImageCache (product/category/CMS/property media)
├── property-cache.ts         # PropertyCache (store-scoped property caching)
├── main.ts                   # CLI entry point (subcommand-based)
├── server.ts                 # HTTP server entry (Bun.serve)
├── cache-cli.ts              # Cache management CLI
├── cleanup-cli.ts            # Cleanup CLI (+ manufacturer cleanup)
└── migrate-variants.ts       # Variant migration script

scripts/
├── lint-no-cast.ts           # Custom lint rule: no type casting
├── validate-crawlers.ts      # bun run test:crawlers: crawl known stores, check expectations
├── crawler-validation.ts     # Pure parts of validate-crawlers (checks, table output)
├── compress-images.ts        # bun run images:compress: recompress an existing cache (WebP q80)
├── image-recompress.ts       # Pure parts of compress-images (recompress + colour image hashes)
└── reset-templates-history.sh # Squash the history of the templates repo

tests/
├── unit/                     # Unit tests (mirrors src/ structure, see tests/AGENTS.md)
│   ├── blueprint/            # Blueprint tests (+ hydrators/)
│   ├── cli/                  # CLI modules + main.ts arg parser
│   ├── crawlers/             # Crawler tests (classifier, extractors, sitemap, site-crawler)
│   ├── e2e/                  # Unit tests for the e2e feature checks
│   ├── fixtures/             # Fixture tests
│   ├── mcp/                  # MCP tool tests
│   ├── post-processors/      # Post-processor tests (+ cms/)
│   │   └── no-ai-in-processors.test.ts  # Architectural: no AI calls in post-processors
│   ├── providers/            # Provider tests
│   ├── scripts/              # scripts/ tests
│   ├── server/               # Server tests
│   ├── services/             # Service tests (+ CLI/MCP/server parity tests)
│   ├── shopware/             # Shopware client tests
│   ├── templates/            # Template tests
│   ├── utils/                # Utility tests
│   └── *.test.ts             # Root-level src/ file tests (cache, image-cache, property-cache, ...)
├── integration/              # Integration tests (blueprint, inspiration files, MCP smoke + CLI)
├── e2e/                      # E2E tests
│   ├── verify.ts             # API verification script
│   ├── product-tally.ts      # tallyProducts: one pass over all products for every count in verify.ts
│   ├── checks/               # Feature checks, skipped when the shop lacks the feature
│   └── browser-checks.md     # Browser verification guide
├── helpers/                  # Shared test factories
│   ├── blueprint-factory.ts  # createTestProduct, createTestCategory, createTestBlueprint
│   ├── fetch-mock.ts         # mockFetch (stubs globalThis.fetch)
│   ├── image-factory.ts      # createUncompressedImage (large lossless test image)
│   ├── post-processor-context.ts # createTestContext — builds PostProcessorContext with mocks
│   ├── recording-services.ts # recordingServices (parity tests)
│   └── translation-factory.ts # Test languages + createTranslationFile
└── mocks/                    # Test mocks
    ├── index.ts              # Re-exports + createMockProductMetadata
    ├── admin-client.mock.ts  # createMockAdminClient, createMockAdminClientWithInvoke
    ├── api-helpers.mock.ts   # createMockApiHelpers, MockApiHelpers
    ├── data-cache.mock.ts    # MockDataCache, MockImageCache, createMockDataCache
    ├── text-provider.mock.ts # MockTextProvider, createMockTextProviderWithProducts
    └── image-provider.mock.ts # MockImageProvider, EditingImageProvider, FailingImageProvider, SlowImageProvider
```

## Module Documentation

Detailed documentation for each module is in their respective folders:

- **[src/blueprint/AGENTS.md](src/blueprint/AGENTS.md)** - Blueprint generator, hydrator, variant resolver, hydration flow
- **[src/cli/AGENTS.md](src/cli/AGENTS.md)** - CLI command reference (all commands, flags, options)
- **[src/crawlers/AGENTS.md](src/crawlers/AGENTS.md)** - Website crawler for store inspiration (cheerio, JSON-LD, meta extractors)
- **[src/fixtures/AGENTS.md](src/fixtures/AGENTS.md)** - Static data configurations (CMS pages, reviews, properties, promotions)
- **[src/mcp/AGENTS.md](src/mcp/AGENTS.md)** - MCP server for Cursor AI integration, adding tools
- **[src/post-processors/AGENTS.md](src/post-processors/AGENTS.md)** - Post-processor system, registry, cleanup, adding new processors
- **[src/providers/AGENTS.md](src/providers/AGENTS.md)** - AI provider interfaces, concurrency settings, adding new providers
- **[src/server/AGENTS.md](src/server/AGENTS.md)** - HTTP server, ProcessManager, background tasks, API endpoints
- **[src/services/AGENTS.md](src/services/AGENTS.md)** - Shared application logic for CLI and MCP (blueprint, generate, image-fix services)
- **[src/shopware/AGENTS.md](src/shopware/AGENTS.md)** - Shopware API client, hydrator, cleanup, official client wrapper
- **[src/templates/AGENTS.md](src/templates/AGENTS.md)** - Pre-generated catalog templates, template fetching
- **[src/types/AGENTS.md](src/types/AGENTS.md)** - Centralized types, Zod schemas, conventions
- **[src/utils/AGENTS.md](src/utils/AGENTS.md)** - Shared utilities (retry, strings, logging, cloneDeep, etc.)

## Architecture

### 3-Phase Pipeline

The architecture uses a 3-phase pipeline for faster generation:

1. **Phase 1: Blueprint Generation** - Create structure WITHOUT AI (instant)
2. **Phase 2: AI Hydration** - Fill blueprint with AI-generated text AND images (parallel when supported)
3. **Phase 3: Shopware Upload + Post-processors** - Upload cached data, run parallel processors (fast, no AI)

**Expected times for 90 products (text-only hydration):**

Historical estimates below predate the cost-focused GPT-6 Luna default. Luna was slower
than GPT-4.1 in the [small live model benchmark](docs/model-benchmark-2026-09-23.md).

| Provider              | Processing    | Time   |
| --------------------- | ------------- | ------ |
| OpenAI                | Parallel (5x) | ~5 min |
| Pollinations (sk\_\*) | Parallel (5x) | ~5 min |

**Full hydration with images (~270 product + ~20 CMS + category banners):**

| Provider              | Image Model      | Quality | Processing     | Time       |
| --------------------- | ---------------- | ------- | -------------- | ---------- |
| OpenAI                | gpt-image-1-mini | low     | Parallel (10x) | ~8-12 min  |
| OpenAI                | gpt-image-1-mini | medium  | Parallel (10x) | ~12-18 min |
| OpenAI                | gpt-image-1.5    | medium  | Parallel (10x) | ~20-25 min |
| Pollinations (sk\_\*) | flux             | -       | Parallel (5x)  | ~15-20 min |
| Pollinations (sk\_\*) | zimage           | -       | Parallel (5x)  | ~10-15 min |

> All AI generation (text + images) happens in Phase 2 (hydration). Phase 3 only uploads cached data to Shopware, typically completing in 1-3 minutes.

**Resilient hydration:** If Phase 2 fails mid-way (e.g., API credits exhausted), the pipeline is self-healing. `ProductHydrator` throws on total branch failure to prevent saving a broken blueprint. If a broken hydrated blueprint is found on disk from a previous failed attempt, `generate` automatically deletes it and re-runs hydration. The `isIncompleteHydration()` utility detects these recoverable failures (no products, no categories).

```
Phase 1: Blueprint          Phase 2: AI Hydration           Phase 3: Upload (no AI)
(instant, no AI)             (text + images)                 (cached data only)

Blueprint Generator          Text AI Calls                   Upload to Shopware
       │                          │                               │
       ▼                          ▼                          ┌────┼────┐
  blueprint.json ──────▶  hydrated-blueprint.json            │    │    │
                               │                             ▼    ▼    ▼
                               ▼                          Images  Mfr  Reviews
                         Image AI Calls                   Upload  Proc Proc
                               │
                               ▼
                          Image Cache ──────────────────▶
```

### SalesChannel-Centric Model

The architecture is centered around SalesChannels:

1. **Blueprint Creation**: Generate complete structure (categories, products) without AI
2. **AI Hydration**: Fill with names, descriptions, properties via multiple AI calls
3. **Shopware Upload**: Create SalesChannel, categories, products, property groups
4. **Post-processors**: Run image, manufacturer, review, variant processors in parallel

```typescript
// Generation flow
const generator = new BlueprintGenerator();
const blueprint = generator.generateBlueprint("music", "Musical instruments and accessories for musicians of all levels");

const hydrator = new BlueprintHydrator(textProvider);
const hydratedBlueprint = await hydrator.hydrate(blueprint, existingProperties);

// Upload to Shopware
await dataHydrator.createSalesChannel({ name: "music", ... });
await dataHydrator.createCategoryTree(categories, rootId, salesChannelId);

// Run post-processors
await runProcessors(context, ["images", "manufacturers", "reviews"]);
```

### Multi-Domain SalesChannels

Every SalesChannel is created with an English domain plus one domain per non-English locale
(`DEFAULT_DOMAIN_LOCALES`, currently `de-DE`, plus any locale requested with `--languages`).
The default setup looks like this:

| Domain             | Language                  | Currency | Snippet Set      |
| ------------------ | ------------------------- | -------- | ---------------- |
| `{name}.{host}`    | English (from Storefront) | USD      | English          |
| `{name}-de.{host}` | German (`de-DE`)          | EUR      | German (`de-DE`) |

**Graceful fallback**: If a locale's language or snippet set is not installed in Shopware, a warning is logged and that domain is skipped. The English/USD domain is always created.

**Currency**: USD is used as the primary display currency for the SalesChannel. If USD is not found in Shopware, the Storefront's default currency is used as fallback. Product prices always use the **system base currency** (`factor = 1`, typically EUR) via `getDefaultCurrencyId()`, which Shopware's `PriceFieldSerializer` validates against.

All domains are created in a single `sync` call with the SalesChannel:

```typescript
// Domain resolution in createSalesChannel()
const [storefront, usdResult, rootCategory] = await Promise.all([
    this.getFullSalesChannel("Storefront"),
    this.getCurrencyId("USD").catch(() => null), // null → fallback to storefront
    this.createRootCategory(sanitizedName),
]);
// buildSalesChannelDomains(): English domain + one per domainLocales(input.locales)
// (DEFAULT_DOMAIN_LOCALES + requested, English excluded). Per locale, language, snippet set
// and currency are looked up in parallel; a missing language or snippet set skips the domain.
```

New lookup methods on `ShopwareClient`:

- `getLanguageId(localeCode: string): Promise<string | null>` — searches `language` by `locale.code`
- `getSnippetSetId(iso: string): Promise<string | null>` — searches `snippet_set` by `iso`

The subdomain suffix is the language (`-de`), or the full locale (`-de-ch`) when two locales
share a language. The currency per locale comes from `src/fixtures/locale-currencies.ts`.

### Translations (multi-language catalogs)

English is always generated first. A separate AI pass then translates the hydrated catalog
per locale, with a prompt that asks for copy a native speaker would write, not a 1:1
translation. Product names are localized where that is natural (generic descriptive names)
and kept where they work as brand or model names. Formality (du/Sie, tu/vous) is picked once
per locale by the AI and can be overridden with `--formality`.

```
hydrated-blueprint.json ──▶ blueprint translate ──▶ translations/{locale}.json
                                                          │
generate / process ──▶ translations + reviews processors ◀┘ (no AI)
```

- **What is translated:** products (name, description, pack units), categories,
  property groups and options, manufacturers, AI CMS texts, the homepage, promotion names,
  units, footer categories, image alt texts (products, category banners), other fixture texts
  and reviews. Testing navigation category names stay English. Product meta title and
  description (and the OG fields) are not sent to the AI: the upload derives them from the
  translated name and description like English does (`deriveProductSeoMeta`, max 70/160
  characters), so they stay within Shopware's 255-character limit.
- **Target locales:** `--languages=de-DE,fr-FR`, `all` (every non-English language of the
  existing SalesChannel, or `DEFAULT_DOMAIN_LOCALES` for a new one) or `none`.
  `TRANSLATION_LANGUAGES` sets the default. Without either, `generate` shows the forecast
  and asks in a terminal; outside a terminal it stays English only.
- **Re-runs are cheap:** every entry stores a hash of its English source. Unchanged entries
  are reused, only new or changed texts are sent to the AI (`--force` re-translates all).
- **Cost:** `blueprint estimate --languages=...` and the translate command print a
  forecast first, like hydration.
- **Upload:** the `translations` processor writes entity translations for each SalesChannel
  language that has a translation file. English languages get the English source.
- **Reviews:** a `product_review` has exactly one language, so review _i_ is written in
  language _i % n_. Review IDs are deterministic, so re-runs upsert the same rows. Products
  with reviews from older runs (random IDs) are skipped with a cleanup hint.

### Price display (product box price lines)

The storefront product box (`component/product/card/price-unit.html.twig`) hides some price
lines behind others: a regulation price hides the list price, a "From" price hides both.
`applyPriceDisplay()` (`src/blueprint/price-display.ts`, no AI) gives each line its own product
and stores the role in `metadata.priceDisplay`:

| Role                     | Line in the box                       | Set up by                                       |
| ------------------------ | ------------------------------------- | ----------------------------------------------- |
| `reference-price`        | Content and reference price           | Pack unit (`--only=packaging` if none)          |
| `list-price`             | Struck-through list price, "x% saved" | Sale with `salePriceStyle: "list-price"`        |
| `regulation-price`       | "Previously" with a percentage        | Sale with `salePriceStyle: "regulation-price"`  |
| `tiered-price`           | "From", advanced prices               | Quantity tiers on the "Always valid" rule       |
| `variant-parent-price`   | "From", variants                      | `variantListingConfig.displayParent` (variants) |
| `variant-cheapest-price` | "Variants from"                       | `mainVariantId` = most expensive variant        |

- Sale products are split 50/50 (seeded by product ID) into list price only and list price plus
  regulation price (`metadata.salePriceStyle`). Older blueprints get the style at `generate`.
- Variant roles only go to parents whose variants differ in price.
- It runs after hydration and in `generate` (older blueprints and templates), like the colour system.
- `cms-testing` lists the role products under Testing > Products > Price display, so one listing
  page shows every line. The `price-display` E2E check verifies the Shopware data per role.
- Not product data: the add-to-cart button needs `core.listing.allowBuyInListing`, and the net
  tax notice shows when logged in as a B2B demo customer (`displayGross: false`).

### Shopware Version Gating

The generator supports Shopware 6.6 and newer. 6.5 is best-effort: it runs, but a warning
is logged. The connected shop's version and active feature flags are detected once per run:

- Version from `GET /api/_info/version`. Branch and trunk checkouts report
  `<major>.<minor>.9999999.9999999-dev`, which sorts after every release of that minor.
- Active flags from `GET /api/_action/feature-flag` (6.6+, 6.5 has none). A 6.7 dev build
  running with `v6.8.0.0` active is the only way to tell a 6.8 lane from trunk.

Every optional feature is listed once in `src/fixtures/shopware-features.ts` with the
first release that supports it (and optionally a flag that enables it earlier):

```typescript
// Upload code and post-processors
if (context.shopware.supports("productType")) {
    payload.type = product.type;
}
```

**Rule:** blueprints and templates always store every field. Fields are only left out at
upload time, so one template works on every Shopware version. If the version cannot be read,
every version check passes (previous behaviour) and a warning is printed.

Check the Shopware source before adding a feature (`#[Entity(since: ...)]`, `new Since(...)`,
or `git tag --contains` on the commit that added the field).

### Post-Processor System

Post-processors run after initial Shopware upload for resource-intensive tasks:

```typescript
interface PostProcessor {
    readonly name: string;
    readonly description: string;
    readonly dependsOn: string[]; // Dependency ordering
    process(context: PostProcessorContext): Promise<PostProcessorResult>;
}

interface PostProcessorContext {
    salesChannelId: string;
    salesChannelName: string;
    blueprint: HydratedBlueprint;
    cache: DataCacheApi;
    textProvider?: TextProvider;
    imageProvider?: ImageProvider;
    api: ShopwareApi; // Required — all API calls must go through this
    shopware: ShopwareCapabilities; // Version + feature flags of the connected shop
    options: PostProcessorOptions;
}

interface PostProcessorOptions {
    batchSize: number;
    dryRun: boolean;
    activeProcessors?: string[]; // Populated by runProcessors() — use for conditional rendering
}
```

**Available processors:**

| Processor          | Description                                      | Dependencies                                                                   |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `cms-home`         | Homepage layout on root category                 | `customers`, `promotions`, `cross-selling`                                     |
| `cms-text`         | Text elements demo page                          | none                                                                           |
| `cms-images`       | Image elements demo page                         | none                                                                           |
| `cms-video`        | Video elements demo page                         | none                                                                           |
| `cms-text-images`  | Text & Images demo page                          | none                                                                           |
| `cms-commerce`     | Commerce elements demo page                      | `images`                                                                       |
| `cms-form`         | Form elements demo page                          | none                                                                           |
| `cms-footer-pages` | Shared footer and legal pages                    | none                                                                           |
| `cross-selling`    | Category-based cross-selling via product streams | none                                                                           |
| `customers`        | Demo logins, planned customers, B2B group        | none                                                                           |
| `images`           | Upload pre-generated product/category images     | none                                                                           |
| `manufacturers`    | Fictional manufacturer creation                  | none                                                                           |
| `orders`           | Demo orders of the last 12 months                | `customers`, `variants`, `promotions`                                          |
| `promotions`       | Tiered pricing and promotion codes               | none                                                                           |
| `reviews`          | Long-tail review counts (half the products none) | none                                                                           |
| `theme`            | Child theme with brand colors, logo, favicon     | none                                                                           |
| `variants`         | Variant product creation                         | `manufacturers`                                                                |
| `variant-images`   | Colour images and gallery per colour variant     | `variants`, `images`                                                           |
| `translations`     | Write cached translations per language (no AI)   | `manufacturers`, `variants`, `cms-*`, `images`, `variant-images`, `promotions` |
| `digital-product`  | Digital product with download                    | none                                                                           |
| `media-product`    | Product with 3D models + videos (6.6+)           | none                                                                           |
| `cms-testing`      | Testing category hierarchy                       | cms-\*, digital-product, media-product                                         |

**Indexing:** the product upload (syncs of 250, 4 in parallel) and every processor `_action/sync` send `indexing-behavior: disable-indexing`
(product upload 57 → 616 inserted products/s on lane 66). `runProcessors()` then runs the
indexers of the shop synchronously (also when `generate` skips the processors) (`src/shopware/indexing.ts`), so the import is done and
indexed when `generate` / `process` returns, without message queue workers. The reindex covers
the whole shop (~4 min at 30k products on 6.6). `product.indexer` runs in `PRODUCT_INDEX_RANGES` (4)
parallel offset ranges of equal row count (142 → 461 products/s at 750k rows on 6.6), the others one after another.
`media.indexer` is skipped (`SKIPPED_INDEXERS`): an import does not need it, and with shared images it
exceeds PHP's memory limit. A failing indexer does not stop the later ones. A failed reindex is an
`indexing` error result that names every failed indexer.

**Bulk writes:** processors write many rows with `syncInChunks()` (250 rows per sync, deadlock
retry), never one sync per product. Load existing rows for many IDs with `searchAllByEqualsAny()`.

Processors run in parallel when possible, respecting dependencies:

```typescript
await runProcessors(context, ["images", "manufacturers", "reviews"]);
// Runs: manufacturers → (images, reviews in parallel)
```

See [src/post-processors/cms/AGENTS.md](src/post-processors/cms/AGENTS.md) for CMS processor details.

### Provider System

Providers implement `TextProvider` or `ImageProvider` interfaces:

```typescript
interface TextProvider {
    generateCompletion(messages: ChatMessage[], schema?: z.ZodTypeAny): Promise<string>;
    readonly isSequential: boolean; // Rate limit handling
    readonly maxConcurrency: number; // Parallel processing limit
    readonly name: string;
    readonly tokenLimit: number; // For payload chunking
}

interface ImageProvider {
    generateImage(prompt: string, options?: ImageGenerationOptions): Promise<string | null>;
    readonly isSequential: boolean;
    readonly maxConcurrency: number;
    readonly name: string;
}

interface ImageGenerationOptions {
    width?: number; // Desired width in pixels
    height?: number; // Desired height in pixels
}
```

Providers may ignore `width`/`height` if they use a fixed size or prefer their own defaults.

**Provider concurrency settings:**

| Provider              | maxConcurrency | Notes                                          |
| --------------------- | -------------- | ---------------------------------------------- |
| OpenAI                | 5              | High rate limits                               |
| Pollinations (sk\_\*) | 5              | Limits per model (images: 60/min), 429 retried |
| Ollama (local)        | 1              | `AI_CONCURRENCY`, match `OLLAMA_NUM_PARALLEL`  |

Factory in `providers/factory.ts` creates providers from env vars:

- `AI_PROVIDER`: openai | pollinations | ollama (`github-models` was retired on 2026-07-30 and throws a clear error)
- `IMAGE_PROVIDER`: openai | pollinations | local | none (auto-detected if not set; `none` for ollama)
- `IMAGE_QUALITY`: low | medium | high | auto (OpenAI only, default: low)

OpenAI text defaults to `gpt-6-luna` with reasoning disabled. Set `AI_MODEL=gpt-4.1-2025-04-14`
for the previous model. Images remain `gpt-image-1-mini` / low; `gpt-image-2.5-flare`
is an optional, higher-cost alternative. See [live benchmark](docs/model-benchmark-2026-09-23.md).

**Image provider auto-detection:** When `IMAGE_PROVIDER` is not set:

- `pollinations` with `sk_*` key → Pollinations images with the same key
- `openai` → OpenAI images (paid)
- `ollama` → none (Ollama cannot generate images; `IMAGE_PROVIDER=local` adds local images)

**Ollama** (`AI_PROVIDER=ollama`) runs text on a local model: no key, $0 in the forecast,
`reasoning_effort: "none"` always, one request at a time by default. See [docs/ollama.md](docs/ollama.md).

**Local images** (`IMAGE_PROVIDER=local`) come from stable-diffusion.cpp's `sd-server` (OpenAI
images API, FLUX.2 Klein 4B): no key, $0, one image at a time, exact sizes with the longest side
at `IMAGE_SIZE` (default 768), and image editing for variant colours. Works with any text provider.

Pollinations needs a secret key (`sk_*`) for text and images. `pk_*` keys are app keys for
Pollinations' OAuth sign-in and get 401, so the factory throws when `AI_API_KEY` or
`IMAGE_API_KEY` is one. Pollinations images without a secret key are disabled with a warning
(requests without a key get 401 too). The image key goes in the `Authorization` header, never
in the URL.

### Shopware Module

Inheritance hierarchy:

```
ShopwareClient (auth, base API)
    ├── ShopwareHydrator (create operations, SalesChannels, category trees)
    │   └── DataHydrator (extends ShopwareHydrator, adds exporter + cleanup via composition)
    ├── ShopwareExporter (export/sync existing data)
    └── ShopwareCleanup (delete operations, SalesChannel-centric)
```

### Export/Sync from Shopware

When a SalesChannel already exists in Shopware, data is synced to cache before generation.
The `ShopwareExporter` class handles fetching and normalizing existing data:

```typescript
// In DataHydrator (delegates to ShopwareExporter)
const exported = await hydrator.exportSalesChannel(existingSalesChannel);
// Returns: ExportResult { categories, products, propertyGroups, productCount, validation }

// Validation stats track data quality (from types/export.ts):
interface ExportValidation {
    categoriesWithoutDescription: number; // Placeholder added
    categoriesWithImages: number; // Preserved
    productsWithoutDescription: number; // Placeholder added
    productsWithDefaultPrice: number; // Default €29.99
    propertyGroupsWithoutOptions: number; // Skipped
}
```

Data normalization (uses utilities from `utils/strings.ts`):

- Descriptions: HTML stripped, entities decoded, whitespace collapsed
- Prices: Rounded to 2 decimals, zero/missing → €29.99
- Names: Trimmed, whitespace collapsed
- Property groups: Must have options, colorHexCode defaults for color type

### Shared Utilities

Centralized utilities in `utils/` avoid code duplication:

```typescript
// Retry with exponential backoff (utils/retry.ts)
import { executeWithRetry, sleep } from "./utils/index.js";
await executeWithRetry(() => apiCall(), { maxRetries: 3, baseDelay: 2000 });

// String normalization and hashing (utils/strings.ts)
import {
    normalizeDescription,
    capitalizeString,
    createShortHash,
    generateNumericHash,
} from "./utils/index.js";
const clean = normalizeDescription("<p>HTML &amp; entities</p>"); // "HTML & entities"
const hash = createShortHash("long-option-name-suffix", 5); // deterministic 5-char alphanumeric hash
const digits = generateNumericHash("product-id-ean", 12); // 12-digit deterministic numeric string (for EANs)

// Category tree operations (utils/category-tree.ts)
import { countCategories, getLeafCategories, collectCategoryIdsByPath } from "./utils/index.js";
const leaves = getLeafCategories(categoryTree);
const ids = collectCategoryIdsByPath(categoryTree); // Map<path, id> (e.g., "Living Room > Sofas")

// Concurrency limiting (utils/concurrency.ts)
import { ConcurrencyLimiter } from "./utils/index.js";
const limiter = new ConcurrencyLimiter(5);
const results = await limiter.all(tasks.map((t) => () => processTask(t)));
```

### Caching (SalesChannel-scoped)

Cache is organized with universal properties at the root and store-specific data per SalesChannel:

```
generated/
├── properties/                     # Universal properties (Color only)
│   ├── color.json                  # Color with hex codes
│   └── index.json
└── sales-channels/
    └── {salesChannel}/
        ├── metadata.json           # SalesChannel info
        ├── blueprint.json          # Phase 1 output
        ├── hydrated-blueprint.json # Phase 2 output
        ├── inspiration.json        # Crawled website data (blueprint inspire)
        ├── translations/           # blueprint translate output
        │   └── {locale}.json       # e.g. de-DE.json (texts + source hashes + style)
        ├── cms-blueprint.json      # AI-hydrated CMS text (used by CMS processors)
        ├── generation.json         # Generator version + models per hydrate/translate step
        ├── template.json           # Template metadata (bun run template metadata)
        ├── categories.json         # Category tree
        ├── color-shades.json       # Learned shades (AI hex + family per shade name)
        ├── property-groups.json    # Property groups synced from Shopware
        ├── properties/             # Store-specific AI-generated properties
        │   ├── volume.json         # e.g., for beauty store
        │   ├── scent.json
        │   └── index.json
        ├── metadata/
        │   └── {productId}.json    # Per-product metadata
        └── images/                 # Reorganized by media type
            ├── product_media/
            │   ├── {productId}-{view}.webp           # Parent images (default colour)
            │   └── {productId}-{view}--{shade}.webp  # Recoloured copy per colour variant (+ .json with source hash)
            ├── category_media/
            │   └── {categoryId}.webp
            ├── cms_media/
            │   └── *.webp          # CMS block images
            ├── property_images/
            │   └── *.webp
            └── theme_media/
                ├── store-logo.webp
                ├── store-favicon.webp
                └── store-share.webp

logs/
└── generator-{timestamp}.log       # Detailed API logs (not in generated/)
```

**Property system:**

- **Universal properties** (only `Color`): Stored in `generated/properties/` with hex codes
- **Colour system:** shades live in `Color` (hidden from the listing filter), their 16 families in
  `Color family` (shown in the filter). Unknown shade names get hex + family from one AI call with
  the store context, stored in `color-shades.json`. See [src/blueprint/AGENTS.md](src/blueprint/AGENTS.md#colour-system)
- **Store-specific properties**: AI-generated based on store context, stored in each SalesChannel's `properties/` folder

## Code Conventions

### No Domain-Specific Hardcoding

**NEVER hardcode store-type-specific values (e.g., "furniture", "beauty", "garden").** This generator supports ANY store type that users might create.

```typescript
// Bad: Hardcoded domain examples
const prompt = `Generate category names for a furniture webshop.`;
const synonyms = { "pot size": "size", "blade material": "material" };
const prefixes = ["guitar", "piano", "plant", "flower"];

// Good: Use dynamic store context
const prompt = `Generate category names for this webshop.
Store: "${storeContext.name}"
Description: ${storeContext.description}`;

// Good: Generic pattern matching
if (normalizedName.endsWith(cachedName)) {
    return cachedName; // "Pot Size" matches cached "Size"
}
```

Key principles:

- AI prompts should derive context from `storeContext.name` and `storeContext.description`
- Property/category normalization should use generic pattern matching, not hardcoded synonyms
- Examples in prompts should be abstract or derived from the actual store type
- The only hardcoded property is `Color` (universal across all domains)

### AI Generation Timing

**AI generation happens ONLY during blueprint hydration, NEVER in post-processors.**

Post-processors must be fast and deterministic. All AI-generated content should be:

1. Generated during the blueprint hydration phase (Phase 2)
2. Stored in cache or fixtures for reuse
3. Loaded from fixtures/cache at runtime

This applies to both **text** and **all images**:

- **Text**: Hydrated via `BlueprintHydrator` (product/category) and `hydrateCmsBlueprint` (CMS pages)
- **CMS images**: Pre-generated via `hydrateCmsImages()` in `src/blueprint/hydrators/image.ts` (20 CMS images)
- **Product/category images**: Pre-generated via `hydrateProductImages()` in `src/blueprint/hydrators/image.ts`
- **Theme media**: Logo, favicon, share icon via `hydrateThemeMedia()` in `src/blueprint/hydrators/image.ts`

The image hydrator in `src/blueprint/hydrators/image.ts` centralizes ALL image generation.

**Image post-processing with `sharp`:** AI image generators (e.g. OpenAI) only support fixed canvas
sizes like 1024x1024 or 1536x1024. When specific dimensions are needed (e.g. 474x70 for a logo),
the `trimAndResize()` function trims whitespace borders and resizes to the exact target dimensions.
This is applied to all theme media (logo, favicon, share icon) during hydration.
All other generated images (product, category, CMS, colour variants) are re-encoded as WebP
quality 80 by `compressImage()` before they are cached (~5% of the provider's size, same look).

| Theme Image     | Target Size | Purpose                      |
| --------------- | ----------- | ---------------------------- |
| `store-logo`    | 474×70      | Desktop/tablet/mobile header |
| `store-favicon` | 96×96       | Browser favicon              |
| `store-share`   | 1200×630    | Social media sharing card    |

Post-processors only read from cache and upload to Shopware. An architectural test
(`tests/unit/post-processors/no-ai-in-processors.test.ts`) enforces this rule by scanning
post-processor source files for `.generateImage(` and `.generateCompletion(` calls.

```typescript
// Bad: AI call in post-processor (slow, non-deterministic)
async process(context) {
    const description = await this.textProvider.generate("Create gift card description");
    await this.createProduct({ description });
}

// Bad: Image generation in post-processor
async process(context) {
    const image = await context.imageProvider.generateImage(prompt);
    await this.uploadImage(image);
}

// Good: Use pre-defined fixture content
import { GIFT_CARD_50 } from "../fixtures/digital-products.js";

async process(context) {
    await this.createProduct({
        name: GIFT_CARD_50.name,
        description: GIFT_CARD_50.description,
    });
}

// Good: Read pre-cached image (generated during hydration)
async process(context) {
    const mediaId = await this.getOrCreateCmsMedia(context, "img-slider-0");
}
```

Benefits:

- **Fast execution**: No waiting for AI API calls
- **Deterministic**: Same content every time
- **Testable**: Fixtures can be unit tested
- **Reusable**: Same content across all SalesChannels

### Idempotency

**All data creation operations MUST be idempotent.** Before creating any entity in Shopware, always check if it already exists:

```typescript
// Good: Check before creating
const existingId = await this.findCmsPageByName("Video Elements");
if (!existingId) {
    // Create the page
    console.log(`✓ Created CMS page "Video Elements"`);
} else {
    console.log(`⊘ CMS page "Video Elements" already exists`);
}

// Bad: Create without checking
await this.createCmsPage("Video Elements"); // May fail or create duplicates
```

Use these lookup methods from `ShopwareClient`:

- `findCmsPageByName(name)` - Find CMS page by name
- `getCmsPageById(id)` - Get full CMS page with associations
- `findCategoryByName(name, parentId)` - Find category under parent
- `getStandardSalesChannel(name)` - Find sales channel by name (with Storefront type fallback)
- `getFullSalesChannel(name)` - Full sales channel details for cloning (with Storefront type fallback)

Console output conventions for idempotent operations:

- `✓` - Successfully created new entity
- `⊘` - Entity already exists, skipped

### Fixtures

Static data configurations (CMS pages, review templates, etc.) belong in `src/fixtures/`:

```typescript
// Good: Import fixture from centralized location
import { VIDEO_ELEMENTS_PAGE, REVIEWER_NAMES } from "../fixtures/index.js";

// Bad: Inline large data structures in processor files
const FIRST_NAMES = ["Emma", "Liam", ...]; // Move to fixtures
```

Benefits:

- Easier to maintain and extend
- Can be reused across processors
- Type-safe with dedicated interfaces
- Cleaner processor code

### Unit Tests

**All new code MUST have unit tests.**

See **[tests/AGENTS.md](tests/AGENTS.md)** for detailed testing documentation including:

- Directory structure (must mirror `src/`)
- Test patterns and best practices
- Mock providers usage
- Running tests

### Imports

- Import types from `./types/index.js` (centralized)
- Use `import type` for type-only imports
- Imports are auto-sorted by `oxfmt`

```typescript
// Correct
import type { CategoryNode, SalesChannelInput } from "./types/index.js";

import { DataHydrator } from "./shopware/index.js";
```

### TypeScript

- Explicit types on all function parameters and returns
- Use interfaces over type aliases for objects
- Avoid `any` - use `unknown` or specific types
- Use `z.ZodTypeAny` instead of `z.ZodType<any>`

### Clean Code

Follow these principles for maintainable, readable code:

#### 1. Single Responsibility - One Function Does One Thing

```typescript
// Bad: Function does multiple things
async cleanup(context) {
    // 50 lines handling categories, landing pages, CMS pages, associations...
}

// Good: Break into focused functions
async cleanup(context) {
    const categoryResult = await this.cleanupCategories(context);
    const landingPageResult = await this.cleanupLandingPage(context);
    return this.mergeResults(categoryResult, landingPageResult);
}
```

#### 2. No Else Statements - Use Early Returns

```typescript
// Bad: Nested if/else pyramid
if (landingPageData) {
    if (isAssociated) {
        if (removed) {
            // deep nesting...
        } else {
            errors.push("Failed");
        }
    } else {
        console.log("Not associated");
    }
} else {
    // fallback...
}

// Good: Guard clauses with early returns
if (!landingPageData) {
    return this.deleteLandingPageDirectly(context, landingPageId);
}
if (!isAssociated) {
    console.log("Not associated");
    return { deleted: 0 };
}
const removed = await this.removeSalesChannel(...);
if (!removed) {
    return { errors: ["Failed to remove"] };
}
// Happy path continues flat...
```

#### 3. Maximum 2-3 Levels of Indentation

```typescript
// Bad: 5+ levels deep
async process() {
    if (x) {
        for (const item of items) {
            if (y) {
                try {
                    if (z) {  // Too deep!
                    }
                }
            }
        }
    }
}

// Good: Extract to functions
async process() {
    if (!x) return;
    await Promise.all(items.map(item => this.processItem(item)));
}
```

#### 4. Functional Programming - Prefer map/filter/reduce

```typescript
// Bad: Imperative loops with mutations
const salesChannelIds: string[] = [];
for (const sc of relData) {
    if (sc.id) salesChannelIds.push(sc.id);
}

// Good: Functional approach
const salesChannelIds = relData.filter((sc) => sc.id).map((sc) => sc.id);
```

#### 5. Descriptive Function Names - What, Not How

```typescript
// Bad: Generic or implementation-focused names
async handleLandingPage() { ... }
async doCleanup() { ... }

// Good: Describes intent clearly
async ensureSalesChannelAssociated() { ... }
async removeSalesChannelFromLandingPage() { ... }
async deleteOrphanedLandingPage() { ... }
```

#### 6. Return Early, Return Often

```typescript
// Bad: Single return at end with result variable
async findEntity(id: string): Promise<Entity | null> {
    let result = null;
    if (id) {
        const data = await fetch(...);
        if (data) {
            result = data;
        }
    }
    return result;
}

// Good: Return as soon as you know the answer
async findEntity(id: string): Promise<Entity | null> {
    if (!id) return null;
    const data = await fetch(...);
    return data ?? null;
}
```

#### 7. DRY - Don't Repeat Yourself

```typescript
// Bad: Same logic duplicated in multiple places
async cleanupMusic() {
    const sc = await this.findSalesChannel("music");
    if (!sc) return;
    await this.deleteCategories(sc.id);
    await this.deleteLandingPage(sc.id);
}

async cleanupBeauty() {
    const sc = await this.findSalesChannel("beauty");
    if (!sc) return;
    await this.deleteCategories(sc.id);
    await this.deleteLandingPage(sc.id);
}

// Good: Extract shared logic into reusable function
async cleanupSalesChannel(name: string) {
    const sc = await this.findSalesChannel(name);
    if (!sc) return;
    await this.deleteCategories(sc.id);
    await this.deleteLandingPage(sc.id);
}
```

#### 8. Reuse Existing Functions - Check Before Creating

Before writing a new function, search the codebase for existing utilities:

```typescript
// Bad: Creating a new helper that already exists
function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

// Good: Use existing utility from utils/
import { capitalizeString } from "./utils/index.js";
```

Common utilities already available in `utils/`:

- `executeWithRetry()` - Retry with exponential backoff
- `normalizeDescription()` - Strip HTML, decode entities
- `capitalizeString()` - Capitalize first letter
- `createShortHash()` - Deterministic short hash for unique suffixes
- `countCategories()`, `getLeafCategories()` - Tree operations
- `ConcurrencyLimiter` - Parallel processing with limits

#### 9. Organized File Structure - Right Place for Everything

See [Project Structure](#project-structure) for the full directory layout. Key principle:

```typescript
// Bad: Utility function buried in a processor file
// src/post-processors/image-processor.ts
function generateRandomHex(): string { ... }  // Should be in utils/

// Good: Utilities in dedicated location
// src/utils/strings.ts
export function generateRandomHex(): string { ... }
```

#### 10. Extract When Used Twice

If you write the same code in two places, extract it:

```typescript
// Bad: Same pattern in multiple files
// file1.ts
const salesChannelIds =
    data.relationships?.salesChannels?.data?.filter((sc) => sc.id).map((sc) => sc.id) ?? [];

// file2.ts
const salesChannelIds =
    data.relationships?.salesChannels?.data?.filter((sc) => sc.id).map((sc) => sc.id) ?? [];

// Good: Extract to utility
// utils/shopware.ts
export function extractSalesChannelIds(data: ShopwareEntity): string[] {
    return data.relationships?.salesChannels?.data?.filter((sc) => sc.id).map((sc) => sc.id) ?? [];
}
```

### MCP Server Sync

**All CLI commands MUST be exposed via the MCP server.**

**One implementation, thin surfaces.** CLI, MCP and the HTTP server only map their input and call
the same service (see [Surface parity](src/services/AGENTS.md#surface-parity-cli-mcp-server)).
Never copy pipeline steps into `server.ts`, a CLI command or an MCP tool. For `generate`,
`tests/unit/services/generate-request-parity.test.ts` runs the same case through all three
surfaces; add a case there for every new generate option. Every other command shared by CLI
and MCP is a spec in `src/services/commands.ts` (Zod params + run); `commands-parity.test.ts`
checks both surfaces make the same service calls. Add a case there for every new parameter.
The cache and cleanup commands (`cache-cli.ts`, `cleanup-cli.ts`) use specs too; their parity
test is `maintenance-parity.test.ts`.

When adding a new command to any CLI entry point (`main.ts`, `cache-cli.ts`, `cleanup-cli.ts`):

1. Create or update the corresponding tool in `src/mcp/tools/`
2. Use Zod schemas matching the CLI parameters
3. Import and call the same underlying functions (don't duplicate logic)
4. Test with `bun run mcp:dev`

This ensures AI assistants can discover and use all commands without manual lookup.

```typescript
// Good: MCP tool calls the same function as CLI
server.addTool({
    name: "blueprint_create",
    parameters: z.object({
        name: z.string(),
        products: z.number().default(90),
    }),
    execute: async (args) => {
        // Reuse existing logic
        const generator = new BlueprintGenerator({ totalProducts: args.products });
        const blueprint = generator.generateBlueprint(args.name, description);
        cache.saveBlueprint(args.name, blueprint);
        return `Blueprint created for ${args.name}`;
    },
});
```

### Linting & Formatting

- `knip.json` treats module `index.ts` files and `src/cache.ts` as entry points because
  they expose the documented reusable module interfaces. Keep these exports available
  even when current CLI code does not import every symbol. Internal files remain checked
  for unused exports; mark intentional compatibility exports with `@public`.
- **Linter:** `oxlint` (via `bun run lint`)
- **TypeCheck:** `tsc --noEmit` (included in `bun run lint`)
- **Formatter:** `oxfmt` (via `bun run format`). Scripts use `npx oxfmt` so formatting runs under Node; under Bun, oxfmt’s worker threads trigger DataCloneError for JSON/markdown (see [bun#25610](https://github.com/oven-sh/bun/issues/25610)).
- **Build:** `bun run build` runs lint + format + bun build
- **Code quality:** [fallow](https://fallow.tools/) (`.fallowrc.jsonc`) for complexity, duplication
  and mutation testing only. Unused code is knip's job: fallow's dead-code rules are off, so never
  use fallow for that. It does not replace oxlint or oxfmt either.
  Complexity limits are errors: cyclomatic 15, cognitive 15, CRAP 30, 60 lines per function.
  `bun run lint:complexity` checks them (part of `bun run lint`, and a CI step in the Lint job).
  Split the function instead of raising a limit. Without `--coverage`, fallow assumes 40% coverage
  for non-exported functions, so those need cyclomatic 9 or less to pass CRAP; tests alone don't help.
    - `bun run lint:complexity` — complexity guard (fails on any function over the limits)
    - `bun run quality` — health score + top complex functions + top clones (src only, `--production`)
    - `bun run quality:health` — hotspots (churn × complexity) and refactoring targets
    - `bun run quality:dupes` — full duplication report
    - `bun run quality:mutation -- <files>` — mutation testing (slow; run on the files you changed)
- **Coverage:** `bun test --coverage` (no thresholds yet)

## Environment Variables

```env
# AI Provider — pick one:
AI_PROVIDER=pollinations               # Billed in pollen: enter.pollinations.ai/keys
AI_API_KEY=sk_your_pollinations_key    # Secret key (sk_); pk_ app keys do not work
# AI_PROVIDER=openai                   # Paid, fastest
# AI_API_KEY=sk-your-openai-key
# AI_PROVIDER=ollama                   # Local models, no key, see docs/ollama.md

# Optional overrides
AI_MODEL=gpt-6-luna   # OpenAI default; or gpt-5.4-mini, gpt-4.1-2025-04-14 (Ollama: qwen3.6:35b-a3b)
OLLAMA_BASE_URL=http://localhost:11434/v1  # Ollama only
AI_CONCURRENCY=5      # Parallel text requests (default OpenAI/Pollinations 5, Ollama 1)
AI_TOKEN_LIMIT=32000  # Ollama only: batching budget, must fit the model's context size
TRANSLATION_LANGUAGES=de-DE  # Default for --languages: list, "all" or "none"
VARIANT_SHARE=0.3     # Share of products with variants (blueprint create)
VARIANT_COLORS=4      # Colours per colour variant product
VARIANT_OPTIONS=3     # Options per other variant group (Size, Material, ...)
MAX_VARIANTS=24       # Max variants per product
PRODUCTS_PER_CATEGORY=30  # Max products per top-level category (blueprint create)
VARIANT_IMAGE_VIEWS=all  # Colour images for every view, or "cover" (first view only, cheaper)
IMAGE_PROVIDER=pollinations|openai|local|none  # Auto-detected from AI_PROVIDER
IMAGE_BASE_URL=http://127.0.0.1:1234/v1  # local only: sd-server address
IMAGE_SIZE=768                           # local only: longest image side in pixels
IMAGE_API_KEY=xxx                        # Pollinations: sk_ key, if AI_PROVIDER is not pollinations
IMAGE_MODEL=gpt-image-1-mini  # Default; or gpt-image-2.5-flare, flux, klein, zimage
IMAGE_QUALITY=low  # OpenAI only: low (fastest/cheapest), medium, high, auto

# Shopware connection
SW_ENV_URL=http://localhost:8000
SW_CLIENT_ID=xxx
SW_CLIENT_SECRET=xxx

# Cache
CACHE_DIR=./generated
CACHE_ENABLED=true

# Server
SERVER_PORT=3000
SERVER_HOST=127.0.0.1  # Other hosts require SERVER_TOKEN
SERVER_TOKEN=xxx       # Optional: requests need "Authorization: Bearer <token>"
```

## CLI Usage

```bash
# Phase 0 (optional): Crawl a real store for AI inspiration
bun run blueprint inspire --name=music --url=https://some-music-shop.com

# Phase 1: Create blueprint (no AI)
bun run blueprint create --name=music --description="Musical instruments and accessories for musicians of all levels"

# Phase 2a (optional): Forecast AI cost before hydrating (no AI calls)
bun run blueprint estimate --name=music

# Phase 2: Hydrate with AI (prints the forecast first and the actual token usage at the end)
bun run blueprint hydrate --name=music

# Phase 2b: Selective re-hydration (preserves product names for image stability)
bun run blueprint hydrate --name=music --only=categories  # Categories only
bun run blueprint hydrate --name=music --only=properties  # Properties only
bun run blueprint hydrate --name=music --only=variants --variant-colors=6  # More colour variants
bun run blueprint hydrate --name=music --only=variant-images  # Recolour images per colour variant
bun run blueprint hydrate --name=music --only=prices      # Realistic prices (keeps names)
bun run blueprint hydrate --name=music --only=packaging   # A few products in fitting packs (reference price)
bun run blueprint hydrate --name=music --only=names       # Unique names, no variant values in parent names
bun run blueprint hydrate --name=music --only=manufacturers  # Fictional brands that fit the store
bun run blueprint hydrate --name=music --rehydrate        # Full re-hydration

# Phase 2c: Fix placeholder names (if hydration was incomplete)
bun run blueprint fix --name=music

# Phase 2d (optional): Translate the catalog (separate AI pass per locale)
bun run blueprint translate --name=music --languages=de-DE

# Phase 3: Upload to Shopware
bun run generate --name=music

# Run post-processors separately
bun run process --name=music --only=images,manufacturers

# Template metadata (before copying a store to the templates repo)
bun run template metadata --name=music --e2e=e2e-results/<timestamp>

# Full pipeline (creates blueprint, hydrates, and uploads if needed)
bun run generate --name=music --description="Musical instruments and accessories for musicians of all levels"

# Load test: copy a hydrated store to 10,000 products (no AI), then upload it
bun run blueprint scale --name=loadtest --seed=electronics --products=10000
bun run generate --name=loadtest
```

### Blueprint Scale Options

```bash
bun run blueprint scale \
  --name=NAME              # Required: name of the new SalesChannel
  --seed=NAME              # Required: hydrated store to copy (cache, else published template)
  --products=N             # Required: number of products
  --slice-size=N           # Products per upload slice (default 10000, whole copies of the seed)
  --force                  # Replace an existing hydrated blueprint of the new store
```

Builds a large catalog for load tests without AI. The seed products are copied as often as
needed into the seed's category tree (used once, so the navigation keeps the seed's size and
listings get deeper). Later copies get a model code ("{seed name} KV-4821") and a seeded price
spread. IDs are deterministic. Only the first copy has images; the other copies
share them (`metadata.imageSourceId`), so the cache and Shopware media stay at seed size.
Later copies keep their seed's reviews only in a seeded long tail (`COPY_REVIEW_SHARE`, 10%).
The `images` processor links the shared media in bulk. See `src/blueprint/scale.ts`.
User guide with shop settings, timings and limits: [docs/load-test.md](docs/load-test.md).

The cache holds only copy 0 and a recipe (`blueprint.scale`: total, slice size, seed product
IDs), so it stays at seed size for any product count. `generate` and `process` build the
catalog slice by slice in memory (`catalogSlice`): upload a slice, run the per-product
processors on it (`perProduct`: images, manufacturers, variants, variant-images, reviews,
cross-selling), next slice. Slice 0 also runs the store-level processors (CMS, theme,
customers, ...). The shop is indexed once at the end. The homepage counts the whole catalog
(`catalogProductCount`), cleanup deletes the IDs of every slice (`catalogProductIds`).
Translations of copies are not written (load tests run in English).

**Resume:** a crashed run continues with `--from-slice=N` (1-based, the N of the log line
"Slice N/25") on `generate` or `process`. Slices before N are neither uploaded nor processed,
and the store-level processors are skipped (they ran with slice 1). `generate` still syncs the
SalesChannel, categories and property groups (idempotent, seed-sized, and they map the IDs every
slice needs), then uploads from slice N on. The shop is indexed once at the end.

### Blueprint Inspire Options

Crawl a real store URL and save extracted data as `inspiration.json` to guide AI hydration.
No AI calls are made — this is pure HTML scraping with `cheerio`.

```bash
bun run blueprint inspire \
  --name=NAME              # Required: SalesChannel name (must match an existing blueprint)
  --url=URL                # Required: URL of the real store to crawl
```

What gets extracted and saved to `generated/sales-channels/{name}/inspiration.json`:

- **categories** — from JSON-LD BreadcrumbList or nav links
- **exampleProducts** — from JSON-LD Product / ItemList blocks (up to 2 category pages followed)
- **brandColors** — from brand images first (apple-touch-icon → SVG icon → PNG favicon → og:image), falling back to `theme-color` meta / CSS custom properties if no image yields usable colors
- **brandDescription** — from `og:description` or JSON-LD Organization/WebSite block

When `inspiration.json` exists, `blueprint hydrate` automatically:

- Injects real category names into the category AI prompt as style examples
- Injects matching example products into each branch's product prompt
- Skips the `hydrateBrandColors()` AI call and uses the extracted colors directly

> **Best-effort only.** Crawling real sites is inherently fragile — bot protection, SPA rendering,
> and HTML changes can silently degrade results. A failed or partial crawl never breaks generation;
> hydration simply runs without inspiration context. See `src/crawlers/AGENTS.md` for tested stores
> and known limitations.

### Blueprint Options

```bash
bun run blueprint create \
  --name=NAME              # Required: SalesChannel name (becomes subdomain)
  --description=TEXT       # Context for AI generation (default: "{name} webshop")
  --products=N             # Products to generate (default: 90)
  --variant-share=0.3      # Share of products with variants, 0-1 (env VARIANT_SHARE)
  --variant-colors=4       # Colours per colour variant product, 2-12 (env VARIANT_COLORS)
  --variant-options=3      # Options per other variant group, 2-8 (env VARIANT_OPTIONS)
  --max-variants=24        # Max variants per product, 4-100 (env MAX_VARIANTS)
```

Variant settings are stored in `blueprint.variants` (flag beats env var beats default). Exactly
`round(products × share)` products get variants. When the cartesian product exceeds `--max-variants`,
the largest other group shrinks first (down to 2), then the colours, then other groups are dropped.

### Hydration Options

```bash
bun run blueprint hydrate \
  --name=NAME              # Required: SalesChannel name
  --only=MODE              # Selective: "categories", "properties", "cms", "variants", "variant-images", "prices", "packaging", "names" or "manufacturers"
  --rehydrate              # Force full re-hydration (changes names, triggers image regen)
```

Hydration modes:

- **Default (new)**: Full hydration, generates everything
- **--only=categories**: Only update category names/descriptions, preserve all product data
- **--only=properties**: Only update product properties, preserve names (for image stability)
- **--only=cms**: Only hydrate CMS blueprint text (`cms-blueprint.json`)
- **--only=variants**: Re-pick variant options with new `--variant-colors`, `--variant-options`,
  `--max-variants` (existing options stay first; one AI call per 25 products that need more colours)
- **--only=variant-images**: Recolour the parent product images once per colour variant (all colours
  except the default one, which the parent images already show). Needs image editing (OpenAI
  `images.edit`); other providers are skipped with a warning and variants keep the parent images.
  Cached images are reused; a changed parent image makes its colour copies stale (source hash).
  `VARIANT_IMAGE_VIEWS=cover` limits it to the first view. A full hydration runs this pass too.
  The `variant-images` processor uploads them in `generate` / `process`
- **--only=prices**: Re-price the products. The AI returns a typical retail price range per
  product (name, category; one call per 100 products), and the price is rolled inside
  it, seeded by the product ID (`hydrators/prices.ts`). Products the AI skips keep their price.
  The same call checks the randomly assigned pack units: products with one are marked "pack?"
  (the random pack is not shown, it anchors the answer), and the AI returns a fitting pack from
  `PACKAGING_OPTIONS` or null (sold one by one, pack dropped). Products without a pack never get
  one. The upload clears the unit fields of products without a pack. A full hydration runs this
  pass too. The `pack` field is nullable, not optional: OpenAI structured outputs reject optional
  fields (`MockTextProvider` runs every schema through `zodResponseFormat` to catch this)
- **--only=names**: Drop variant values from variant parent names ("Boots - Black - Block Heel"
  with Black, Burgundy, ... becomes "Boots - Block Heel"; no AI), then rename every product whose
  name another product already has ("750 ml" and "750ml" count as the same). One AI call per 25
  duplicates; descriptions, properties and images stay (`hydrators/names.ts`). A full hydration
  runs this pass too
- **--only=packaging**: Make sure the store has at least two packed products (`MIN_PACKED_PRODUCTS`),
  so the content and reference price line shows ("6 Piece ($1.56 / 1 Piece)"). The price pass
  drops packs that do not fit, which left some templates without any. One AI call picks products
  shops really sell in one of the `PACKAGING_OPTIONS` packs and prices the whole pack; no call when
  there are enough (`hydrators/packaging.ts`). A full hydration runs this pass too
- **--only=manufacturers**: Replace the placeholder brands ("Artisan Home", "Premium Craft", the
  same in every store) with fictional brands that fit the store. One AI call per store; products
  that shared a brand keep sharing one, per top-level category, and descriptions that name the
  placeholder get the new brand (`hydrators/manufacturers.ts`).
  A full hydration runs this pass too
- **--rehydrate**: Force full re-hydration even if hydrated blueprint exists

Safety: If hydrated blueprint exists, requires `--only` or `--rehydrate` to prevent accidental name changes.

### Cost Forecast

```bash
bun run blueprint estimate \
  --name=NAME              # Required: SalesChannel name (blueprint must exist)
  --only=MODE              # Optional: forecast a selective run ("categories", "properties", "cms", "variants", "variant-images", "prices", "packaging", "names", "manufacturers")
  --languages=LIST         # Optional: also forecast translation ("de-DE,fr-FR", "all", "none")
```

Forecasts text tokens, image count and USD cost for the next hydration run without calling any AI.
`blueprint hydrate` prints the same forecast before it starts, and the actual token usage and cost
(OpenAI only) when it finishes.

- Token counts are heuristics per call type (calibrated from real runs), see `src/blueprint/cost-estimator.ts`
- Prices live in `src/fixtures/model-pricing.ts` (`PRICING_AS_OF`). Update them when OpenAI changes prices
- Images already in the cache (CMS, theme) are not counted
- Pollinations is billed in pollen, so it shows as "unknown"
- Models without a price entry show as "unknown" instead of a guess

### Generate Options

```bash
bun run generate \
  --name=NAME              # Required: SalesChannel name
  --description=TEXT       # Description (default: "{name} webshop")
  --languages=LIST         # Translate before upload: "de-DE,fr-FR", "all" or "none"
                           # (default: TRANSLATION_LANGUAGES, else ask in a terminal)
  --skip-reindex           # Leave the shop unindexed after the post-processors
  --from-slice=N           # Scaled catalog: resume at slice N (1-based, see Blueprint Scale)
  --customers=N            # Demo customers, 0 = none (default: keep existing, else 50; max 10000)
  --orders=N               # Demo orders, 0 = none (default: keep existing, else 300; max 10000)
```

### Translate Options

```bash
bun run blueprint translate \
  --name=NAME              # Required: SalesChannel name (hydrated blueprint must exist)
  --languages=LIST         # "de-DE,fr-FR", "all" (SalesChannel languages) or "none"
  --formality=STYLE        # Optional: "formal" or "informal" (default: AI picks per locale)
  --force                  # Re-translate everything instead of reusing unchanged entries
```

Writes `generated/sales-channels/{name}/translations/{locale}.json`. Upload happens in
`generate` / `process --only=translations,reviews`. See [Translations](#translations-multi-language-catalogs).

### Process Options

```bash
bun run process \
  --name=NAME              # Required: SalesChannel name
  --only=PROCESSORS        # Run specific processors (images,manufacturers,reviews,variants,customers)
  --dry-run                # Preview without making changes
  --skip-reindex           # Leave the shop unindexed (chained runs, large catalogs)
  --from-slice=N           # Scaled catalog: per-product processors from slice N on (1-based)
```

`--skip-reindex` (generate and process) skips the shop reindex at the end of `runProcessors()`.
The storefront is incomplete (listings, streams, SEO URLs) until `bin/console dal:refresh:index`
runs. `test-e2e.sh` passes it to every step and indexes once at the end: inside a sw-dev lane
with `dal:refresh:index --use-queue` and `E2E_REINDEX_WORKERS` workers (default 6), without a
lane over the API in the last `process` step.

### Image Fix Options

```bash
bun run image fix \
  --name=NAME              # Required: SalesChannel name
  --target=TARGET          # Product/category name or ID, CMS page name, or theme media key
  --type=TYPE              # "product" (default), "category", "cms", or "theme"
  --dry-run                # Preview without regenerating

# Theme media examples
bun run image fix --name=music --type=theme                  # Regenerate all theme media
bun run image fix --name=music --type=theme --target=logo    # Regenerate logo only
```

### Cleanup (SalesChannel-centric)

```bash
bun run cleanup -- --salesChannel="music"                  # Delete products + categories
bun run cleanup -- --salesChannel="music" --props          # Also delete property groups only it uses
bun run cleanup -- --salesChannel="music" --manufacturers  # Only the store's manufacturers (no core cleanup)
bun run cleanup -- --salesChannel="music" --delete         # Also delete SalesChannel, orders, customers
bun run cleanup -- --salesChannel="music" --processors=customers # Cleanup specific processor entities
bun run cleanup:media                                      # Delete orphaned product images
```

**Leftover products:** product IDs are deterministic, so the core cleanup also deletes the
products of the cached hydrated blueprint by ID (variant children cascade), even when the
SalesChannel no longer exists. Otherwise a new upload would reuse them with their old variants.

**Property groups:** `--props` only deletes groups the store's products use and no other product
does. Groups like `Color` stay as long as another store needs them.

**Images:** the core cleanup deletes the store's page, banner and theme images that nothing shows
any more, also for a SalesChannel that is already gone (`src/shopware/store-media.ts`). In that
case it first deletes the store's pages and theme by name (`src/shopware/store-leftovers.ts`),
because the processor cleanups need the SalesChannel.

**Shared entities:** the gift card, the media showcase and the demo promotions belong to several
stores. A cleanup only removes them from its own SalesChannel. Their images and reviews stay
(`--delete` removes the reviews written in the deleted SalesChannel), and entities another
SalesChannel uses are not deleted.

**Orders and customers:** `--delete` first deletes all orders, customers, newsletter recipients and
reviews of the SalesChannel, also the ones added by hand, because Shopware refuses to delete it
otherwise. Hand-added orders and customers are listed, also with `--dry-run`. Without `--delete`
the core cleanup does not touch them.

**Processor-specific cleanup:** Use `--processors=<list>` to cleanup only entities created by specific
post-processors. Each processor implements its own `cleanup()` method that knows how to remove its entities.
Every processor except `translations` has a cleanup; `--processors=all` selects all of them. Names
are the processor names (`cms-home`, `customers`, ...). Unknown names fail with the list of valid ones.

### E2E Testing

```bash
./test-e2e.sh                              # Full E2E test pipeline
./test-e2e.sh --url=https://shop.com        # Name + description from the URL, crawl for inspiration
./test-e2e.sh --name=myshop --description="..." --url=https://shop.com  # Explicit name + inspiration crawl
./test-e2e.sh --reuse=music               # Reuse existing blueprint
./test-e2e.sh --reuse=music --skip-hydrate # Skip AI, just upload
./test-e2e.sh --cleanup=music             # Only cleanup specific SalesChannel
./test-e2e.sh --sw-dev=67 --reuse=music --skip-hydrate  # Run against a local sw-dev lane
./test-e2e.sh --reuse=music --languages=none  # Skip the translation step (default: de-DE)
./test-e2e.sh --reuse=music --skip-hydrate --skip-processors  # Upload only, no phase 4 (generate runs every processor)
E2E_GENERATE_ARGS="--from-slice=6" ./test-e2e.sh --sw-dev=66 --reuse=loadtest --skip-hydrate --skip-processors  # Resume a scaled upload
./test-e2e.sh --sw-dev=67 --template=fashion  # Upload a published template, no AI key needed
bun run test:verify --name=music          # Verify Shopware data
```

`--template=<name>` tests what an external user does: it clones the published template over
anonymous HTTPS into empty temp cache dirs, runs `generate` with a dummy AI key and no image
provider, and fails if `generate` did not print "Using pre-generated template" (a silent fallback
to AI generation would otherwise go unnoticed).

`--sw-dev=<lane>` targets a local sw-dev lane instead of the `.env` shop. The script reads the
lane's `APP_URL`, creates a temporary admin integration with `bin/console integration:create`,
exports its credentials only to its own child processes, and deletes the integration through
the Admin API on exit, whether the run passed or failed. Local use only.

**Lane matrix:** `./test-e2e-lanes.sh` runs the same catalog against several lanes
(default `65,66,67,68,trunk`).

```bash
./test-e2e-lanes.sh                                  # New store, hydrated once, all default lanes
./test-e2e-lanes.sh --lanes=67,trunk --reuse=music   # Reuse an existing hydrated blueprint
./test-e2e-lanes.sh --lanes=67,trunk --cleanup=music # Remove the store from those lanes
```

- Content is created and hydrated once with `SW_ENV_URL` unset, so it does not depend on any shop.
- Each lane gets its own cache copy in `generated-lanes/<lane>/`, because the cache stores
  Shopware IDs. `test-e2e.sh` reads `CACHE_DIR` for this.
- A failing lane or post-processor does not stop the run. `test-e2e.sh` writes `steps.tsv`
  and `verify.json` into `E2E_RESULT_DIR`, and the wrapper turns them into
  `e2e-results/<timestamp>/summary.md` (lane, Shopware version, step results, storefront status).
- `verify.ts` runs one feature check per generator feature (variants, colour families, colour
  images, fixtures, version-gated fields; see `tests/e2e/checks/`). A check with `requires`
  is skipped on lanes whose Shopware lacks that feature (same `SHOPWARE_FEATURES` list as the
  upload), so the summary shows e.g. `14 pass, 3 skip (open-graph, ...)` on 6.6.
- `verify.ts` also requests every SalesChannel domain (EN and DE) and expects HTTP 200. The check
  logic lives in `src/shopware/storefront-check.ts` and is unit-tested with an injected fetch.
- `generate` and `process` exit non-zero when a post-processor returns errors, not only when it
  throws, so a failed theme or image upload cannot be recorded as a pass. `generate` also exits
  non-zero when Shopware rejects a product batch. Post-processors still run for the products
  that were uploaded.
  On sw-dev lanes this needs the proxy to route `<store>.<lane>.localhost` subdomains.

## Testing

```bash
bun test                    # Run all tests
bun test --watch            # Watch mode
bun test --coverage         # With coverage report
```

See **[tests/AGENTS.md](tests/AGENTS.md)** for detailed testing documentation.

## Development Commands

```bash
# Build (includes lint + format + typecheck)
bun run build

# Run in dev mode with watch
bun run dev

# Start HTTP server
bun run server

# Cache management
bun run cache:list                    # List cached SalesChannels
bun run cache:clear                   # Move all cache to trash
bun run cache:clear -- music         # Move specific SalesChannel to trash
bun run cache:trash                   # List trash contents
bun run cache:restore -- <item>       # Restore item from trash
bun run cache:restore -- --all        # Restore all items from trash
bun run cache:empty-trash -- --confirm  # Permanently delete trash

# Recompress images of caches created before compression on save (idempotent)
bun run images:compress -- ../shopware-catalog-templates/generated --dry-run

# Log management
bun run logs:clear

# Cleanup Shopware data
bun run cleanup -- --salesChannel="test"
bun run cleanup -- --salesChannel="test" --props --delete  # Also property groups + SalesChannel
bun run cleanup -- --salesChannel="test" --processors=customers  # Cleanup specific processor entities
bun run cleanup:props
bun run cleanup:media

# MCP Server (Cursor AI integration)
bun run mcp             # Run MCP server (stdio)
bun run mcp:dev         # Interactive terminal testing
bun run mcp:inspect     # Web UI inspector
```

## MCP Server (Cursor Integration)

This project includes an MCP server that exposes CLI commands as tools for Cursor AI.
This enables auto-discovery of available commands without grepping the codebase.

### Why MCP?

Instead of grepping the codebase to discover commands, Cursor auto-discovers tools via MCP:

- **Self-documenting**: All commands have schemas with parameters, types, and descriptions
- **Validated**: Parameters are validated before execution
- **Structured output**: JSON responses instead of parsing stdout

### Available Tools

| Tool                     | Description                                             |
| ------------------------ | ------------------------------------------------------- |
| `blueprint_inspire`      | Crawl a real store URL and save inspiration.json        |
| `blueprint_create`       | Generate blueprint.json (no AI)                         |
| `blueprint_hydrate`      | Fill blueprint with AI content (supports `only` modes)  |
| `blueprint_estimate`     | Forecast AI tokens, images and USD cost (no AI calls)   |
| `blueprint_translate`    | Translate the hydrated catalog into other locales       |
| `blueprint_fix`          | Fix placeholder names                                   |
| `blueprint_scale`        | Copy a hydrated store to N products (load tests, no AI) |
| `image_fix`              | Regenerate images (product/category/cms/theme by type)  |
| `template_metadata`      | Write template.json (models, languages, tested lanes)   |
| `generate`               | Full pipeline: create + hydrate + upload                |
| `process`                | Run post-processors                                     |
| `cache_list`             | List cached SalesChannels                               |
| `cache_clear`            | Clear cache to trash                                    |
| `cache_trash`            | List trash contents                                     |
| `cache_restore`          | Restore from trash                                      |
| `cache_empty_trash`      | Permanently delete trash                                |
| `list_saleschannels`     | List available SalesChannels                            |
| `cleanup`                | Delete SalesChannel data                                |
| `cleanup_media`          | Delete orphaned media                                   |
| `cleanup_unused_props`   | Delete unused property groups                           |
| `cleanup_unused_options` | Delete unused property options                          |
| `list_processors`        | List available post-processors                          |

### Testing the MCP Server

```bash
# Interactive terminal testing (mcp-cli)
bun run mcp:dev

# Web UI inspector
bun run mcp:inspect
```

The inspector opens a web UI where you can:

- See all discovered tools with their schemas
- Test tools with different parameters
- Inspect responses in real-time

### Cursor Configuration

The `.cursor/mcp.json` uses `/bin/sh` to resolve `$HOME` dynamically, so it works on any machine without editing:

```json
{
    "mcpServers": {
        "catalog-generator": {
            "command": "/bin/sh",
            "args": ["-c", "\"$HOME/.bun/bin/bun\" run src/mcp/index.ts"]
        }
    }
}
```

If your `bun` is installed elsewhere, adjust the path in the `args` accordingly. Restart Cursor to load the MCP server.

## Common Tasks

### Adding a New Provider

1. Create `src/providers/new-provider.ts`
2. Implement `TextProvider` and/or `ImageProvider`
3. Add to factory switch statement in `factory.ts`
4. Add type to `AIProviderType` in `types/providers.ts`
5. Export from `providers/index.ts`

### Adding Shopware Operations

1. Add method to appropriate file:
    - `shopware/hydrator.ts` for create operations
    - `shopware/cleanup.ts` for delete operations
2. If new type needed, add to `types/shopware.ts`
3. Export from `types/index.ts`

### Adding New Types

1. Add interface to appropriate file in `types/`
2. Export from `types/index.ts`
3. Import from `./types/index.js` where needed

### Adding New CLI Commands

When adding a new CLI command, you MUST also add it to the MCP server:

1. Implement the command logic in the appropriate CLI file (`main.ts`, `cache-cli.ts`, `cleanup-cli.ts`)
2. Add corresponding MCP tool in `src/mcp/tools/<category>.ts`
3. Use Zod schemas that match CLI parameters
4. Register the tool in `src/mcp/index.ts` if creating a new category
5. Test with `bun run mcp:dev`

This ensures Cursor can discover and use new commands without manual documentation lookup.

### Adding Post-Processor Cleanup

Post-processors can optionally implement a `cleanup()` method to remove entities they created:

```typescript
async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
    const errors: string[] = [];
    let deleted = 0;

    if (context.options.dryRun) {
        console.log(`    [DRY RUN] Would delete entities...`);
        return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
    }

    // Delete entities in reverse order (children before parents)
    // ... deletion logic ...

    return { name: this.name, deleted, errors, durationMs: 0 };
}
```

Run cleanup via CLI: `bun run cleanup -- --salesChannel="name" --processors=processor1,processor2`

### Rate Limit Handling

All API calls use `executeWithRetry()` for automatic retry on 429 errors:

```typescript
const result = await executeWithRetry(() =>
    this.textProvider.generateCompletion([...])
);
```

Exponential backoff: 10s → 20s → 40s → 80s → 160s, max 5 retries.
Handles provider rate limits such as Pollinations' per-model limits.

### Logging

**Convention: Never use `console.*` in library modules.** Use `logger.info/warn/error("msg", { cli: true })` for user-facing output and `logger.info/warn/error()` for diagnostics.

```typescript
import { logger } from "./utils/index.js";

// User-facing output (file + console, respects MCP mode)
logger.info("✓ Created SalesChannel", { cli: true });
logger.warn("⚠ Rate limited", { cli: true });
logger.error("✗ Failed", { cli: true });

// Diagnostic logging (file only)
logger.debug("Debug info", { data: someData });
logger.info("Info message");
logger.warn("Recoverable issue", { data: context });
logger.error("Operation failed", { data: error });

// File + console with data
logger.info("Created entity", { cli: true, data: { id, name } });

// Shopware API errors (file + console unless MCP mode)
logger.apiError("endpoint", 500, response);

// Cleanup old logs (keeps last 10 by default)
logger.cleanup(10);
```

Logs are written to `logs/generator-{timestamp}.log`. Clear with `bun run logs:clear`.

**Allowed `console.*` usage:**

- CLI entry points only: `main.ts`, `*-cli.ts`, `server.ts`
- The `logger.ts` file itself
