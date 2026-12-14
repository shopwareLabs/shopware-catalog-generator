/**
 * Packaging hydrator - make sure a few products are sold in packs (one small AI call)
 *
 * The content and reference price line of the product box ("6 Piece ($1.56 / 1 Piece)")
 * only shows for products with a pack unit. The blueprint generator hands out packs at
 * random and the price pass drops the ones that do not fit, so a store can end up with
 * none. This pass asks the AI which products shops really sell in one of the
 * PACKAGING_OPTIONS packs and gives those products the pack and a price for the whole pack.
 *
 * No AI call when the store already has MIN_PACKED_PRODUCTS packed products.
 */

import { z } from "zod";

import type {
    BlueprintCategory,
    BlueprintProduct,
    HydratedBlueprint,
    TextProvider,
} from "../../types/index.js";
import type { StoreContext } from "./product.js";

import { executeWithRetry, logger } from "../../utils/index.js";
import { flattenCategories } from "./category.js";
import {
    normalizePriceRange,
    PACK_CHOICES,
    packagingFromLabel,
    productCategoryName,
    rollPrice,
    stripJsonFence,
} from "./prices.js";

/** Packed products a store should have (the reference price role needs one) */
export const MIN_PACKED_PRODUCTS = 2;

/** Products offered to the AI in the one call */
export const PACKAGING_CANDIDATE_LIMIT = 100;

const PackAnswerSchema = z.object({
    packs: z.array(
        z.object({
            index: z.number().int(),
            pack: z.string(),
            min: z.number(),
            max: z.number(),
        })
    ),
});

type PackAnswer = z.infer<typeof PackAnswerSchema>["packs"][number];

/** Result of a packaging pass */
export interface PackagingHydrationResult {
    products: BlueprintProduct[];
    /** Products that got a pack in this pass */
    packed: number;
    /** Whether the AI was asked (false when the store has enough packed products) */
    asked: boolean;
}

/** Simple products with a pack (variant parents never show the reference price line) */
export function countPackedProducts(products: BlueprintProduct[]): number {
    return products.filter((p) => !p.metadata.isVariant && p.metadata.packaging).length;
}

function packCandidates(products: BlueprintProduct[]): BlueprintProduct[] {
    return products
        .filter((p) => !p.metadata.isVariant && !p.metadata.packaging)
        .slice(0, PACKAGING_CANDIDATE_LIMIT);
}

function buildMessages(
    lines: string[],
    wanted: number,
    store: StoreContext
): Array<{ role: "system" | "user"; content: string }> {
    return [
        {
            role: "system",
            content:
                "You are a retail merchandising expert. You know which products online shops " +
                "sell in packs and what a pack costs.",
        },
        {
            role: "user",
            content: [
                `Store: "${store.name}"`,
                `Description: ${store.description}`,
                "",
                `Pick up to ${wanted} products from the list that shops of this kind usually`,
                "sell in one of these packs:",
                PACK_CHOICES.join(", "),
                "",
                "Rules:",
                "- only products a customer would expect in that pack (no forced matches)",
                "- min and max: typical price range of the whole pack in USD, including tax",
                "- max at most 3 times min",
                "- keep the index of each product",
                "- return an empty list when no product fits",
                "",
                "Products:",
                ...lines,
                "",
                'Return JSON: {"packs":[{"index":3,"pack":"Pair (2 Piece)","min":12,"max":20}]}',
            ].join("\n"),
        },
    ];
}

function describeCandidate(
    product: BlueprintProduct,
    index: number,
    categories: Map<string, BlueprintCategory>
): string {
    const category = productCategoryName(product, categories);
    return category
        ? `${index}. ${product.name} | category: ${category}`
        : `${index}. ${product.name}`;
}

async function fetchPackAnswers(
    textProvider: TextProvider,
    candidates: BlueprintProduct[],
    wanted: number,
    categories: Map<string, BlueprintCategory>,
    store: StoreContext
): Promise<PackAnswer[]> {
    const lines = candidates.map((p, i) => describeCandidate(p, i + 1, categories));
    try {
        const response = await executeWithRetry(() =>
            textProvider.generateCompletion(
                buildMessages(lines, wanted, store),
                PackAnswerSchema,
                "ProductPacks"
            )
        );
        return PackAnswerSchema.parse(JSON.parse(stripJsonFence(response))).packs;
    } catch (error) {
        logger.warn("Packaging request failed, products stay without packs", {
            cli: true,
            data: { error: error instanceof Error ? error.message : String(error) },
        });
        return [];
    }
}

/** Product with the pack and a price for the whole pack; null when the answer is unusable */
export function applyPackAnswer(
    product: BlueprintProduct,
    answer: Pick<PackAnswer, "pack" | "min" | "max">
): BlueprintProduct | null {
    const packaging = packagingFromLabel(answer.pack);
    const range = normalizePriceRange(answer.min, answer.max);
    if (!packaging || !range) return null;
    return {
        ...product,
        price: rollPrice(product.id, range),
        metadata: { ...product.metadata, packaging },
    };
}

/**
 * Give fitting products a pack until the store has MIN_PACKED_PRODUCTS (at most one AI call).
 * Products the AI picks get the pack and a price for the pack; everything else stays.
 */
export async function hydratePackaging(
    textProvider: TextProvider,
    blueprint: Pick<HydratedBlueprint, "categories" | "products">,
    store: StoreContext
): Promise<PackagingHydrationResult> {
    const { products } = blueprint;
    const wanted = MIN_PACKED_PRODUCTS - countPackedProducts(products);
    const candidates = packCandidates(products);
    if (wanted <= 0 || candidates.length === 0) return { products, packed: 0, asked: false };

    logger.info(`  Looking for products sold in packs...`, { cli: true });
    const categories = new Map(flattenCategories(blueprint.categories).map((c) => [c.id, c]));
    const answers = await fetchPackAnswers(textProvider, candidates, wanted, categories, store);

    const packedById = new Map<string, BlueprintProduct>();
    for (const answer of answers) {
        const candidate = candidates[answer.index - 1];
        if (!candidate || packedById.has(candidate.id)) continue;
        const packed = applyPackAnswer(candidate, answer);
        if (packed) packedById.set(candidate.id, packed);
    }
    return {
        products: products.map((p) => packedById.get(p.id) ?? p),
        packed: packedById.size,
        asked: true,
    };
}
