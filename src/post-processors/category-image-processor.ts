/**
 * Category Image Processor - Helper for category banner image generation and upload
 *
 * Not a post-processor; used by ImageProcessor to handle category banner images.
 */

import type { PostProcessorContext } from "./index.js";

import { searchAllByFilter } from "../shopware/api-helpers.js";
import { apiPost, detectImageFormat, deterministicUUID, logger } from "../utils/index.js";
import { uploadImageWithRetry } from "./image-utils.js";

/**
 * Helper for category banner image upload and cleanup.
 * Not a post-processor; used by ImageProcessor.
 */
export class CategoryImageProcessor {
    private categoryMediaFolderId: string | null = null;
    private categoryMediaIds: Map<string, string> = new Map();

    /**
     * Get Category Media folder ID (cached)
     */
    async getCategoryMediaFolderId(context: PostProcessorContext): Promise<string | null> {
        if (this.categoryMediaFolderId) {
            return this.categoryMediaFolderId;
        }

        try {
            const defaultFolderResponse = await apiPost(context, "search/media-default-folder", {
                limit: 1,
                filter: [{ type: "equals", field: "entity", value: "category" }],
                associations: { folder: {} },
            });

            if (defaultFolderResponse.ok) {
                const data = (await defaultFolderResponse.json()) as {
                    data?: Array<{ folder?: { id: string } }>;
                };
                const folder = data.data?.[0]?.folder;
                if (folder) {
                    this.categoryMediaFolderId = folder.id;
                    return this.categoryMediaFolderId;
                }
            }

            const response = await apiPost(context, "search/media-folder", {
                filter: [{ type: "equals", field: "name", value: "Category Media" }],
                limit: 1,
            });

            if (response.ok) {
                const data = (await response.json()) as { data?: Array<{ id: string }> };
                const firstFolder = data.data?.[0];
                if (firstFolder) {
                    this.categoryMediaFolderId = firstFolder.id;
                    return this.categoryMediaFolderId;
                }
            }
        } catch (error) {
            logger.warn("Could not find Category Media folder", { data: error });
        }

        return null;
    }

    /**
     * Get category media ID (cached)
     */
    async getCategoryMediaId(
        context: PostProcessorContext,
        categoryId: string
    ): Promise<string | null> {
        const cached = this.categoryMediaIds.get(categoryId);
        if (cached) {
            return cached;
        }

        try {
            interface CategoryResponse {
                data?: Array<{ id: string; mediaId?: string | null }>;
            }
            const response = await apiPost(context, "search/category", {
                ids: [categoryId],
                includes: { category: ["id", "mediaId"] },
            });

            if (response.ok) {
                const data = (await response.json()) as CategoryResponse;
                const category = data.data?.[0];
                if (category?.mediaId) {
                    this.categoryMediaIds.set(categoryId, category.mediaId);
                    return category.mediaId;
                }
            }
        } catch {
            // On error, assume no image
        }

        return null;
    }

    /**
     * Upload a category banner, or reuse it when Shopware already has the same image.
     *
     * The media ID comes from the category and a hash of the image, so an unchanged banner
     * is found again (no writes) and a regenerated one (`image fix --type=category`) gets a
     * new media. The replaced media is deleted when no other category uses it.
     * Returns true when the banner was uploaded or relinked, false when it was reused.
     */
    async uploadCategoryImage(
        context: PostProcessorContext,
        categoryId: string,
        categoryName: string,
        base64Data: string
    ): Promise<boolean> {
        const mediaId = bannerMediaIdFromImage(categoryId, base64Data);
        const currentMediaId = await this.getCategoryMediaId(context, categoryId);
        const hasFile = await mediaHasFile(context, mediaId);
        if (currentMediaId === mediaId && hasFile) {
            logger.info(`      ⊘ Reused existing banner for "${categoryName}"`, { cli: true });
            return false;
        }

        if (!hasFile) {
            const fileName = categoryBannerFileName(categoryName, mediaId);
            const banner: BannerSource = { categoryId, categoryName, fileName, base64Data };
            await this.createAndUploadBannerMedia(context, mediaId, banner);
        }
        await assignCategoryMedia(context, categoryId, mediaId);
        this.categoryMediaIds.set(categoryId, mediaId);
        if (currentMediaId && currentMediaId !== mediaId) {
            await deleteReplacedBanner(context, currentMediaId);
        }

        const action = hasFile ? "Relinked" : "Uploaded";
        logger.info(`      ✓ ${action} banner for "${categoryName}"`, { cli: true });
        return true;
    }

    /**
     * Create the media entity of a category banner and upload the image data
     */
    private async createAndUploadBannerMedia(
        context: PostProcessorContext,
        mediaId: string,
        banner: BannerSource
    ): Promise<void> {
        const mediaFolderId = await this.getCategoryMediaFolderId(context);

        const createMediaResponse = await apiPost(context, "_action/sync", {
            createMedia: {
                entity: "media",
                action: "upsert",
                payload: [
                    {
                        id: mediaId,
                        private: false,
                        ...(mediaFolderId && { mediaFolderId }),
                        alt: banner.categoryName,
                        title: banner.categoryName,
                    },
                ],
            },
        });

        if (!createMediaResponse.ok) {
            const errorText = await createMediaResponse.text();
            logger.apiError("_action/sync (create category media)", createMediaResponse.status, {
                categoryId: banner.categoryId,
                error: errorText,
            });
            throw new Error(`Failed to create media entity: ${createMediaResponse.status}`);
        }

        await uploadBannerFile(context, mediaId, banner);
    }

    /**
     * Cleanup category images for SalesChannel categories
     * Clears mediaId from categories under the SalesChannel root
     */
    async cleanupCategoryImages(context: PostProcessorContext): Promise<number> {
        if (!context.api) return 0;

        const salesChannel = await context.api.getSalesChannelByName(context.salesChannelName);
        if (!salesChannel) return 0;

        const categories = await searchAllByFilter<{
            id: string;
            mediaId?: string;
        }>(
            context,
            "category",
            [
                {
                    type: "multi",
                    operator: "or",
                    queries: [
                        {
                            type: "equals",
                            field: "parentId",
                            value: salesChannel.navigationCategoryId,
                        },
                        {
                            type: "contains",
                            field: "path",
                            value: salesChannel.navigationCategoryId,
                        },
                    ],
                },
            ],
            { includes: { category: ["id", "mediaId"] } }
        );

        const categoriesWithMedia = categories.filter((c) => c.mediaId);
        if (categoriesWithMedia.length === 0) return 0;

        const categoryUpdates = categoriesWithMedia.map((c) => ({
            id: c.id,
            mediaId: null,
        }));
        await context.api.syncEntities({
            clearCategoryMedia: {
                entity: "category",
                action: "upsert",
                payload: categoryUpdates,
            },
        });
        logger.info(`    ✓ Cleared media from ${categoriesWithMedia.length} categories`, {
            cli: true,
        });
        return categoriesWithMedia.length;
    }
}

/** Category banner image to upload */
interface BannerSource {
    categoryId: string;
    categoryName: string;
    fileName: string;
    base64Data: string;
}

/**
 * Upload banner image data to an existing media entity.
 * Every failure is an error, a taken file name too: the media would stay without a file.
 */
async function uploadBannerFile(
    context: PostProcessorContext,
    mediaId: string,
    banner: BannerSource
): Promise<void> {
    const imageBuffer = Buffer.from(banner.base64Data, "base64");
    const format = detectImageFormat(imageBuffer);
    const uploadResponse = await uploadImageWithRetry(
        context,
        mediaId,
        banner.fileName,
        imageBuffer,
        format
    );
    if (uploadResponse.ok) return;

    const errorText = await uploadResponse.text();
    logger.apiError("_action/media/upload (category)", uploadResponse.status, {
        categoryId: banner.categoryId,
        error: errorText,
    });
    throw new Error(`Failed to upload category image: ${uploadResponse.status}`);
}

/** Link a media entity to a category as its banner */
async function assignCategoryMedia(
    context: PostProcessorContext,
    categoryId: string,
    mediaId: string
): Promise<void> {
    const updateResponse = await apiPost(context, "_action/sync", {
        updateCategory: {
            entity: "category",
            action: "upsert",
            payload: [{ id: categoryId, mediaId }],
        },
    });
    if (updateResponse.ok) return;

    const errorText = await updateResponse.text();
    logger.apiError("_action/sync (update category mediaId)", updateResponse.status, {
        categoryId,
        error: errorText,
    });
    throw new Error(`Failed to update category with image: ${updateResponse.status}`);
}

function bannerMediaIdFromImage(categoryId: string, base64Data: string): string {
    return categoryBannerMediaId(categoryId, deterministicUUID(base64Data).slice(0, 8));
}

/** Media ID the cached banner of a category has in Shopware, null without a cached banner */
export function cachedBannerMediaId(
    images: PostProcessorContext["cache"]["images"],
    salesChannelName: string,
    categoryId: string
): string | null {
    const image = images.loadImageWithView(
        salesChannelName,
        categoryId,
        "banner",
        "category_media"
    );
    return image ? bannerMediaIdFromImage(categoryId, image) : null;
}

/** Media ID of a category banner: one per category and image content */
export function categoryBannerMediaId(categoryId: string, contentHash: string): string {
    return deterministicUUID(`category-banner:${categoryId}:${contentHash}`);
}

/**
 * File name of a category banner. Shopware file names are unique in the whole shop, so it
 * needs the media ID: two stores can have the same category with the same image.
 */
function categoryBannerFileName(categoryName: string, mediaId: string): string {
    return `${categoryName.replace(/[^a-zA-Z0-9]/g, "-")}-banner-${mediaId.slice(0, 12)}`;
}

/** The media exists and has an uploaded file */
async function mediaHasFile(context: PostProcessorContext, mediaId: string): Promise<boolean> {
    const response = await apiPost(context, "search/media", {
        ids: [mediaId],
        includes: { media: ["id", "fileName"] },
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { data?: Array<{ fileName?: string | null }> };
    return Boolean(data.data?.[0]?.fileName);
}

/**
 * Delete the banner media a category used before, unless another category still shows it
 * (older runs reused banners across categories with the same name). Failures are ignored:
 * the media may be in use elsewhere.
 */
async function deleteReplacedBanner(context: PostProcessorContext, mediaId: string): Promise<void> {
    try {
        const users = await context.api.searchEntities<{ id: string }>(
            "category",
            [{ type: "equals", field: "mediaId", value: mediaId }],
            { includes: { category: ["id"] }, limit: 1 }
        );
        if (users.length > 0) return;
        await context.api.deleteEntity("media", mediaId);
    } catch {
        // Media may still be in use elsewhere
    }
}
