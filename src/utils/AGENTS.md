# Utilities Documentation

Internal documentation for AI agents working on the utils module.

## Overview

The utils module provides shared utility functions to avoid code duplication across the codebase.

## Available Utilities

### retry.ts

Retry logic with exponential backoff:

```typescript
import { executeWithRetry, sleep } from "./utils/index.js";

// Retry with backoff
const result = await executeWithRetry(() => apiCall(), {
    maxRetries: 3,
    baseDelay: 2000,
});

// Simple sleep
await sleep(1000);
```

Settings:

- Exponential backoff: 10s → 20s → 40s → 80s → 160s
- Max 5 retries
- Handles 429 (rate limit) errors automatically

### strings.ts

String normalization and hashing:

```typescript
import {
    normalizeDescription,
    stripHtml,
    capitalizeString,
    createShortHash,
} from "./utils/index.js";

const clean = normalizeDescription("<p>HTML &amp; entities</p>"); // "HTML & entities"
const text = stripHtml("<b>Bold</b> text"); // "Bold text"
const title = capitalizeString("hello"); // "Hello"

// Deterministic short hash (djb2 algorithm) - useful for unique suffixes
const hash = createShortHash("long-option-name-suffix", 5); // e.g. "a3x1k"
const hash2 = createShortHash("long-option-name-suffix", 5); // same: "a3x1k"

// Deterministic numeric-only hash - used for EAN generation (collision-resistant)
import { generateNumericHash } from "./utils/index.js";
const digits = generateNumericHash("product-id-ean", 12); // "847392018473"
// Same input always produces the same 12-digit string; uses djb2 + digit cycling to avoid collisions
```

### category-tree.ts

Category tree operations:

```typescript
import { countCategories, getLeafCategories, collectCategoryIdsByPath } from "./utils/index.js";

const count = countCategories(tree);
const leaves = getLeafCategories(tree);
const ids = collectCategoryIdsByPath(tree); // Map<path, id> (e.g., "Living Room > Sofas")

// visible: false for categories without products in or below them (used by the upload)
const nodes = hideEmptyCategories(tree, productCategoryIds);
```

### concurrency.ts

Concurrency limiting for parallel operations:

```typescript
import { ConcurrencyLimiter } from "./utils/index.js";

const limiter = new ConcurrencyLimiter(5);
const results = await limiter.all(tasks.map((t) => () => processTask(t)));
```

### color-palette.ts

Color handling, fuzzy matching, and contrast utilities:

```typescript
import { getHexColor, findClosestColor, getContrastTextColor } from "./utils/index.js";

const hex = getHexColor("red"); // hex of the curated "Red" shade
const match = findClosestColor("dark burgundy"); // { name: "Burgundy", hex: ... } (closest by name)

// WCAG 2.0 relative luminance — returns "#000000" or "#ffffff" for optimal contrast
const textColor = getContrastTextColor("#E91E63"); // "#ffffff" (white on dark pink)
const textColor2 = getContrastTextColor("#FFD700"); // "#000000" (black on gold)
```

`getContrastTextColor()` is used by the theme processor to derive `sw-color-buy-button-text`
from the brand primary color, ensuring readable button text regardless of the chosen brand color.

The palette hex values come from the curated shades in `fixtures/property-groups.ts`, so a
shade has the same hex everywhere.

### color-normalize.ts

Maps raw colour values to shades and families (pure, no AI):

```typescript
import { normalizeColorName, resolveShade, estimateShade, familyFromHex } from "./utils/index.js";

normalizeColorName("navy blue"); // "Navy"
normalizeColorName("grey"); // "Gray"
normalizeColorName("3 colours"); // "Multicolor"
normalizeColorName("black & white"); // "Black/White"

resolveShade("Navy"); // { name: "Navy", hex: "...", family: "blue" }
resolveShade("Dusty Rose", learned); // learned shade, or null when unknown
estimateShade("Dusty Rose"); // no-AI fallback: closest palette match or neutral gray
familyFromHex("#8B4513"); // "brown"
```

Resolution order in `resolveShade`: curated shade → learned shade (`color-shades.json`) →
image colour (Multicolor, Rainbow, ...) → combination of two curated colours (family
`multicolor`). Unknown names return `null` and go to the AI classifier during hydration.

### image-compress.ts

`compressImage(base64)` re-encodes a generated image as WebP quality 80 (`IMAGE_WEBP_QUALITY`)
with `sharp`, at its native size. Providers return near-lossless images (OpenAI WebP at quality
100, median ~1.2 MB); quality 80 looks the same and is 3-9% of the size. Every save of a
generated image calls it before writing the cache: product, category and CMS images, colour
variant images and `image fix`. Theme media skip it, `trimAndResize` already re-encodes them.

The input is returned unchanged when the result is not at least 25% smaller or the data is not
an image. An image that is already WebP 80 only shrinks by ~10% on a second pass, so it is never
compressed twice and a re-run does not lose quality.

### image-format.ts

`detectImageFormat(buffer)` returns `{ extension, mimeType }` from the magic bytes (jpg, png, gif,
webp; unknown falls back to jpg). Used by media uploads and by the OpenAI image edit upload.

### image-prompt.ts

Guard against real trademarks in generated images:

```typescript
import { withFictionalBranding } from "./utils/index.js";

const prompt = withFictionalBranding("Vitamin D3 Capsules, front view on white background");
// "... background. Any brand names, logos or label text shown must be invented and fictional. ..."
```

Every image prompt (product, category, CMS, theme, image fix) goes through it where the prompt is
built, so the cached metadata stores the exact prompt that was sent. Image models otherwise put real
brand names on packaging. Text the prompt asks for explicitly (the store name in the logo) stays allowed.

### property-collector.ts

Collect and deduplicate property groups:

```typescript
import { PropertyCollector } from "./utils/index.js";

const collector = new PropertyCollector();
collector.addFromProducts(products);
const groups = collector.getPropertyGroups();
```

### validation.ts

Input validation:

```typescript
import { validateSubdomainName } from "./utils/index.js";

const result = validateSubdomainName("My Store");
// { valid: true, sanitized: "my-store" }
```

### blueprint-validation.ts

Blueprint validation before syncing to Shopware:

```typescript
import { validateBlueprint, hasValidationIssues, isIncompleteHydration } from "./utils/index.js";

// Validate with auto-fix
const result = validateBlueprint(blueprint, { autoFix: true, logFixes: true });
// { valid: true, issues: [], fixesApplied: 2 }

// Quick check without auto-fix
if (hasValidationIssues(blueprint)) {
    logger.error("Blueprint has issues", { cli: true });
}

// Check if failure is due to incomplete hydration (recoverable by re-running hydration)
if (!result.valid && isIncompleteHydration(result)) {
    // Blueprint has no products or no categories — likely a failed hydration attempt
    // Safe to delete and re-hydrate
}
```

Checks for:

**Errors (block sync):**

- **Duplicate product names** (auto-fixable: appends "(2)", "(3)" suffix)
- **Placeholder names** (e.g., "Product 1", "Top Category 1")
- **Missing required fields** (salesChannel.name, products, categories)
- **Empty property options** in property groups
- **Products with no categories** assigned
- **Invalid category references** (products referencing non-existent categories)

**Warnings (allow sync but log):**

- **Duplicate category names** at same level
- **Products only in top-level categories** (should have subcategory assignments)
- **Missing color hex codes** for color properties
- **Orphan property references** (products referencing non-existent groups)
- **Products without image descriptions**
- **Products with empty image prompts**
- **Products without properties**
- **Products without manufacturer**

Used automatically in the sync flow before uploading to Shopware.

### logger.ts

File-based logging with MCP-safe console output:

```typescript
import { logger } from "./utils/index.js";

// User-facing output (file + console, respects MCP mode)
logger.info("✓ Created SalesChannel", { cli: true });
logger.warn("⚠ Rate limited", { cli: true });
logger.error("✗ Upload failed", { cli: true });

// Diagnostic logging (file only)
logger.debug("Debug info", { data });
logger.info("Info message");
logger.warn("Recoverable issue", { context });
logger.error("Operation failed", { error });

// Special methods
logger.apiError("endpoint", 500, response); // File + console (unless MCP)

// Log cleanup (keeps last 10 files by default)
const deleted = logger.cleanup(10);
```

Logs are written to `logs/generator-{timestamp}.log`.

**Convention: Never use `console.*` directly in library modules.**

- Use `logger.info/warn/error("msg", { cli: true })` for user-facing output (respects MCP mode)
- Use `logger.info/warn/error()` for diagnostic logging (file only)
- Only CLI entry points (`main.ts`, `*-cli.ts`, `server.ts`) may use `console.*` directly

### clone.ts

Typed deep-clone wrapper around `structuredClone`:

```typescript
import { cloneDeep } from "./utils/index.js";

const copy = cloneDeep(original); // same type as original, fully independent copy
```

Use this instead of `structuredClone` directly — it provides a single change point if the
cloning strategy ever needs to be swapped (e.g. JSON round-trip fallback, validation, logging).

### uuid.ts

```typescript
import { deterministicUUID, orderNumberFor, productNumberFor } from "./utils/index.js";

deterministicUUID("scale:loadtest:category:abc:0"); // same seed, same 32-char hex ID
productNumberFor(productId); // "AI-K3F9Q0ZT2M": short, stable, readable SKU
orderNumberFor(orderId); // "DEMO-K3F9Q0ZT2M": number of a demo order
```

Product numbers are derived from the product ID (sha256, 10 base36 characters), so re-uploads
keep the same number. Variant numbers add the option suffix (`variantProductNumber`).

## Import Pattern

Always import from the index for consistency:

```typescript
import {
    executeWithRetry,
    logger,
    validateSubdomainName,
    ConcurrencyLimiter,
} from "./utils/index.js";
```

## Adding New Utilities

1. Create `src/utils/my-utility.ts`
2. Export from `src/utils/index.ts`
3. Add tests in `tests/unit/my-utility.test.ts`
