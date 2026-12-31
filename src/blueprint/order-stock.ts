/**
 * Picks the line items of the demo orders and keeps track of how much was ordered, so the
 * orders never use more than a part of a product's stock (no AI, no Shopware calls).
 */

import type { BlueprintOrderItem, BlueprintProduct, VariantConfig } from "../types/index.js";

import { createWeightedPicker, seededPick } from "../utils/index.js";
import { capVariantConfigs, countVariants } from "./variant-settings.js";

/** Largest part of a product's blueprint stock that demo orders use */
export const ORDERABLE_STOCK_SHARE = 0.5;
/** Units per variant: the upload gives variants their own random stock of at least 10 */
export const MAX_ORDERED_UNITS_PER_VARIANT = 5;

/** Weighted picks before every product is checked for one that is still available */
const MAX_PICK_ATTEMPTS = 12;

type Random = () => number;

interface StockEntry {
    product: BlueprintProduct;
    /** Units left for orders that count */
    left: number;
    /** Same per variant; empty for products without variants */
    variantsLeft: number[];
}

/** What an order needs from the stock */
export interface ItemRequest {
    items: number;
    /** Largest number of purchase steps on top of the minimum quantity */
    maxExtraSteps: number;
    /** Cancelled orders give their stock back, so they do not count */
    reserve: boolean;
}

export type ItemPicker = (request: ItemRequest) => BlueprintOrderItem[];

/** Variant groups as the variant processor uploads them */
function uploadedVariantConfigs(product: BlueprintProduct, maxVariants: number): VariantConfig[] {
    const configs = product.metadata.isVariant ? (product.metadata.variantConfigs ?? []) : [];
    return configs.length > 0 ? capVariantConfigs(configs, maxVariants) : [];
}

/** Number of variants of a product at upload (0 = no variants) */
export function uploadedVariantCount(product: BlueprintProduct, maxVariants: number): number {
    return countVariants(uploadedVariantConfigs(product, maxVariants));
}

/**
 * Options of the variant an order item refers to, one per variant group. The last group
 * changes fastest. Undefined when the product has no such variant.
 */
export function variantOptionsAt(
    product: BlueprintProduct,
    variantIndex: number,
    maxVariants: number
): { group: string; option: string }[] | undefined {
    const configs = uploadedVariantConfigs(product, maxVariants);
    if (variantIndex < 0 || variantIndex >= countVariants(configs)) return undefined;

    let rest = variantIndex;
    return [...configs]
        .reverse()
        .map(({ group, selectedOptions }) => {
            const option = selectedOptions[rest % selectedOptions.length] ?? "";
            rest = Math.floor(rest / selectedOptions.length);
            return { group, option };
        })
        .reverse();
}

/** Create a picker that returns [] once no product is left */
export function createItemPicker(
    products: readonly BlueprintProduct[],
    maxVariants: number,
    random: Random
): ItemPicker {
    const entries = products
        .map((product) => createStockEntry(product, maxVariants))
        .filter((entry) => maxQuantity(entry) > 0);
    if (entries.length === 0) return () => [];

    const pickIndex = createWeightedPicker(
        entries.map((entry) => popularity(entry.product, random)),
        random
    );

    const pickEntry = (taken: ReadonlySet<string>): StockEntry | undefined => {
        const available = (entry: StockEntry): boolean =>
            !taken.has(entry.product.id) && maxQuantity(entry) > 0;
        for (let attempt = 0; attempt < MAX_PICK_ATTEMPTS; attempt++) {
            const entry = entries[pickIndex()];
            if (entry && available(entry)) return entry;
        }
        return entries.find(available);
    };

    return (request) => {
        const taken = new Set<string>();
        const items: BlueprintOrderItem[] = [];
        while (items.length < request.items) {
            const entry = pickEntry(taken);
            if (!entry) break;
            taken.add(entry.product.id);
            items.push(takeItem(entry, request, random));
        }
        return items;
    };
}

function createStockEntry(product: BlueprintProduct, maxVariants: number): StockEntry {
    return {
        product,
        left: Math.floor(product.stock * ORDERABLE_STOCK_SHARE),
        variantsLeft: Array.from(
            { length: uploadedVariantCount(product, maxVariants) },
            () => MAX_ORDERED_UNITS_PER_VARIANT
        ),
    };
}

/** Long tail: a few products sell a lot, topsellers more often than others */
function popularity(product: BlueprintProduct, random: Random): number {
    return (0.1 + random() ** 2) * (product.metadata.isTopseller ? 3 : 1);
}

/** Largest valid quantity that is still available (0 = none), respecting the purchase steps */
function maxQuantity(entry: StockEntry, variantIndex?: number): number {
    const { minPurchase = 1, maxPurchase, purchaseSteps = 1 } = entry.product.metadata;
    const variantLeft =
        variantIndex === undefined
            ? Math.max(...entry.variantsLeft)
            : (entry.variantsLeft[variantIndex] ?? 0);
    const available = Math.min(
        entry.left,
        maxPurchase ?? Infinity,
        entry.variantsLeft.length > 0 ? variantLeft : Infinity
    );
    if (available < minPurchase) return 0;
    return minPurchase + Math.floor((available - minPurchase) / purchaseSteps) * purchaseSteps;
}

function takeItem(entry: StockEntry, request: ItemRequest, random: Random): BlueprintOrderItem {
    const { product, variantsLeft } = entry;
    const { minPurchase = 1, purchaseSteps = 1 } = product.metadata;
    const orderable = variantsLeft
        .map((_, index) => index)
        .filter((index) => maxQuantity(entry, index) > 0);
    const variantIndex = orderable.length > 0 ? seededPick(orderable, random) : undefined;

    // Squared: most items are ordered once
    const extraSteps = Math.floor(random() ** 2 * (request.maxExtraSteps + 1));
    const quantity = Math.min(
        minPurchase + extraSteps * purchaseSteps,
        maxQuantity(entry, variantIndex)
    );

    if (request.reserve) {
        entry.left -= quantity;
        if (variantIndex !== undefined) {
            variantsLeft[variantIndex] = (variantsLeft[variantIndex] ?? 0) - quantity;
        }
    }
    return {
        productId: product.id,
        ...(variantIndex === undefined ? {} : { variantIndex }),
        quantity,
    };
}
