/**
 * Variant listing config - which product the listing shows for a variant product
 *
 * Two price lines of the product box depend on it (see src/blueprint/price-display.ts):
 * - `variant-parent-price`: the listing shows the main product ("displayParent"), with a
 *   "From" price when the variants differ in price
 * - `variant-cheapest-price`: the listing shows the most expensive variant
 *   ("mainVariantId"), so the box adds "Variants from" with the cheapest sibling price
 *
 * All other variant parents get the Shopware default (null). Re-runs move a role cleanly.
 */

import type { BlueprintProduct } from "../types/index.js";
import type { PostProcessorContext } from "./index.js";

import { searchAllByFilter } from "../shopware/api-helpers.js";
import { logger } from "../utils/index.js";
import { syncWithRetry } from "./processor-utils.js";

/** `product.variantListingConfig` as written to Shopware */
export interface VariantListingConfig {
    displayParent: boolean;
    mainVariantId: string | null;
}

/** Child variant with its price, as read for the main variant pick */
export interface VariantChild {
    id: string;
    parentId?: string;
    price?: Array<{ gross?: number }> | null;
}

function grossPrice(child: VariantChild): number {
    return child.price?.[0]?.gross ?? 0;
}

/**
 * Most expensive child, so a cheaper sibling exists. Null when all children cost the same
 * (no "Variants from" line possible).
 */
export function pickMostExpensiveVariant(children: VariantChild[]): string | null {
    if (children.length < 2) return null;
    const sorted = [...children].sort(
        (a, b) => grossPrice(b) - grossPrice(a) || a.id.localeCompare(b.id)
    );
    const [top, bottom] = [sorted[0], sorted[sorted.length - 1]];
    if (!top || !bottom || grossPrice(top) === grossPrice(bottom)) return null;
    return top.id;
}

/** Listing config for one variant parent; null = Shopware default */
export function variantListingConfig(
    product: BlueprintProduct,
    mainVariantId: string | null
): VariantListingConfig | null {
    const role = product.metadata.priceDisplay;
    if (role === "variant-parent-price") return { displayParent: true, mainVariantId: null };
    if (role === "variant-cheapest-price" && mainVariantId) {
        return { displayParent: false, mainVariantId };
    }
    return null;
}

async function loadChildren(
    context: PostProcessorContext,
    parentId: string
): Promise<VariantChild[]> {
    return searchAllByFilter<VariantChild>(
        context,
        "product",
        [{ type: "equals", field: "parentId", value: parentId }],
        { includes: { product: ["id", "parentId", "price"] } }
    );
}

async function resolveMainVariantId(
    context: PostProcessorContext,
    product: BlueprintProduct
): Promise<string | null> {
    if (product.metadata.priceDisplay !== "variant-cheapest-price") return null;
    const mainVariantId = pickMostExpensiveVariant(await loadChildren(context, product.id));
    if (!mainVariantId) {
        logger.warn(`      ⚠ ${product.name}: variants share one price, no "Variants from" line`, {
            cli: true,
        });
    }
    return mainVariantId;
}

/**
 * Write the listing config of every variant parent (one sync). Returns an error message
 * on failure, null on success.
 */
export async function applyVariantListing(
    context: PostProcessorContext,
    variantProducts: BlueprintProduct[]
): Promise<string | null> {
    if (variantProducts.length === 0 || context.options.dryRun) return null;

    const payload = await Promise.all(
        variantProducts.map(async (product) => ({
            id: product.id,
            variantListingConfig: variantListingConfig(
                product,
                await resolveMainVariantId(context, product)
            ),
        }))
    );
    const response = await syncWithRetry(context, "variant listing config", {
        variantListing: { entity: "product", action: "upsert", payload },
    });
    if (response.ok) {
        const configured = payload.filter((p) => p.variantListingConfig !== null).length;
        logger.info(`    ✓ Listing display set for ${configured} variant products`, { cli: true });
        return null;
    }
    const message = `Failed to set the variant listing config: ${response.status} ${response.errorText ?? ""}`;
    logger.warn(message.trim(), { cli: true });
    return message.trim();
}
