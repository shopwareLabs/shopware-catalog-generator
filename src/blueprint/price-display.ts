/**
 * Price display - make every price line of the storefront product box visible (no AI)
 *
 * The product box (`component/product/card/price-unit.html.twig`) hides some price lines
 * behind others: a regulation price hides the list price, a "From" price hides both. So
 * the lines only show up on separate products. This module gives each line
 * (`PRICE_DISPLAY_ROLES`) to at least one product and sets the product up for it.
 *
 * It also splits the sale products: each one shows either a struck-through list price or a
 * "Previously" regulation price (seeded 50/50 by product ID).
 *
 * Idempotent and deterministic: products keep a role as long as they fit it, new roles go to
 * the best candidate by a seeded rank. Runs after hydration and in `generate` (older
 * blueprints and templates), like the colour system.
 */

import type {
    BlueprintProduct,
    HydratedBlueprint,
    PriceDisplayRole,
    SalePriceStyle,
} from "../types/index.js";

import { PRICE_DISPLAY_ROLES } from "../types/index.js";
import { createSeededRandom } from "../utils/index.js";

/** Sale percentage for products that become a sale product for a role */
const DEFAULT_SALE_PERCENTAGE = 0.2;

/** Tiered products need stock for the 50+ tier */
const TIERED_MIN_STOCK = 500;

/** Result of `applyPriceDisplay` */
export interface PriceDisplayResult {
    /** Product name per role */
    assigned: Partial<Record<PriceDisplayRole, string>>;
    /** Roles no product fits (e.g. no packed product for the reference price) */
    missing: PriceDisplayRole[];
}

interface RoleRule {
    /** Whether the product can show this line */
    fits: (product: BlueprintProduct) => boolean;
    /** Whether the product shows it already without changes (preferred candidates) */
    ready: (product: BlueprintProduct) => boolean;
    /** Set the product up for the role */
    apply: (product: BlueprintProduct) => void;
}

/** Variant parent whose variants differ in price (needed for "From" and "Variants from") */
export function hasVariantPriceSpread(product: BlueprintProduct): boolean {
    if (!product.metadata.isVariant) return false;
    return (product.metadata.variantConfigs ?? []).some((config) => {
        const modifiers = config.selectedOptions.map((o) => config.priceModifiers[o] ?? 1);
        return new Set(modifiers).size > 1;
    });
}

/** Packaging Shopware can calculate a reference price for (both units > 0 and different) */
function hasReferencePrice(product: BlueprintProduct): boolean {
    const packaging = product.metadata.packaging;
    if (!packaging) return false;
    return (
        packaging.purchaseUnit > 0 &&
        packaging.referenceUnit > 0 &&
        packaging.purchaseUnit !== packaging.referenceUnit
    );
}

/** Simple product without tiers: list and regulation price are not hidden by a "From" price */
function showsSalePrice(product: BlueprintProduct): boolean {
    return !product.metadata.isVariant && !product.metadata.hasTieredPricing;
}

/**
 * Variant parent for a variant line. Without tiers: the variants inherit the parent's
 * advanced prices, so the box would show a tier "From" price instead of the variant line.
 */
function showsVariantPrice(product: BlueprintProduct): boolean {
    return hasVariantPriceSpread(product) && !product.metadata.hasTieredPricing;
}

function setSale(product: BlueprintProduct, style: SalePriceStyle): void {
    product.metadata.hasSalesPrice = true;
    product.metadata.salePercentage ??= DEFAULT_SALE_PERCENTAGE;
    product.metadata.salePriceStyle = style;
}

function hasSale(product: BlueprintProduct, style: SalePriceStyle): boolean {
    return product.metadata.hasSalesPrice && product.metadata.salePriceStyle === style;
}

const ROLE_RULES: Record<PriceDisplayRole, RoleRule> = {
    "reference-price": {
        fits: (p) => !p.metadata.isVariant && hasReferencePrice(p),
        ready: () => true,
        apply: () => {},
    },
    "list-price": {
        fits: showsSalePrice,
        ready: (p) => hasSale(p, "list-price"),
        apply: (p) => setSale(p, "list-price"),
    },
    "regulation-price": {
        fits: showsSalePrice,
        ready: (p) => hasSale(p, "regulation-price"),
        apply: (p) => setSale(p, "regulation-price"),
    },
    "tiered-price": {
        fits: (p) => !p.metadata.isVariant,
        ready: (p) => p.metadata.hasTieredPricing && !p.metadata.hasSalesPrice,
        apply: (p) => {
            p.metadata.hasTieredPricing = true;
            p.metadata.maxPurchase = undefined;
            p.stock = Math.max(p.stock, TIERED_MIN_STOCK);
        },
    },
    "variant-parent-price": {
        fits: showsVariantPrice,
        ready: () => true,
        apply: () => {},
    },
    "variant-cheapest-price": {
        fits: showsVariantPrice,
        ready: () => true,
        apply: () => {},
    },
};

/** Most constrained roles first, so they get the rare candidates */
const ASSIGN_ORDER: PriceDisplayRole[] = [
    "reference-price",
    "variant-parent-price",
    "variant-cheapest-price",
    "tiered-price",
    "list-price",
    "regulation-price",
];

function rank(seed: string): number {
    return createSeededRandom(seed)();
}

/** Seeded 50/50 split of sale products into list price and regulation price */
export function defaultSalePriceStyle(productId: string): SalePriceStyle {
    return rank(`sale-style:${productId}`) < 0.5 ? "list-price" : "regulation-price";
}

function assignSaleStyles(products: BlueprintProduct[]): void {
    for (const product of products) {
        if (!product.metadata.hasSalesPrice || product.metadata.salePriceStyle) continue;
        product.metadata.salePriceStyle = defaultSalePriceStyle(product.id);
    }
}

/** Drop roles the product no longer fits (e.g. the price pass removed its pack) */
function dropStaleRoles(products: BlueprintProduct[]): void {
    for (const product of products) {
        const role = product.metadata.priceDisplay;
        if (role && ROLE_RULES[role].fits(product)) continue;
        product.metadata.priceDisplay = undefined;
    }
}

/** Whether the product is already set up for a role */
function isReadyFor(product: BlueprintProduct, role: PriceDisplayRole): boolean {
    const rule = ROLE_RULES[role];
    return rule.fits(product) && rule.ready(product);
}

/**
 * Candidate order: products already set up for this role first, products set up for
 * another role last (a list-price sale product should not become the tiered product)
 */
function candidateScore(product: BlueprintProduct, role: PriceDisplayRole): number {
    const tier = isReadyFor(product, role)
        ? 0
        : PRICE_DISPLAY_ROLES.some((other) => other !== role && isReadyFor(product, other))
          ? 2
          : 1;
    return tier + rank(`price-display:${role}:${product.id}`);
}

function bestCandidate(
    candidates: BlueprintProduct[],
    role: PriceDisplayRole
): BlueprintProduct | undefined {
    return candidates.sort(
        (a, b) => candidateScore(a, role) - candidateScore(b, role) || a.id.localeCompare(b.id)
    )[0];
}

/**
 * Free product for the role. Without one, take a product from a role assigned later
 * (it is picked again from the free products), so a rare role like the reference price
 * is not lost to a common one.
 */
function pickCandidate(
    products: BlueprintProduct[],
    role: PriceDisplayRole
): BlueprintProduct | undefined {
    const fitting = products.filter((p) => ROLE_RULES[role].fits(p));
    const free = bestCandidate(
        fitting.filter((p) => !p.metadata.priceDisplay),
        role
    );
    if (free) return free;

    const later = new Set(ASSIGN_ORDER.slice(ASSIGN_ORDER.indexOf(role) + 1));
    const taken = bestCandidate(
        fitting.filter((p) => p.metadata.priceDisplay && later.has(p.metadata.priceDisplay)),
        role
    );
    if (taken) taken.metadata.priceDisplay = undefined;
    return taken;
}

/**
 * Give every price line of the product box at least one product (mutates the blueprint).
 * Products that keep their role are not changed again.
 */
export function applyPriceDisplay(
    blueprint: Pick<HydratedBlueprint, "products">
): PriceDisplayResult {
    const { products } = blueprint;
    assignSaleStyles(products);
    dropStaleRoles(products);

    const result: PriceDisplayResult = { assigned: {}, missing: [] };
    for (const role of ASSIGN_ORDER) {
        const holder =
            products.find((p) => p.metadata.priceDisplay === role) ?? pickCandidate(products, role);
        if (!holder) {
            result.missing.push(role);
            continue;
        }
        holder.metadata.priceDisplay = role;
        ROLE_RULES[role].apply(holder);
        result.assigned[role] = holder.name;
    }
    return result;
}

/** Output lines for a price display result (generate and hydrate) */
export function formatPriceDisplay(result: PriceDisplayResult): string[] {
    const assigned = PRICE_DISPLAY_ROLES.filter((role) => result.assigned[role]).length;
    const lines = [`  Price display: ${assigned}/${PRICE_DISPLAY_ROLES.length} product box lines`];
    if (result.missing.includes("reference-price")) {
        lines.push(
            `  ⚠ No packed product for the reference price. Add packs with: ` +
                `blueprint hydrate --only=packaging`
        );
    }
    const otherMissing = result.missing.filter((role) => role !== "reference-price");
    if (otherMissing.length > 0) {
        lines.push(`  ⚠ No product fits: ${otherMissing.join(", ")}`);
    }
    return lines;
}
