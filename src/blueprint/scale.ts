/**
 * Scale a hydrated seed store to a large catalog without AI (load tests).
 *
 * The seed products are copied as often as needed to reach the product count. The category
 * tree is used once: every copy goes into the categories of its seed product, so the
 * navigation stays the size of the seed and listings get deeper, like a large real shop.
 * All IDs are deterministic, so re-runs give the same catalog. Copy 0 keeps the seed names,
 * prices and images. Later copies get a model code ("10.9-Inch Tablet KV-4821"), a seeded
 * price spread and share the images of their copy-0 product (`metadata.imageSourceId`).
 *
 * The saved blueprint holds only copy 0 and a recipe (`blueprint.scale`). The upload builds
 * the catalog slice by slice (`catalogSlice`), so 1M products never sit in one JSON file or
 * in memory at once. Pure: no IO.
 */

import type {
    Blueprint,
    BlueprintCategory,
    BlueprintProduct,
    HydratedBlueprint,
    ProductMetadata,
    ScaleRecipe,
} from "../types/index.js";

import {
    cloneDeep,
    createSeededRandom,
    deriveProductSeoMeta,
    deterministicUUID,
} from "../utils/index.js";
import { generateEan13 } from "./generator.js";

/** Prices of copies vary by up to this share around the seed price */
const PRICE_SPREAD = 0.2;

/** Products per upload slice (rounded up to whole copies of the seed) */
export const DEFAULT_SLICE_SIZE = 10_000;

export interface ScaleCatalogOptions {
    /** Name of the new SalesChannel */
    name: string;
    /** Number of products of the new catalog */
    products: number;
    /** Products per upload slice (default `DEFAULT_SLICE_SIZE`, rounded up to whole copies) */
    sliceSize?: number;
    /** Timestamp for createdAt and hydratedAt (default: now) */
    now?: string;
}

export interface ScaledCatalog {
    /** Copy 0 of the seed plus the recipe for the rest (`blueprint.scale`) */
    blueprint: HydratedBlueprint;
    /** Number of copies of the seed (the last one can be partial) */
    copies: number;
    /** Seed product ID → copy-0 product ID (the product that owns the images) */
    productIds: Map<string, string>;
    /** Seed category ID → copy-0 category ID (the category that owns the banner) */
    categoryIds: Map<string, string>;
}

/** ID of the copy of a seed product */
export function scaledProductId(name: string, seedId: string, copy: number): string {
    return deterministicUUID(`scale:${name}:product:${seedId}:${copy}`);
}

/** ID of the copy of a seed category */
export function scaledCategoryId(name: string, seedId: string, copy: number): string {
    return deterministicUUID(`scale:${name}:category:${seedId}:${copy}`);
}

/** Copies with a 4-digit model number; later copies get 5 digits */
const FOUR_DIGIT_CODES = 9000;
/** Step between the model numbers of two copies (prime, so numbers do not repeat) */
const MODEL_NUMBER_STEP = 7919;

/**
 * Name of a product copy: the seed name for copy 0, then the seed name with a model code
 * like a product line ("10.9-Inch Tablet KV-4821"). The prefix comes from the brand (else the
 * product name), the number is unique per copy and seeded by the seed product.
 */
export function scaledProductName(seed: BlueprintProduct, copy: number): string {
    return copyName(seed, seed.id, copy);
}

/** Name of copy `copy` of a product whose seed product has the ID `seedId` */
function copyName(product: BlueprintProduct, seedId: string, copy: number): string {
    if (copy === 0) return product.name;
    return `${product.name} ${modelCode(product, seedId, copy)}`;
}

function modelCode(product: BlueprintProduct, seedId: string, copy: number): string {
    const prefix = initials(product.metadata.manufacturerName ?? product.name);
    if (copy >= FOUR_DIGIT_CODES) return `${prefix}-${10_000 + copy}`;
    const offset = Math.floor(createSeededRandom(`scale-model:${seedId}`)() * FOUR_DIGIT_CODES);
    const number = 1000 + ((copy * MODEL_NUMBER_STEP + offset) % FOUR_DIGIT_CODES);
    return `${prefix}-${number}`;
}

/** Two upper-case letters from the first letters of the words ("Kaventra Audio" → "KA") */
function initials(text: string): string {
    const letters = text.match(/[A-Za-z]+/g) ?? [];
    const code =
        letters.length >= 2
            ? `${letters[0]?.[0] ?? ""}${letters[1]?.[0] ?? ""}`
            : (letters[0] ?? "").slice(0, 2);
    return code.toUpperCase().padEnd(2, "X");
}

/**
 * Build the blueprint of a catalog with `options.products` products from a hydrated seed:
 * copy 0 of the seed plus the recipe for the other copies (`catalogSlice` builds them)
 */
export function scaleCatalog(seed: HydratedBlueprint, options: ScaleCatalogOptions): ScaledCatalog {
    const seedProducts = seed.products;
    if (seedProducts.length === 0) throw new Error("Seed blueprint has no products");
    assertPositiveInteger("Product count", options.products);
    if (options.sliceSize !== undefined) assertPositiveInteger("Slice size", options.sliceSize);

    const { name } = options;
    const copies = Math.ceil(options.products / seedProducts.length);
    const now = options.now ?? new Date().toISOString();

    const firstSeeds = seedProducts.slice(0, options.products);
    const products = firstSeeds.map((product) => firstCopy(product, name));
    const scale: ScaleRecipe = {
        seed: seed.salesChannel.name,
        products: options.products,
        sliceSize: wholeCopies(options.sliceSize ?? DEFAULT_SLICE_SIZE, products.length),
        seedProductIds: Object.fromEntries(
            products.map((product, index) => [product.id, firstSeeds[index]?.id ?? ""])
        ),
    };

    const { baseUrl: _baseUrl, ...salesChannel } = seed.salesChannel;
    // The seed's demo customers and orders carry the IDs of the seed store
    const { customers: _customers, orders: _orders, ...seedCatalog } = seed;
    return {
        blueprint: {
            ...cloneDeep(seedCatalog),
            salesChannel: { ...salesChannel, name },
            categories: seed.categories.map((category) => copyCategory(category, name)),
            products,
            createdAt: now,
            hydratedAt: now,
            scale,
        },
        copies,
        productIds: new Map(firstSeeds.map((p) => [p.id, scaledProductId(name, p.id, 0)])),
        categoryIds: new Map(
            flattenCategories(seed.categories).map((c) => [c.id, scaledCategoryId(name, c.id, 0)])
        ),
    };
}

/** The seed category and its children with the IDs of the scaled catalog (banners kept) */
function copyCategory(category: BlueprintCategory, name: string): BlueprintCategory {
    const { children, parentId, ...rest } = category;
    return {
        ...rest,
        id: scaledCategoryId(name, category.id, 0),
        ...(parentId && { parentId: scaledCategoryId(name, parentId, 0) }),
        children: children.map((child) => copyCategory(child, name)),
    };
}

function assertPositiveInteger(label: string, value: number): void {
    if (Number.isInteger(value) && value >= 1) return;
    throw new Error(`${label} must be a positive integer, got ${value}`);
}

/** Slice size rounded up to whole copies, so every slice starts with a seed's first product */
function wholeCopies(sliceSize: number, copySize: number): number {
    return Math.ceil(sliceSize / copySize) * copySize;
}

/** Copy 0 of a seed product: new ID, EAN and categories, everything else kept */
function firstCopy(seed: BlueprintProduct, name: string): BlueprintProduct {
    const id = scaledProductId(name, seed.id, 0);
    return {
        ...cloneDeep(seed),
        id,
        // Every copy goes into the categories of its seed product (one category tree)
        primaryCategoryId: scaledCategoryId(name, seed.primaryCategoryId, 0),
        categoryIds: seed.categoryIds.map((categoryId) => scaledCategoryId(name, categoryId, 0)),
        metadata: { ...cloneDeep(seed.metadata), ean: generateEan13(id) },
    };
}

/** Share of later copies that keep their seed's reviews */
export const COPY_REVIEW_SHARE = 0.1;

/**
 * Copy `copy` (1 or later) of a copy-0 product: model code in the name, seeded price, its own
 * EAN and manufacturer number, the images of the copy-0 product, no price display role (one
 * product per role is enough, copy 0 keeps them) and reviews only in a long tail.
 */
function laterCopy(
    first: BlueprintProduct,
    seedId: string,
    name: string,
    copy: number
): BlueprintProduct {
    const id = scaledProductId(name, seedId, copy);
    const productName = copyName(first, seedId, copy);
    const { priceDisplay: _priceDisplay, ...metadata } = cloneDeep(first.metadata);
    return {
        ...cloneDeep(first),
        id,
        name: productName,
        price: spreadPrice(first.price, id),
        ...deriveProductSeoMeta(productName, first.description),
        metadata: {
            ...metadata,
            ean: generateEan13(id),
            manufacturerNumber: `${first.metadata.manufacturerNumber}-${copy}`,
            imageSourceId: first.id,
            imageSourceName: first.name,
            reviewCount: copyReviewCount(first.metadata.reviewCount, id),
        },
    };
}

// =============================================================================
// Slices (upload)
// =============================================================================

/** Product count of the whole catalog (a scaled blueprint holds only copy 0) */
export function catalogProductCount(blueprint: Blueprint): number {
    return blueprint.scale?.products ?? blueprint.products.length;
}

/** Number of upload slices (1 for a normal blueprint) */
export function catalogSliceCount(blueprint: Blueprint): number {
    const { scale } = blueprint;
    if (!scale) return 1;
    return Math.ceil(scale.products / scale.sliceSize);
}

/**
 * "Error: ..." line when a run cannot resume at slice `fromSlice` (1-based, like the log line
 * "Slice 6/25"), undefined when it can. Undefined and 1 are always valid (start at the beginning).
 */
export function fromSliceError(
    blueprint: Blueprint,
    fromSlice: number | undefined
): string | undefined {
    if (fromSlice === undefined || fromSlice === 1) return undefined;
    if (!Number.isInteger(fromSlice) || fromSlice < 1) {
        return `Error: fromSlice must be a whole number of 1 or more (got: ${fromSlice})`;
    }
    const count = catalogSliceCount(blueprint);
    if (count === 1) {
        return `Error: Cannot resume at slice ${fromSlice}: the catalog has one slice (only catalogs from blueprint scale have more)`;
    }
    if (fromSlice > count) {
        return `Error: Cannot resume at slice ${fromSlice}: the catalog has ${count} slices`;
    }
    return undefined;
}

/**
 * The blueprint with the products of slice `index` (built in memory from copy 0). A normal
 * blueprint has one slice: itself.
 */
export function catalogSlice(blueprint: HydratedBlueprint, index: number): HydratedBlueprint {
    const { scale } = blueprint;
    if (!scale) return blueprint;
    const start = index * scale.sliceSize;
    const end = Math.min(scale.products, start + scale.sliceSize);
    const products = Array.from({ length: Math.max(0, end - start) }, (_, offset) =>
        catalogProductAt(blueprint, scale, start + offset)
    );
    return { ...blueprint, products };
}

/** IDs of every product of the catalog, over all slices (no product objects built) */
export function catalogProductIds(blueprint: Blueprint): string[] {
    const { scale } = blueprint;
    if (!scale) return blueprint.products.map((p) => p.id);
    const firstIds = blueprint.products.map((p) => p.id);
    const name = blueprint.salesChannel.name;
    return Array.from({ length: scale.products }, (_, index) => {
        const copy = Math.floor(index / firstIds.length);
        const firstId = firstIds[index % firstIds.length] ?? "";
        return copy === 0 ? firstId : scaledProductId(name, seedIdOf(scale, firstId), copy);
    });
}

function catalogProductAt(
    blueprint: HydratedBlueprint,
    scale: ScaleRecipe,
    index: number
): BlueprintProduct {
    const { products } = blueprint;
    const first = products[index % products.length];
    if (!first) throw new Error(`Scaled blueprint has no product ${index % products.length}`);
    const copy = Math.floor(index / products.length);
    if (copy === 0) return first;
    return laterCopy(first, seedIdOf(scale, first.id), blueprint.salesChannel.name, copy);
}

function seedIdOf(scale: ScaleRecipe, firstId: string): string {
    const seedId = scale.seedProductIds[firstId];
    if (!seedId) throw new Error(`Scale recipe has no seed product for ${firstId}`);
    return seedId;
}

/**
 * Reviews of a later copy: only a long tail keeps the seed's reviews, like a real catalog
 * where most products have none. Seeded by the product ID (same on every run).
 */
export function copyReviewCount(
    seedReviewCount: ProductMetadata["reviewCount"],
    productId: string
): ProductMetadata["reviewCount"] {
    const random = createSeededRandom(`scale-reviews:${productId}`);
    return random() < COPY_REVIEW_SHARE ? seedReviewCount : 0;
}

/** Seed price moved by up to ±20%, seeded by the product ID (same on every run) */
function spreadPrice(price: number, productId: string): number {
    const random = createSeededRandom(`scale-price:${productId}`);
    const factor = 1 - PRICE_SPREAD + random() * PRICE_SPREAD * 2;
    return Math.max(0.01, Math.round(price * factor * 100) / 100);
}

function flattenCategories(categories: BlueprintCategory[]): BlueprintCategory[] {
    return categories.flatMap((c) => [c, ...flattenCategories(c.children)]);
}
