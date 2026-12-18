/**
 * Review Processor - Creates product reviews from cached content (no AI)
 *
 * 1. Reads reviewCount from product metadata
 * 2. Builds the English reviews deterministically (`buildProductReviews`)
 * 3. Spreads them across the SalesChannel languages: review i is written in
 *    language i % n, using the translated title/content when a translation exists
 *
 * `product_review` has one `languageId` and no translations, so every review belongs to
 * exactly one language. Review IDs are derived from (product, index), so re-runs upsert
 * the same rows.
 */

import type { GeneratedReview } from "../fixtures/index.js";
import type { LanguageContent } from "../shopware/index.js";
import type { BlueprintProduct } from "../types/index.js";
import type {
    PostProcessor,
    PostProcessorCleanupResult,
    PostProcessorContext,
    PostProcessorResult,
} from "./index.js";

import { buildProductReviews } from "../fixtures/index.js";
import { getAllSalesChannelProductIds, searchAllByEqualsAny } from "../shopware/api-helpers.js";
import {
    getShopLanguages,
    loadAllTranslations,
    planReviewLanguages,
} from "../shopware/languages.js";
import { deterministicUUID, logger } from "../utils/index.js";
import { errorMessage, productMetadata, syncInChunks } from "./processor-utils.js";

interface ReviewPayload {
    id: string;
    [field: string]: unknown;
}

/** Title and content of review `index` in the given language (English fallback) */
function localizedReview(
    productId: string,
    index: number,
    review: GeneratedReview,
    language: LanguageContent | undefined
): { title: string; content: string } {
    if (!language || language.content.kind === "source") return review;
    const translated = language.content.file.reviews[productId]?.reviews[index];
    return translated ?? review;
}

/** Shopware review rows for one product */
export function buildReviewPayload(
    product: Pick<BlueprintProduct, "id" | "name">,
    reviewCount: number,
    salesChannelId: string,
    languages: LanguageContent[]
): ReviewPayload[] {
    return buildProductReviews(product.id, product.name, reviewCount).map((review, i) => {
        const language = languages[i % Math.max(languages.length, 1)];
        const { title, content } = localizedReview(product.id, i, review, language);
        return {
            id: deterministicUUID(`review:${product.id}:${i}`),
            productId: product.id,
            salesChannelId,
            ...(language && { languageId: language.language.id }),
            title,
            content,
            points: review.rating,
            status: true,
            externalUser: review.user,
            externalEmail: review.email,
        };
    });
}

/**
 * Review languages for this SalesChannel. Empty when they cannot be read, then reviews
 * are written without `languageId` (Shopware uses the context language).
 */
async function resolveReviewLanguages(context: PostProcessorContext): Promise<LanguageContent[]> {
    try {
        const languages = await getShopLanguages(context.api, context.salesChannelId);
        const translations = loadAllTranslations(context.cache, context.salesChannelName);
        return planReviewLanguages(languages, translations);
    } catch (error) {
        logger.warn("Could not read SalesChannel languages for reviews", { data: error });
        return [];
    }
}

/**
 * True when the product has reviews this generator did not create with stable IDs
 * (older runs used random IDs). Those are kept, so the product is skipped.
 * Our own reviews are upserted again, which updates their language and text.
 */
export function hasForeignReviews(existingIds: string[], payload: Array<{ id: string }>): boolean {
    const ours = new Set(payload.map((r) => r.id));
    return existingIds.some((id) => !ours.has(id));
}

/** Review rows of one product */
interface ReviewPlan {
    productId: string;
    payload: ReviewPayload[];
}

/** Result of handling one product */
type ReviewOutcome =
    | { kind: "skipped"; legacy: boolean }
    | { kind: "written"; reviews: number; error?: string }
    | { kind: "failed"; error: string };

interface ReviewTally {
    processed: number;
    skipped: number;
    totalReviews: number;
    legacyProducts: number;
    errors: string[];
}

/** Count one product outcome into the run totals */
export function addReviewOutcome(tally: ReviewTally, outcome: ReviewOutcome): void {
    if (outcome.kind === "failed") {
        tally.errors.push(outcome.error);
        return;
    }
    if (outcome.kind === "skipped") {
        tally.skipped++;
        if (outcome.legacy) tally.legacyProducts++;
        return;
    }
    tally.processed++;
    tally.totalReviews += outcome.reviews;
    if (outcome.error) tally.errors.push(outcome.error);
}

function logReviewLanguages(languages: LanguageContent[]): void {
    if (languages.length <= 1) return;
    const locales = languages.map((l) => l.language.locale).join(", ");
    logger.info(`    Reviews spread across ${locales}`, { cli: true });
}

function logReviewSummary(salesChannelName: string, tally: ReviewTally): void {
    logger.info(`    Wrote ${tally.totalReviews} reviews for ${tally.processed} products`, {
        cli: true,
    });
    if (tally.legacyProducts === 0) return;
    logger.warn(
        `    ⚠ ${tally.legacyProducts} products keep reviews from an older run (English only). ` +
            `Replace them: bun run cleanup -- --salesChannel="${salesChannelName}" --processors=reviews`,
        { cli: true }
    );
}

/**
 * Review Processor implementation
 */
class ReviewProcessorImpl implements PostProcessor {
    readonly name = "reviews";
    readonly description = "Generate product reviews";
    readonly dependsOn: string[] = []; // No dependencies
    readonly perProduct = true;

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        const languages = context.options.dryRun ? [] : await resolveReviewLanguages(context);
        logReviewLanguages(languages);

        const tally: ReviewTally = {
            processed: 0,
            skipped: 0,
            totalReviews: 0,
            legacyProducts: 0,
            errors: [],
        };
        const plans = this.planReviews(context, languages, tally);
        if (!context.options.dryRun) await this.writeReviews(context, plans, tally);

        logReviewSummary(context.salesChannelName, tally);

        return {
            name: this.name,
            processed: tally.processed,
            skipped: tally.skipped,
            errors: tally.errors,
            durationMs: 0,
        };
    }

    /** Review rows per product with reviews; products without reviews count as skipped */
    private planReviews(
        context: PostProcessorContext,
        languages: LanguageContent[],
        tally: ReviewTally
    ): ReviewPlan[] {
        return context.blueprint.products.flatMap((product) => {
            try {
                const reviewCount = productMetadata(context, product).reviewCount || 0;
                if (reviewCount === 0) {
                    addReviewOutcome(tally, { kind: "skipped", legacy: false });
                    return [];
                }
                if (context.options.dryRun) {
                    logger.info(
                        `    [DRY RUN] Would generate ${reviewCount} reviews for ${product.name}`,
                        { cli: true }
                    );
                    addReviewOutcome(tally, { kind: "written", reviews: reviewCount });
                    return [];
                }
                const payload = buildReviewPayload(
                    product,
                    reviewCount,
                    context.salesChannelId,
                    languages
                );
                return [{ productId: product.id, payload }];
            } catch (error) {
                const message = `Failed to process reviews for ${product.name}: ${errorMessage(error)}`;
                addReviewOutcome(tally, { kind: "failed", error: message });
                return [];
            }
        });
    }

    /**
     * One bulk lookup of existing reviews, then chunked upserts. Products that keep reviews
     * from an older run (random IDs) are skipped.
     */
    private async writeReviews(
        context: PostProcessorContext,
        plans: ReviewPlan[],
        tally: ReviewTally
    ): Promise<void> {
        const existing = await this.existingReviewIds(
            context,
            plans.map((plan) => plan.productId)
        );
        const toWrite = plans.filter((plan) => {
            if (!hasForeignReviews(existing.get(plan.productId) ?? [], plan.payload)) return true;
            addReviewOutcome(tally, { kind: "skipped", legacy: true });
            return false;
        });

        const rows = toWrite.flatMap((plan) => plan.payload);
        const result = await syncInChunks(
            context,
            "createReviews",
            "product_review",
            "upsert",
            rows
        );
        tally.processed += toWrite.length;
        tally.totalReviews += result.written;
        tally.errors.push(...result.errors);
    }

    /**
     * Cleanup reviews for products in the SalesChannel
     */
    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        const errors: string[] = [];
        let deleted = 0;

        if (context.options.dryRun) {
            logger.info(`    [DRY RUN] Would delete reviews for products in SalesChannel`, {
                cli: true,
            });
            return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
        }

        if (!context.api) {
            errors.push("API helpers not available - cannot perform cleanup");
            return { name: this.name, deleted: 0, errors, durationMs: 0 };
        }

        try {
            // Step 1: Get all products in this SalesChannel
            const productIds = await getAllSalesChannelProductIds(context);

            if (productIds.length === 0) {
                logger.info(`    No products found in SalesChannel`, { cli: true });
                return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
            }

            logger.info(`    Found ${productIds.length} products in SalesChannel`, { cli: true });

            // Step 2: Find all reviews for these products
            const reviews = await searchAllByEqualsAny<{ id: string }>(
                context,
                "product-review",
                "productId",
                productIds,
                { includes: { product_review: ["id"] } }
            );
            const reviewIds = reviews.map((review) => review.id);

            if (reviewIds.length === 0) {
                logger.info(`    No reviews found for products`, { cli: true });
                return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
            }

            logger.info(`    Found ${reviewIds.length} reviews to delete`, { cli: true });

            // Step 3: Delete reviews
            await context.api.deleteEntities("product_review", reviewIds);

            deleted = reviewIds.length;
        } catch (error) {
            errors.push(`Review cleanup failed: ${errorMessage(error)}`);
        }

        return { name: this.name, deleted, errors, durationMs: 0 };
    }

    /** Existing review IDs per product, in one paged lookup for all products */
    private async existingReviewIds(
        context: PostProcessorContext,
        productIds: string[]
    ): Promise<Map<string, string[]>> {
        const byProduct = new Map<string, string[]>();
        if (productIds.length === 0) return byProduct;
        try {
            const reviews = await searchAllByEqualsAny<{ id: string; productId: string }>(
                context,
                "product-review",
                "productId",
                productIds,
                { includes: { product_review: ["id", "productId"] } }
            );
            for (const review of reviews) {
                byProduct.set(review.productId, [
                    ...(byProduct.get(review.productId) ?? []),
                    review.id,
                ]);
            }
        } catch (error) {
            // Upsert by stable ID cannot duplicate ours; only legacy detection is lost
            logger.warn("Could not read existing reviews", { data: error });
        }
        return byProduct;
    }
}

/** Review processor singleton */
export const ReviewProcessor = new ReviewProcessorImpl();
