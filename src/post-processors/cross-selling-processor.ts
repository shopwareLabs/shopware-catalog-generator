/**
 * Cross-Selling Processor - Creates product cross-selling relationships
 *
 * Uses product streams to show "Similar Products" from the same category.
 * For each leaf category with products, creates a product stream filtered by categoryId,
 * then assigns a cross-selling entry to each product pointing to that stream.
 *
 * The default Shopware product detail CMS layout already includes a cross-selling
 * element -- this processor just provides the data it needs to render.
 */

import type { BlueprintProduct } from "../types/index.js";
import type {
    PostProcessor,
    PostProcessorCleanupResult,
    PostProcessorContext,
    PostProcessorResult,
} from "./index.js";

import {
    getAllSalesChannelProductIds,
    searchAllByEqualsAny,
    searchAllByFilter,
} from "../shopware/api-helpers.js";
import { generateUUID, logger } from "../utils/index.js";
import { errorMessage, syncOwnedRows } from "./processor-utils.js";

const CROSS_SELLING_NAME = "Similar Products";
const STREAM_PREFIX = "cross-sell";
/** `cross-sell-<categoryId>`: only names this processor writes, never a stream someone named alike */
const CATEGORY_STREAM_NAME = /^cross-sell-([0-9a-f]{32})$/;

interface CategoryStream {
    id: string;
    name: string;
}

/** Existing Shopware data the processor reuses */
interface ExistingCrossSelling {
    /** Stream name → stream ID */
    streams: Map<string, string>;
    productsWithCrossSelling: Set<string>;
}

interface CategoryOutcome {
    processed: number;
    skipped: number;
}

/** What one category needs: its stream (new or existing) and the products without cross-selling */
interface CategoryPlan {
    categoryId: string;
    productIds: string[];
    streamId: string;
    /** Set when the stream does not exist yet */
    newStream?: Record<string, unknown>;
    newProductIds: string[];
}

interface CrossSellingEntry {
    id: string;
    productStreamId?: string;
}

/** Product IDs grouped by primary category, in blueprint order */
function groupProductsByCategory(products: BlueprintProduct[]): Map<string, string[]> {
    const productsByCategory = new Map<string, string[]>();
    products.forEach((product) => {
        const productIds = productsByCategory.get(product.primaryCategoryId) ?? [];
        productsByCategory.set(product.primaryCategoryId, [...productIds, product.id]);
    });
    return productsByCategory;
}

/** Product stream that selects every product of a category */
function categoryStreamPayload(
    streamId: string,
    streamName: string,
    categoryId: string
): Record<string, unknown> {
    return {
        id: streamId,
        name: streamName,
        filters: [
            {
                id: generateUUID(),
                type: "equals",
                field: "categoriesRo.id",
                value: categoryId,
                position: 0,
            },
        ],
    };
}

/** "Similar Products" cross-selling entry for a product */
function crossSellingPayload(productId: string, streamId: string): Record<string, unknown> {
    return {
        id: generateUUID(),
        productId,
        name: CROSS_SELLING_NAME,
        type: "productStream",
        productStreamId: streamId,
        position: 1,
        active: true,
        limit: 10,
        sortBy: "name",
        sortDirection: "ASC",
    };
}

/** Unique stream IDs referenced by the cross-selling entries */
function referencedStreamIds(crossSellings: CrossSellingEntry[]): string[] {
    const streamIds = crossSellings.flatMap((cs) =>
        cs.productStreamId ? [cs.productStreamId] : []
    );
    return [...new Set(streamIds)];
}

/** Category ID in a `cross-sell-<categoryId>` stream name, undefined for any other name */
function streamCategoryId(name: string): string | undefined {
    return CATEGORY_STREAM_NAME.exec(name)?.[1];
}

/** Every category stream of this processor, of all stores (all pages) */
async function loadCategoryStreams(context: PostProcessorContext): Promise<CategoryStream[]> {
    return searchAllByFilter<CategoryStream>(
        context,
        "product-stream",
        [{ type: "prefix", field: "name", value: STREAM_PREFIX }],
        { includes: { product_stream: ["id", "name"] } }
    );
}

/**
 * Category streams whose category no longer exists in Shopware. Left behind when a store's
 * products (and with them their cross-selling entries) were deleted before its streams.
 */
async function findOrphanedStreams(
    context: PostProcessorContext,
    streams: CategoryStream[]
): Promise<CategoryStream[]> {
    const withCategory = streams.flatMap((stream) => {
        const categoryId = streamCategoryId(stream.name);
        return categoryId ? [{ stream, categoryId }] : [];
    });
    if (withCategory.length === 0) return [];

    const categoryIds = [...new Set(withCategory.map((s) => s.categoryId))];
    const existing = await searchAllByEqualsAny<{ id: string }>(
        context,
        "category",
        "id",
        categoryIds,
        { includes: { category: ["id"] } }
    );
    const existingIds = new Set(existing.map((category) => category.id));
    return withCategory.filter((s) => !existingIds.has(s.categoryId)).map((s) => s.stream);
}

/** Category streams of this store: its products' primary categories */
function ownCategoryStreams(
    context: PostProcessorContext,
    streams: CategoryStream[]
): CategoryStream[] {
    const ownCategoryIds = new Set(context.blueprint.products.map((p) => p.primaryCategoryId));
    return streams.filter((stream) => {
        const categoryId = streamCategoryId(stream.name);
        return categoryId !== undefined && ownCategoryIds.has(categoryId);
    });
}

/**
 * Stream and cross-selling rows of one category. Categories with fewer than two products
 * get nothing (no similar products to show).
 */
function planCategory(
    categoryId: string,
    productIds: string[],
    existing: ExistingCrossSelling
): CategoryPlan {
    const streamName = `${STREAM_PREFIX}-${categoryId}`;
    const existingId = existing.streams.get(streamName);
    const streamId = existingId ?? generateUUID();
    if (productIds.length < 2) return { categoryId, productIds, streamId, newProductIds: [] };
    const newProductIds = productIds.filter((id) => !existing.productsWithCrossSelling.has(id));
    const needsStream = !existingId && newProductIds.length > 0;
    return {
        categoryId,
        productIds,
        streamId,
        newProductIds,
        ...(needsStream && { newStream: categoryStreamPayload(streamId, streamName, categoryId) }),
    };
}

/**
 * Write the new streams, then the cross-selling entries that point at them, both in chunks.
 * Returns the IDs of categories whose rows failed.
 */
async function writeCategoryPlans(
    context: PostProcessorContext,
    plans: CategoryPlan[],
    errors: string[]
): Promise<Set<string>> {
    const failed = new Set<string>();
    const streams = plans.flatMap((p) =>
        p.newStream ? [{ ownerId: p.categoryId, row: p.newStream }] : []
    );
    await syncOwnedRows(
        context,
        "createStreams",
        "product_stream",
        "upsert",
        streams,
        failed,
        errors
    );
    const crossSellings = plans.flatMap((p) =>
        p.newProductIds.map((id) => ({
            ownerId: p.categoryId,
            row: crossSellingPayload(id, p.streamId),
        }))
    );
    await syncOwnedRows(
        context,
        "createCrossSelling",
        "product_cross_selling",
        "upsert",
        crossSellings,
        failed,
        errors
    );
    return failed;
}

/** Streams written in this run (categories whose rows did not fail) */
function countNewStreams(plans: CategoryPlan[], failed: Set<string>): number {
    return plans.filter((p) => p.newStream && !failed.has(p.categoryId)).length;
}

function categoryOutcome(plan: CategoryPlan, failed: Set<string>): CategoryOutcome {
    if (failed.has(plan.categoryId)) return { processed: 0, skipped: 0 };
    const processed = plan.newProductIds.length;
    return { processed, skipped: plan.productIds.length - processed };
}

class CrossSellingProcessorImpl implements PostProcessor {
    readonly name = "cross-selling";
    readonly description = "Create product cross-selling relationships via category streams";
    readonly dependsOn: string[] = [];
    readonly perProduct = true;

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        const { blueprint, options } = context;
        const productsByCategory = groupProductsByCategory(blueprint.products);

        if (productsByCategory.size === 0) {
            logger.info("    No products found in blueprint", { cli: true });
            return this.processResult(0, 0, []);
        }

        if (options.dryRun) {
            logger.info(
                `    [DRY RUN] Would create ${productsByCategory.size} product streams and cross-selling for ${blueprint.products.length} products`,
                { cli: true }
            );
            return this.processResult(blueprint.products.length, 0, []);
        }

        if (!context.api) {
            return this.processResult(0, 0, ["API helpers not available"]);
        }

        // Check for existing streams and cross-selling entries
        const existing: ExistingCrossSelling = {
            streams: await this.findExistingStreams(context),
            productsWithCrossSelling: await this.findProductsWithCrossSelling(context),
        };

        const plans = [...productsByCategory].map(([categoryId, productIds]) =>
            planCategory(categoryId, productIds, existing)
        );
        const errors: string[] = [];
        const failed = await writeCategoryPlans(context, plans, errors);
        const outcomes = plans.map((plan) => categoryOutcome(plan, failed));
        const processed = outcomes.reduce((sum, o) => sum + o.processed, 0);
        const skipped = outcomes.reduce((sum, o) => sum + o.skipped, 0);

        logger.info(
            `    Created ${countNewStreams(plans, failed)} streams, cross-selling for ${processed} products`,
            { cli: true }
        );

        return this.processResult(processed, skipped, errors);
    }

    private processResult(
        processed: number,
        skipped: number,
        errors: string[]
    ): PostProcessorResult {
        return { name: this.name, processed, skipped, errors, durationMs: 0 };
    }

    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        if (context.options.dryRun) {
            logger.info("    [DRY RUN] Would delete cross-selling entries and product streams", {
                cli: true,
            });
            return this.cleanupResult(0, []);
        }

        if (!context.api) {
            return this.cleanupResult(0, ["API helpers not available - cannot perform cleanup"]);
        }

        // Counted as we go, so a failing stream delete still reports the deleted entries
        const progress = { deleted: 0 };
        try {
            await this.deleteSalesChannelCrossSelling(context, progress);
        } catch (error) {
            return this.cleanupResult(progress.deleted, [
                `Cross-selling cleanup failed: ${errorMessage(error)}`,
            ]);
        }

        return this.cleanupResult(progress.deleted, []);
    }

    private cleanupResult(deleted: number, errors: string[]): PostProcessorCleanupResult {
        return { name: this.name, deleted, errors, durationMs: 0 };
    }

    /**
     * Delete the cross-selling entries of the SalesChannel's products, then their streams, the
     * streams of the store's categories and the streams of categories that no longer exist.
     * The streams go even when the entries are already gone: deleting the products (core
     * cleanup) cascades to their cross-selling entries, so they no longer point at the streams.
     */
    private async deleteSalesChannelCrossSelling(
        context: PostProcessorContext,
        progress: { deleted: number }
    ): Promise<void> {
        const referenced = await this.deleteCrossSellingEntries(context, progress);
        const streams = await loadCategoryStreams(context);
        const orphaned = await findOrphanedStreams(context, streams);
        const streamIds = [
            ...new Set([
                ...referenced,
                ...ownCategoryStreams(context, streams).map((s) => s.id),
                ...orphaned.map((s) => s.id),
            ]),
        ];
        if (streamIds.length === 0) return;

        await context.api.deleteEntities("product_stream", streamIds);
        progress.deleted += streamIds.length;
        logger.info(
            `    Deleted ${streamIds.length} product streams (${orphaned.length} of deleted categories)`,
            { cli: true }
        );
    }

    /** Delete the cross-selling entries of the SalesChannel's products, return their stream IDs */
    private async deleteCrossSellingEntries(
        context: PostProcessorContext,
        progress: { deleted: number }
    ): Promise<string[]> {
        const productIds = await getAllSalesChannelProductIds(context);
        if (productIds.length === 0) {
            logger.info("    No products found in SalesChannel", { cli: true });
            return [];
        }

        const crossSellings = await searchAllByEqualsAny<CrossSellingEntry>(
            context,
            "product-cross-selling",
            "productId",
            productIds,
            { includes: { product_cross_selling: ["id", "productStreamId"] } }
        );
        if (crossSellings.length === 0) {
            logger.info("    No cross-selling entries found", { cli: true });
            return [];
        }

        // Delete cross-selling entries first (they reference streams)
        const crossSellingIds = crossSellings.map((cs) => cs.id);
        await context.api.deleteEntities("product_cross_selling", crossSellingIds);
        progress.deleted += crossSellingIds.length;
        logger.info(`    Deleted ${crossSellingIds.length} cross-selling entries`, { cli: true });
        return referencedStreamIds(crossSellings);
    }

    /**
     * Find existing product streams created by this processor (name -> id). Streams of
     * categories that no longer exist are deleted first: Shopware's ProductStreamUpdater
     * searches every stream for each indexed product batch, so leftovers slow every import.
     */
    private async findExistingStreams(context: PostProcessorContext): Promise<Map<string, string>> {
        let streams: CategoryStream[];
        try {
            // All pages: a large catalog has more category streams than one page holds
            streams = await loadCategoryStreams(context);
        } catch {
            return new Map();
        }
        const deleted = await this.deleteOrphanedStreams(context, streams);
        const kept = streams.filter((s) => !deleted.has(s.id));
        return new Map(kept.map((s) => [s.name, s.id]));
    }

    /** Delete the streams of deleted categories, return their IDs (none when it fails) */
    private async deleteOrphanedStreams(
        context: PostProcessorContext,
        streams: CategoryStream[]
    ): Promise<Set<string>> {
        try {
            const orphanedIds = (await findOrphanedStreams(context, streams)).map((s) => s.id);
            if (orphanedIds.length === 0) return new Set();
            await context.api.deleteEntities("product_stream", orphanedIds);
            logger.info(`    Deleted ${orphanedIds.length} product streams of deleted categories`, {
                cli: true,
            });
            return new Set(orphanedIds);
        } catch (error) {
            logger.warn(`    Could not delete orphaned product streams: ${errorMessage(error)}`, {
                cli: true,
            });
            return new Set();
        }
    }

    /** Find products that already have cross-selling entries */
    private async findProductsWithCrossSelling(
        context: PostProcessorContext
    ): Promise<Set<string>> {
        try {
            const crossSellings = await searchAllByEqualsAny<{ productId: string }>(
                context,
                "product-cross-selling",
                "productId",
                context.blueprint.products.map((p) => p.id),
                { includes: { product_cross_selling: ["id", "productId"] } }
            );

            return new Set(crossSellings.map((cs) => cs.productId));
        } catch {
            return new Set();
        }
    }
}

/** Cross-selling processor singleton */
export const CrossSellingProcessor = new CrossSellingProcessorImpl();
