/**
 * Shared product images - links the images of a source product to its copies.
 *
 * `blueprint scale` copies have `metadata.imageSourceId` and no cached images of their own.
 * The image processor uploads the source product's images once; this module then links the
 * same media to every copy in bulk: one paged search for the source galleries, then sync
 * batches of product_media plus cover (and the social sharing image on 6.7.10+).
 *
 * IDs are deterministic, so re-runs upsert the same rows.
 */

import type { BlueprintProduct } from "../types/index.js";
import type { PostProcessorContext } from "./index.js";

import { searchAllByEqualsAny } from "../shopware/api-helpers.js";
import { chunkArray, deterministicUUID, logger } from "../utils/index.js";
import { syncWithRetry } from "./processor-utils.js";

/** Products per sync request */
export const SHARED_IMAGE_BATCH_SIZE = 250;

/** product_media ID of a copy's gallery entry at a position */
export function sharedProductMediaId(productId: string, position: number): string {
    return deterministicUUID(`product-media:${productId}:${position}`);
}

/** Products that share the images of another product */
export function productsWithImageSource(products: BlueprintProduct[]): BlueprintProduct[] {
    return products.filter((p) => p.metadata.imageSourceId);
}

interface SourceMediaRow {
    productId: string;
    mediaId: string;
    position?: number | null;
}

interface CopyGallery {
    productId: string;
    /** Media IDs of the source gallery in position order */
    mediaIds: string[];
}

export interface SharedImageResult {
    linked: number;
    /** Copies whose source product has no images in Shopware */
    skipped: number;
}

/** Link the source galleries to all copies; failed batches are added to `errors` */
export async function linkSharedProductImages(
    context: PostProcessorContext,
    errors: string[]
): Promise<SharedImageResult> {
    const copies = productsWithImageSource(context.blueprint.products);
    if (copies.length === 0) return { linked: 0, skipped: 0 };

    const galleries = await loadSourceGalleries(context, copies);
    const linkable = copies.flatMap((copy): CopyGallery[] => {
        const mediaIds = galleries.get(copy.metadata.imageSourceId ?? "") ?? [];
        return mediaIds.length > 0 ? [{ productId: copy.id, mediaIds }] : [];
    });

    let linked = 0;
    for (const batch of chunkArray(linkable, SHARED_IMAGE_BATCH_SIZE)) {
        linked += await syncSharedBatch(context, batch, errors);
    }
    logger.info(
        `    ✓ Linked shared images to ${linked}/${copies.length} copied products` +
            ` (${copies.length - linkable.length} without source images)`,
        { cli: true }
    );
    return { linked, skipped: copies.length - linked };
}

/** Source product ID → media IDs in gallery order (one paged search) */
async function loadSourceGalleries(
    context: PostProcessorContext,
    copies: BlueprintProduct[]
): Promise<Map<string, string[]>> {
    const sourceIds = [...new Set(copies.flatMap((c) => c.metadata.imageSourceId ?? []))];
    const rows = await searchAllByEqualsAny<SourceMediaRow>(
        context,
        "product-media",
        "productId",
        sourceIds,
        { includes: { product_media: ["productId", "mediaId", "position"] } }
    );
    const sorted = [...rows].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const galleries = new Map<string, string[]>();
    for (const row of sorted) {
        galleries.set(row.productId, [...(galleries.get(row.productId) ?? []), row.mediaId]);
    }
    return galleries;
}

/** Upsert the galleries and covers of one batch; returns the number of linked products */
async function syncSharedBatch(
    context: PostProcessorContext,
    batch: CopyGallery[],
    errors: string[]
): Promise<number> {
    const withOpenGraph = context.shopware.supports("productOpenGraph");
    const response = await syncWithRetry(context, "link shared product images", {
        sharedProductMedia: {
            entity: "product_media",
            action: "upsert",
            payload: batch.flatMap(({ productId, mediaIds }) =>
                mediaIds.map((mediaId, position) => ({
                    id: sharedProductMediaId(productId, position),
                    productId,
                    mediaId,
                    position,
                }))
            ),
        },
        sharedCovers: {
            entity: "product",
            action: "upsert",
            payload: batch.map(({ productId, mediaIds }) => ({
                id: productId,
                coverId: sharedProductMediaId(productId, 0),
                ...(withOpenGraph && { openGraphMediaId: mediaIds[0] }),
            })),
        },
    });
    if (response.ok) return batch.length;

    errors.push(
        `Linking shared images to ${batch.length} products failed: ` +
            (response.errorText ?? `HTTP ${response.status}`)
    );
    return 0;
}
