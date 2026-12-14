/**
 * "Testing > Products > Price display" - one listing page with every price line of the
 * product box (content/reference price, list price, regulation price, "From" prices,
 * "Variants from"). The products are the ones `applyPriceDisplay()` gave a role.
 *
 * Idempotent: the category is found by name, products that lost their role are unassigned.
 */

import type { BlueprintProduct } from "../../types/index.js";
import type { PostProcessorContext } from "../index.js";

import { findCategoryIdByName, searchAllByFilter } from "../../shopware/api-helpers.js";
import { generateUUID, logger } from "../../utils/index.js";
import { syncWithRetry } from "../processor-utils.js";

export const PRICE_DISPLAY_CATEGORY = "Price display";

/** Blueprint products that show one price line each (role order) */
export function priceDisplayProductIds(products: BlueprintProduct[]): string[] {
    return products.filter((p) => p.metadata.priceDisplay).map((p) => p.id);
}

/** Product IDs that exist in Shopware (an upload batch can fail) */
async function existingProductIds(context: PostProcessorContext, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const found = await searchAllByFilter<{ id: string }>(
        context,
        "product",
        [{ type: "equalsAny", field: "id", value: ids }],
        { includes: { product: ["id"] } }
    );
    const foundIds = new Set(found.map((p) => p.id));
    return ids.filter((id) => foundIds.has(id));
}

async function assignedProductIds(
    context: PostProcessorContext,
    categoryId: string
): Promise<string[]> {
    const assigned = await searchAllByFilter<{ id: string }>(
        context,
        "product",
        [{ type: "equals", field: "categories.id", value: categoryId }],
        { includes: { product: ["id"] } }
    );
    return assigned.map((p) => p.id);
}

function categoryOperations(
    category: { id: string; parentId: string },
    productIds: string[],
    staleIds: string[]
): Record<string, unknown> {
    return {
        priceDisplayCategory: {
            entity: "category",
            action: "upsert",
            payload: [
                {
                    id: category.id,
                    parentId: category.parentId,
                    name: PRICE_DISPLAY_CATEGORY,
                    active: true,
                    type: "page",
                    displayNestedProducts: false,
                    visible: true,
                },
            ],
        },
        // Assigned from the product side: Shopware only rebuilds a product's category index
        // (product.categoryTree, which the listing reads) when the product itself is written.
        // A nested "products" list on the category adds the mapping rows but leaves the index stale.
        assignProducts: {
            entity: "product",
            action: "upsert",
            payload: productIds.map((id) => ({ id, categories: [{ id: category.id }] })),
        },
        // Shopware rejects sync operations with an empty payload
        ...(staleIds.length > 0 && {
            unassignStale: {
                entity: "product_category",
                action: "delete",
                payload: staleIds.map((productId) => ({ productId, categoryId: category.id })),
            },
        }),
    };
}

/**
 * Create or update the "Price display" category under `parentId`. Returns an error
 * message, or null when it was saved (or there is nothing to show).
 */
export async function ensurePriceDisplayCategory(
    context: PostProcessorContext,
    parentId: string
): Promise<string | null> {
    const productIds = await existingProductIds(
        context,
        priceDisplayProductIds(context.blueprint.products)
    );
    if (productIds.length === 0) {
        logger.warn(
            `    ⚠ No price display products in Shopware, skipped "${PRICE_DISPLAY_CATEGORY}"`,
            {
                cli: true,
            }
        );
        return null;
    }

    const existingId = await findCategoryIdByName(context, PRICE_DISPLAY_CATEGORY, parentId);
    const categoryId = existingId ?? generateUUID();
    const wanted = new Set(productIds);
    const staleIds = existingId
        ? (await assignedProductIds(context, existingId)).filter((id) => !wanted.has(id))
        : [];

    const response = await syncWithRetry(
        context,
        "price display category",
        categoryOperations({ id: categoryId, parentId }, productIds, staleIds)
    );
    if (!response.ok) {
        return `Failed to save "${PRICE_DISPLAY_CATEGORY}": ${response.status} ${response.errorText ?? ""}`.trim();
    }
    const action = existingId ? "Updated" : "Created";
    logger.info(`    ✓ ${action} "${PRICE_DISPLAY_CATEGORY}" with ${productIds.length} products`, {
        cli: true,
    });
    return null;
}
