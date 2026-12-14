/**
 * Price display check: every price line of the storefront product box has a product set
 * up for it in Shopware (see src/blueprint/price-display.ts), and the "Price display"
 * testing category lists them.
 */

import type { PriceDisplayRole } from "../../../src/types/index.js";
import type { FeatureCheck, FeatureCheckContext, FeatureCheckOutcome } from "./types.js";

import { PRICE_DISPLAY_CATEGORY } from "../../../src/post-processors/cms/price-display-category.js";
import { PRICE_DISPLAY_ROLES } from "../../../src/types/index.js";
import { fail, pass, skip } from "./types.js";

interface PriceValue {
    gross?: number;
    listPrice?: { gross?: number } | null;
    regulationPrice?: { gross?: number } | null;
}

/** Product as read for the price display check */
export interface PriceProductRow {
    id: string;
    parentId?: string | null;
    unitId?: string | null;
    purchaseUnit?: number | null;
    referenceUnit?: number | null;
    price?: PriceValue[] | null;
    prices?: Array<{ quantityStart?: number }> | null;
    variantListingConfig?: { displayParent?: boolean | null; mainVariantId?: string | null } | null;
    categoryIds?: string[] | null;
}

function gross(row: PriceProductRow | undefined): number {
    return row?.price?.[0]?.gross ?? 0;
}

/** Why the product cannot show its line; null when it can */
export function priceRoleProblem(
    role: PriceDisplayRole,
    product: PriceProductRow,
    children: PriceProductRow[]
): string | null {
    const price = product.price?.[0];
    switch (role) {
        case "reference-price": {
            const { unitId, purchaseUnit, referenceUnit } = product;
            const ok = unitId && purchaseUnit && referenceUnit && purchaseUnit !== referenceUnit;
            return ok ? null : "no unit with different purchase and reference unit";
        }
        case "list-price":
            if (!price?.listPrice) return "no list price";
            return price.regulationPrice ? "regulation price hides the list price" : null;
        case "regulation-price":
            return (price?.regulationPrice?.gross ?? 0) > (price?.gross ?? 0)
                ? null
                : "no regulation price above the price";
        case "tiered-price":
            return (product.prices?.length ?? 0) >= 2 ? null : "fewer than two quantity tiers";
        case "variant-parent-price":
            return (
                inheritedTiersProblem(product) ??
                (product.variantListingConfig?.displayParent ? null : "displayParent not set")
            );
        case "variant-cheapest-price":
            return inheritedTiersProblem(product) ?? cheapestSiblingProblem(product, children);
    }
}

/** Variants inherit the parent's quantity tiers, which replace the variant price lines */
function inheritedTiersProblem(product: PriceProductRow): string | null {
    return (product.prices?.length ?? 0) >= 2 ? "parent has quantity tiers" : null;
}

function cheapestSiblingProblem(
    product: PriceProductRow,
    children: PriceProductRow[]
): string | null {
    const mainId = product.variantListingConfig?.mainVariantId;
    if (!mainId) return "no main variant";
    const main = children.find((c) => c.id === mainId);
    if (!main) return "main variant not found";
    return children.some((c) => gross(c) < gross(main)) ? null : "no cheaper sibling variant";
}

async function loadRows(
    context: FeatureCheckContext,
    field: "id" | "parentId",
    ids: string[]
): Promise<PriceProductRow[]> {
    return context.api.searchEntities<PriceProductRow>(
        "product",
        [{ type: "equalsAny", field, value: ids }],
        { limit: 500, associations: { prices: {} } }
    );
}

/**
 * Why each product is missing from the "Price display" listing (no entry = listed). The
 * listing reads `categoryTree`, which Shopware only rebuilds when the product is written,
 * so a mapping row alone is not enough.
 */
async function categoryListingProblems(
    context: FeatureCheckContext,
    productIds: string[]
): Promise<Map<string, string>> {
    const rows = await context.api.searchEntities<{
        id: string;
        categoryTree?: string[] | null;
        categories?: Array<{ id: string; name?: string | null }> | null;
    }>("product", [{ type: "equalsAny", field: "id", value: productIds }], {
        limit: 100,
        associations: { categories: {} },
    });
    const problems = new Map<string, string>();
    for (const row of rows) {
        const category = row.categories?.find((c) => c.name === PRICE_DISPLAY_CATEGORY);
        if (!category) {
            problems.set(row.id, `not in "${PRICE_DISPLAY_CATEGORY}"`);
            continue;
        }
        if (!row.categoryTree?.includes(category.id)) {
            problems.set(row.id, `in "${PRICE_DISPLAY_CATEGORY}" but not in its category index`);
        }
    }
    return problems;
}

const priceDisplay: FeatureCheck = {
    name: "price-display",
    async run(context): Promise<FeatureCheckOutcome> {
        const holders = context.blueprint.products.filter((p) => p.metadata.priceDisplay);
        if (holders.length === 0) return skip("blueprint has no price display roles");

        const ids = holders.map((p) => p.id);
        const [rows, children, listingProblems] = await Promise.all([
            loadRows(context, "id", ids),
            loadRows(context, "parentId", ids),
            categoryListingProblems(context, ids),
        ]);
        const byId = new Map(rows.map((row) => [row.id, row]));

        const problems = holders.flatMap((product) => {
            const role = product.metadata.priceDisplay;
            const row = byId.get(product.id);
            if (!role) return [];
            if (!row) return [`${role}: ${product.name} not in Shopware`];
            const ownChildren = children.filter((c) => c.parentId === product.id);
            const problem = priceRoleProblem(role, row, ownChildren);
            const unlisted = listingProblems.get(product.id) ?? null;
            return [problem, unlisted]
                .filter((p): p is string => p !== null)
                .map((p) => `${role}: ${product.name} ${p}`);
        });
        const covered = new Set(holders.map((p) => p.metadata.priceDisplay));
        const missing = PRICE_DISPLAY_ROLES.filter((role) => !covered.has(role));

        if (problems.length > 0) return fail(problems.join("; "));
        const detail = `${covered.size}/${PRICE_DISPLAY_ROLES.length} price lines`;
        return pass(
            missing.length > 0 ? `${detail} (no product for ${missing.join(", ")})` : detail
        );
    },
};

export const PRICE_CHECKS: readonly FeatureCheck[] = [priceDisplay];
