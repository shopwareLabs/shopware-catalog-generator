import type { Schemas } from "./admin-client.js";
import type { SearchResult } from "./api-types.js";

import { ConcurrencyLimiter, isTransientShopwareSyncError, logger, sleep } from "../utils/index.js";
import { ShopwareClient } from "./client.js";

/** Media file checked by the orphaned product media cleanup */
interface OrphanCandidateMedia {
    id: string;
    fileName: string;
    mediaFolderId: string | null;
}

/** Product with the SalesChannels it is visible in */
interface ProductWithVisibilities {
    id: string;
    visibilities?: Array<{ id: string; salesChannelId: string }>;
}

interface ProductWithPropertiesAndOptions {
    id: string;
    properties?: Array<{ id: string }>;
    options?: Array<{ id: string }>;
}

interface PropertyGroupItem {
    id: string;
    name: string;
    options?: Array<{ id: string; name: string }>;
}

interface PropertyOptionItem {
    id: string;
    name: string;
    group?: { name: string };
}

/** Result of {@link ShopwareCleanup.cleanupSalesChannel} */
export interface SalesChannelCleanupResult {
    products: number;
    categories: number;
    propertyGroups: number;
    manufacturers: number;
    salesChannelDeleted: boolean;
    rootCategoryDeleted: boolean;
    errors: string[];
}

const MEDIA_PREVIEW_LIMIT = 20;
/** Products or categories per delete sync: one sync with 10k products ran into a 2 min timeout */
const DELETE_BATCH_SIZE = 250;
const PROPERTY_GROUP_DELETE_BATCH = 50;
const PROPERTY_OPTION_DELETE_BATCH = 100;
/** Products read at once to find used options before the rest is checked option by option */
const USED_OPTION_SAMPLE_SIZE = 500;
/** Parallel "does any product use this option or group" searches */
const USAGE_CHECK_CONCURRENCY = 4;
/** Product fields that use a property option: property, variant option */
const PROPERTY_OPTION_USAGE_FIELDS = ["properties.id", "options.id"];
/** Product fields that use a property group: property, variant option, variants of a parent */
const PROPERTY_GROUP_USAGE_FIELDS = [
    "properties.groupId",
    "options.groupId",
    "configuratorSettings.option.groupId",
];

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Media in the Product Media folder (when it exists) or media without folder */
function buildMediaFolderFilters(productMediaFolderId: string | null): Record<string, unknown>[] {
    const noFolder = { type: "equals", field: "mediaFolderId", value: null };
    if (!productMediaFolderId) {
        return [noFolder];
    }
    return [{ type: "equals", field: "mediaFolderId", value: productMediaFolderId }, noFolder];
}

function describeMediaFolder(media: OrphanCandidateMedia): string {
    return media.mediaFolderId ? "Product Media" : "no folder";
}

function isMediaInUseError(message: string): boolean {
    return message.includes("409") || message.includes("in use");
}

function logOrphanedMediaPreview(orphanedMedia: OrphanCandidateMedia[]): void {
    logger.info(`[DRY RUN] Would delete ${orphanedMedia.length} orphaned media files:`);
    for (const media of orphanedMedia.slice(0, MEDIA_PREVIEW_LIMIT)) {
        logger.info(`  - ${media.fileName} (${describeMediaFolder(media)})`);
    }
    if (orphanedMedia.length > MEDIA_PREVIEW_LIMIT) {
        logger.info(`  ... and ${orphanedMedia.length - MEDIA_PREVIEW_LIMIT} more`);
    }
}

/** A group is unused when none of its options is used by a product (or it has no options) */
function isUnusedPropertyGroup(group: PropertyGroupItem, usedOptionIds: Set<string>): boolean {
    return !(group.options ?? []).some((opt) => usedOptionIds.has(opt.id));
}

function logUnusedPropertyGroups(groups: PropertyGroupItem[]): void {
    for (const group of groups) {
        logger.info(`  - ${group.name} (${group.options?.length ?? 0} options)`);
    }
}

function logUnusedOptionsByGroup(options: PropertyOptionItem[]): void {
    const countByGroup = new Map<string, number>();
    for (const opt of options) {
        const groupName = opt.group?.name ?? "Unknown";
        countByGroup.set(groupName, (countByGroup.get(groupName) ?? 0) + 1);
    }
    for (const [groupName, count] of countByGroup) {
        logger.info(`  - ${groupName}: ${count} unused options`);
    }
}

/**
 * Shopware cleanup operations - delete products, categories, property groups, and media.
 * Uses the official @shopware/api-client invoke() for all API calls.
 */
export class ShopwareCleanup extends ShopwareClient {
    /**
     * Delete all products in a specific category
     * @returns Number of deleted products
     */
    async deleteProductsByCategory(categoryName: string): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        // Find the category
        const { data: categoryData } = await this.getClient().invoke(
            "searchCategory post /search/category",
            {
                body: {
                    limit: 1,
                    filter: [
                        {
                            type: "equals",
                            field: "name",
                            value: this.capitalizeString(categoryName),
                        },
                    ],
                },
            }
        );
        const categoryResult = categoryData as SearchResult<Schemas["Category"]>;
        const category = (categoryResult.data ?? [])[0];
        if (!category) {
            logger.info(`Category "${categoryName}" not found.`);
            return 0;
        }

        // Find all products in this category
        const products = await this.fetchAllPages<Schemas["Product"]>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchProduct post /search/product",
                    { body }
                );
                return data as { data?: Schemas["Product"][]; total?: number };
            },
            {
                filter: [{ type: "equals", field: "categories.id", value: category.id }],
                includes: { product: ["id"] },
            }
        );

        if (products.length === 0) {
            logger.info(`No products found in category "${categoryName}".`);
            return 0;
        }

        logger.info(`Deleting ${products.length} products from "${categoryName}"...`);

        await this.deleteInBatches(
            "product",
            products.map((p) => p.id),
            DELETE_BATCH_SIZE
        );

        logger.info(`Deleted ${products.length} products.`);
        return products.length;
    }

    /**
     * Delete a category by name
     * @returns true if deleted, false if not found
     */
    async deleteCategory(categoryName: string): Promise<boolean> {
        if (!this.isAuthenticated()) {
            return false;
        }

        const { data: categoryData } = await this.getClient().invoke(
            "searchCategory post /search/category",
            {
                body: {
                    limit: 1,
                    filter: [
                        {
                            type: "equals",
                            field: "name",
                            value: this.capitalizeString(categoryName),
                        },
                    ],
                },
            }
        );
        const categoryResult = categoryData as SearchResult<Schemas["Category"]>;
        const category = (categoryResult.data ?? [])[0];
        if (!category) {
            logger.info(`Category "${categoryName}" not found.`);
            return false;
        }

        await this.getClient().invoke("deleteCategory delete /category/{id}", {
            pathParams: { id: category.id },
        });
        logger.info(`Deleted category "${categoryName}".`);
        return true;
    }

    /**
     * Delete property groups by name
     * @returns Number of deleted property groups
     */
    async deletePropertyGroups(groupNames: string[]): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        let deletedCount = 0;

        for (const name of groupNames) {
            const { data: groupData } = await this.getClient().invoke(
                "searchPropertyGroup post /search/property-group",
                {
                    body: {
                        limit: 100,
                        filter: [{ type: "equals", field: "name", value: name }],
                    },
                }
            );
            const groupResult = groupData as SearchResult<Schemas["PropertyGroup"]>;
            const groups = groupResult.data ?? [];

            if (groups.length > 0) {
                const deletePayload = groups.map((g) => ({ id: g.id }));
                await this.sync([
                    {
                        entity: "property_group",
                        action: "delete",
                        payload: deletePayload,
                    },
                ]);

                deletedCount += groups.length;
                logger.info(`Deleted ${groups.length} property group(s) named "${name}".`);
            }
        }

        return deletedCount;
    }

    /**
     * Delete orphaned product media - media that is not used by any product
     * @param dryRun - If true, only report what would be deleted without actually deleting
     * @returns Number of deleted (or would-be-deleted) media files
     */
    async deleteOrphanedProductMedia(dryRun = false): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        const orphanedMedia = await this.fetchOrphanedProductMedia();
        logger.info(`${orphanedMedia.length} media files are orphaned (no product link)`);

        if (orphanedMedia.length === 0) {
            logger.info("No orphaned media to delete.");
            return 0;
        }

        if (dryRun) {
            logOrphanedMediaPreview(orphanedMedia);
            return orphanedMedia.length;
        }

        logger.info(`Deleting ${orphanedMedia.length} orphaned media files...`);

        // Delete one by one to handle errors gracefully
        let deleted = 0;
        for (const media of orphanedMedia) {
            if (await this.deleteSingleMedia(media)) deleted++;
        }

        logger.info(`Deleted ${deleted}/${orphanedMedia.length} orphaned media files.`);
        return deleted;
    }

    /**
     * Media in the Product Media folder or without any folder that no product links.
     * Shopware filters, because one file of a scaled catalog has thousands of product links.
     */
    private async fetchOrphanedProductMedia(): Promise<OrphanCandidateMedia[]> {
        const productMediaFolderId = await this.getProductMediaFolderId();

        logger.info("Searching for orphaned product media...");

        return this.fetchAllPages<OrphanCandidateMedia>(
            async (body) => {
                const { data } = await this.getClient().invoke("searchMedia post /search/media", {
                    body,
                });
                return data as { data?: OrphanCandidateMedia[]; total?: number };
            },
            {
                filter: [
                    { type: "or", queries: buildMediaFolderFilters(productMediaFolderId) },
                    { type: "equals", field: "productMedia.id", value: null },
                ],
            }
        );
    }

    /**
     * Delete one media file. Media still in use elsewhere (HTTP 409) is skipped.
     * @returns true when the media was deleted
     */
    private async deleteSingleMedia(media: OrphanCandidateMedia): Promise<boolean> {
        try {
            await this.getClient().invoke("deleteMedia delete /media/{id}", {
                pathParams: { id: media.id },
            });
            logger.info(`  Deleted: ${media.fileName} (${describeMediaFolder(media)})`);
            return true;
        } catch (error) {
            const message = errorMessage(error);
            if (isMediaInUseError(message)) {
                logger.info(`  Skipped (still in use elsewhere): ${media.fileName}`);
                return false;
            }
            logger.info(`  Failed: ${media.fileName} - ${message}`);
            return false;
        }
    }

    // =========================================================================
    // SalesChannel-Centric Cleanup Methods
    // =========================================================================

    /**
     * Normalize a SalesChannel name for lookup
     */
    private normalizeSalesChannelName(name: string): string {
        const normalized = name.replace(/_/g, "-");
        return normalized.charAt(0).toUpperCase() + normalized.slice(1).toLowerCase();
    }

    /**
     * Get a SalesChannel by name
     * Handles common variations: underscores vs hyphens, case differences
     */
    async getSalesChannelByName(
        name: string
    ): Promise<{ id: string; navigationCategoryId: string } | null> {
        if (!this.isAuthenticated()) {
            return null;
        }

        // Try multiple name variations to find the SalesChannel
        const variations = [
            this.normalizeSalesChannelName(name),
            this.capitalizeString(name),
            name,
        ];

        const uniqueVariations = [...new Set(variations)];

        for (const variation of uniqueVariations) {
            const { data: scData } = await this.getClient().invoke(
                "searchSalesChannel post /search/sales-channel",
                {
                    body: {
                        limit: 1,
                        filter: [{ type: "equals", field: "name", value: variation }],
                    },
                }
            );
            const result = scData as SearchResult<Schemas["SalesChannel"]>;
            const salesChannel = (result.data ?? [])[0];
            if (salesChannel) {
                return {
                    id: salesChannel.id,
                    navigationCategoryId: salesChannel.navigationCategoryId ?? "",
                };
            }
        }

        return null;
    }

    /**
     * Delete the products of a SalesChannel. Products that other SalesChannels show too
     * (gift card, media showcase) stay and only lose their visibility here.
     * @param salesChannelId - The SalesChannel ID
     * @returns Number of deleted products
     */
    async deleteProductsInSalesChannel(salesChannelId: string): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        logger.info(`Finding products in SalesChannel...`);
        const products = await this.fetchProductsWithVisibilities(salesChannelId);
        if (products.length === 0) {
            logger.info(`No products found in SalesChannel.`);
            return 0;
        }

        const isShared = (product: ProductWithVisibilities): boolean =>
            (product.visibilities ?? []).some((v) => v.salesChannelId !== salesChannelId);
        const ownProductIds = products.filter((p) => !isShared(p)).map((p) => p.id);
        const sharedVisibilityIds = products
            .filter(isShared)
            .flatMap((p) => p.visibilities ?? [])
            .filter((v) => v.salesChannelId === salesChannelId)
            .map((v) => v.id);

        logger.info(`Deleting ${ownProductIds.length} products from SalesChannel...`);
        await this.deleteInBatches("product", ownProductIds, DELETE_BATCH_SIZE);
        await this.deleteInBatches("product_visibility", sharedVisibilityIds, DELETE_BATCH_SIZE);

        logger.info(
            `Deleted ${ownProductIds.length} products, kept ${sharedVisibilityIds.length} shared with other SalesChannels.`
        );
        return ownProductIds.length;
    }

    /** Products visible in a SalesChannel, with every SalesChannel they are visible in */
    private async fetchProductsWithVisibilities(
        salesChannelId: string
    ): Promise<ProductWithVisibilities[]> {
        return this.fetchAllPages<ProductWithVisibilities>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchProduct post /search/product",
                    { body }
                );
                return data as { data?: ProductWithVisibilities[]; total?: number };
            },
            {
                filter: [
                    {
                        type: "equals",
                        field: "visibilities.salesChannelId",
                        value: salesChannelId,
                    },
                ],
                associations: { visibilities: {} },
                includes: {
                    product: ["id", "visibilities"],
                    product_visibility: ["id", "salesChannelId"],
                },
            }
        );
    }

    /**
     * Delete the given products if they still exist (variant children cascade).
     * Product IDs are deterministic, so products left over from a deleted
     * SalesChannel would otherwise be reused with their old variants.
     * @returns Number of deleted products
     */
    async deleteProductsByIds(productIds: string[]): Promise<number> {
        if (!this.isAuthenticated() || productIds.length === 0) {
            return 0;
        }

        const products = await this.fetchAllPages<Schemas["Product"]>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchProduct post /search/product",
                    { body }
                );
                return data as { data?: Schemas["Product"][]; total?: number };
            },
            { filter: [{ type: "equalsAny", field: "id", value: productIds }] }
        );
        if (products.length === 0) return 0;

        await this.deleteInBatches(
            "product",
            products.map((p) => p.id),
            DELETE_BATCH_SIZE
        );
        logger.info(`Deleted ${products.length} leftover products.`);
        return products.length;
    }

    /**
     * Delete all categories under a root category
     * @param rootCategoryId - The root category ID
     * @returns Number of deleted categories
     */
    async deleteCategoriesUnderRoot(rootCategoryId: string): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        logger.info(`Finding categories under root category...`);
        const categories = await this.fetchAllPages<Schemas["Category"]>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchCategory post /search/category",
                    {
                        body,
                    }
                );
                return data as { data?: Schemas["Category"][]; total?: number };
            },
            {
                filter: [
                    {
                        type: "multi",
                        operator: "or",
                        queries: [
                            {
                                type: "equals",
                                field: "parentId",
                                value: rootCategoryId,
                            },
                            {
                                type: "contains",
                                field: "path",
                                value: rootCategoryId,
                            },
                        ],
                    },
                ],
            }
        );

        if (categories.length === 0) {
            logger.info(`No child categories found.`);
            return 0;
        }

        logger.info(`Deleting ${categories.length} categories...`);

        await this.deleteInBatches(
            "category",
            categories.map((c) => c.id),
            DELETE_BATCH_SIZE
        );

        logger.info(`Deleted ${categories.length} categories.`);
        return categories.length;
    }

    /**
     * Delete a SalesChannel by ID
     */
    async deleteSalesChannel(salesChannelId: string): Promise<boolean> {
        if (!this.isAuthenticated()) {
            return false;
        }

        try {
            await this.getClient().invoke("deleteSalesChannel delete /sales-channel/{id}", {
                pathParams: { id: salesChannelId },
            });
            logger.info(`Deleted SalesChannel.`);
            return true;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(`Failed to delete SalesChannel: ${message}`);
            return false;
        }
    }

    /**
     * Delete the root category of a SalesChannel
     */
    async deleteRootCategory(categoryId: string): Promise<boolean> {
        if (!this.isAuthenticated()) {
            return false;
        }

        try {
            await this.getClient().invoke("deleteCategory delete /category/{id}", {
                pathParams: { id: categoryId },
            });
            logger.info(`Deleted root category.`);
            return true;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(`Failed to delete root category: ${message}`);
            return false;
        }
    }

    // =========================================================================
    // Orphaned Entity Cleanup Methods
    // =========================================================================

    /**
     * Generic paginated search using a callback function. Reads until a page comes back
     * short, without a page cap (a cap of 100 pages stopped at 50,000 rows) and without a
     * total count (expensive on large tables).
     */
    private async fetchAllPages<T>(
        searchFn: (body: Record<string, unknown>) => Promise<{ data?: T[]; total?: number }>,
        options: Record<string, unknown> = {},
        pageSize = 500
    ): Promise<T[]> {
        const allItems: T[] = [];

        for (let page = 1; ; page++) {
            const result = await searchFn({ ...options, limit: pageSize, page });
            const items = result.data ?? [];
            allItems.push(...items);
            logger.info(
                `  [Pagination] Page ${page}: ${items.length} items (${allItems.length} so far)`
            );
            if (items.length < pageSize) break;
        }

        logger.info(`  [Pagination] Complete: ${allItems.length} total items fetched.`);
        return allItems;
    }

    /**
     * Which of these options any product uses, as property or variant option.
     * One page of products settles small shops and the common options. The remaining options
     * are checked one by one, so the time depends on the options and not on the products.
     */
    private async collectUsedPropertyOptionIds(optionIds: string[]): Promise<Set<string>> {
        logger.info("  Collecting used property options from products...");
        const sample = await this.searchProducts<ProductWithPropertiesAndOptions>({
            limit: USED_OPTION_SAMPLE_SIZE,
            associations: { properties: {}, options: {} },
        });
        const usedOptionIds = new Set(
            sample.flatMap((p) => [...(p.properties ?? []), ...(p.options ?? [])]).map((o) => o.id)
        );
        if (sample.length < USED_OPTION_SAMPLE_SIZE) {
            return usedOptionIds;
        }

        const unseen = [...new Set(optionIds)].filter((id) => !usedOptionIds.has(id));
        logger.info(`  Checking ${unseen.length} property options one by one...`);
        const limiter = new ConcurrencyLimiter(USAGE_CHECK_CONCURRENCY);
        const checks = await limiter.all(
            unseen.map((id) => async () => ({
                id,
                used: await this.isUsedByProduct(PROPERTY_OPTION_USAGE_FIELDS, id),
            }))
        );
        for (const { id } of checks.filter((check) => check.used)) {
            usedOptionIds.add(id);
        }
        return usedOptionIds;
    }

    /** Whether a product has the value in one of the fields. One search per field: OR is slow. */
    private async isUsedByProduct(
        fields: string[],
        value: string,
        productFilter: Record<string, unknown>[] = []
    ): Promise<boolean> {
        for (const field of fields) {
            const products = await this.searchProducts<{ id: string }>({
                limit: 1,
                filter: [{ type: "equals", field, value }, ...productFilter],
                includes: { product: ["id"] },
            });
            if (products.length > 0) return true;
        }
        return false;
    }

    /**
     * Property groups the products of a SalesChannel use, as property or for their variants.
     * Call it before the products are deleted. Variant children have no visibility of their own,
     * their options are the configurator settings of the parent.
     */
    async findStorePropertyGroupIds(salesChannelName: string): Promise<string[]> {
        const salesChannel = await this.getSalesChannelByName(salesChannelName);
        if (!salesChannel) return [];

        const groups = await this.fetchAllPropertyGroupsWithOptions();
        return this.filterPropertyGroupsByUsage(
            groups.map((group) => group.id),
            true,
            [{ type: "equals", field: "visibilities.salesChannelId", value: salesChannel.id }]
        );
    }

    /** Delete the given property groups, except those a product still uses */
    async deletePropertyGroupsWithoutProducts(groupIds: string[]): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        const unused = await this.filterPropertyGroupsByUsage(groupIds, false);
        await this.deleteInBatches("property_group", unused, PROPERTY_GROUP_DELETE_BATCH);
        logger.info(
            `Deleted ${unused.length} property groups, kept ${groupIds.length - unused.length} other products use.`
        );
        return unused.length;
    }

    /** The groups that products matching `productFilter` use (`used`) or do not use */
    private async filterPropertyGroupsByUsage(
        groupIds: string[],
        used: boolean,
        productFilter: Record<string, unknown>[] = []
    ): Promise<string[]> {
        const limiter = new ConcurrencyLimiter(USAGE_CHECK_CONCURRENCY);
        const checks = await limiter.all(
            groupIds.map((id) => async () => ({
                id,
                used: await this.isUsedByProduct(PROPERTY_GROUP_USAGE_FIELDS, id, productFilter),
            }))
        );
        return checks.filter((check) => check.used === used).map((check) => check.id);
    }

    /** One product search. Throws without a result list: "no answer" must not read as "unused". */
    private async searchProducts<T>(body: Record<string, unknown>): Promise<T[]> {
        const { data } = await this.getClient().invoke("searchProduct post /search/product", {
            body,
        });
        const products = (data as { data?: T[] } | null)?.data;
        if (!products) {
            throw new Error("Product search returned no result list");
        }
        return products;
    }

    /**
     * Sync that retries deadlocks and lock timeouts (3 attempts, 500 ms doubled). Queue
     * workers still indexing the deleted rows write the same tables.
     */
    private async syncWithDeadlockRetry(ops: Parameters<ShopwareClient["sync"]>[0]): Promise<void> {
        for (let attempt = 1; ; attempt++) {
            try {
                await this.sync(ops);
                return;
            } catch (error) {
                const retry = attempt < 3 && isTransientShopwareSyncError(errorMessage(error));
                if (!retry) throw error;
                logger.warn(`Deadlock on delete, retrying (${attempt}/2)`);
                await sleep(500 * 2 ** (attempt - 1));
            }
        }
    }

    /**
     * Delete entities with sync delete operations in batches
     */
    private async deleteInBatches(entity: string, ids: string[], batchSize: number): Promise<void> {
        for (let i = 0; i < ids.length; i += batchSize) {
            const batch = ids.slice(i, i + batchSize);
            await this.syncWithDeadlockRetry([
                { entity, action: "delete", payload: batch.map((id) => ({ id })) },
            ]);

            if (ids.length > batchSize) {
                logger.info(`  Deleted ${i + batch.length}/${ids.length}...`);
            }
        }
    }

    private async fetchAllPropertyGroupsWithOptions(): Promise<PropertyGroupItem[]> {
        return this.fetchAllPages<PropertyGroupItem>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchPropertyGroup post /search/property-group",
                    { body }
                );
                return data as { data?: PropertyGroupItem[]; total?: number };
            },
            { associations: { options: {} } }
        );
    }

    private async fetchAllPropertyOptionsWithGroup(): Promise<PropertyOptionItem[]> {
        return this.fetchAllPages<PropertyOptionItem>(
            async (body) => {
                const { data } = await this.getClient().invoke(
                    "searchPropertyGroupOption post /search/property-group-option",
                    { body }
                );
                return data as { data?: PropertyOptionItem[]; total?: number };
            },
            { associations: { group: {} } }
        );
    }

    /**
     * Delete unused property groups - groups where none of their options are used by any product
     */
    async deleteUnusedPropertyGroups(dryRun = false): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        logger.info("Searching for unused property groups...");

        const allGroups = await this.fetchAllPropertyGroupsWithOptions();
        logger.info(`Found ${allGroups.length} property groups`);

        if (allGroups.length === 0) {
            logger.info("No property groups found.");
            return 0;
        }

        const usedOptionIds = await this.collectUsedPropertyOptionIds(
            allGroups.flatMap((group) => (group.options ?? []).map((option) => option.id))
        );
        const unusedGroups = allGroups.filter((group) =>
            isUnusedPropertyGroup(group, usedOptionIds)
        );

        logger.info(
            `${unusedGroups.length} property groups are unused (no options linked to products)`
        );

        if (unusedGroups.length === 0) {
            logger.info("No unused property groups to delete.");
            return 0;
        }

        logUnusedPropertyGroups(unusedGroups);

        if (dryRun) {
            logger.info(`[DRY RUN] Would delete ${unusedGroups.length} unused property groups`);
            return unusedGroups.length;
        }

        logger.info(`Deleting ${unusedGroups.length} unused property groups...`);
        await this.deleteInBatches(
            "property_group",
            unusedGroups.map((g) => g.id),
            PROPERTY_GROUP_DELETE_BATCH
        );

        logger.info(`Deleted ${unusedGroups.length} unused property groups.`);
        return unusedGroups.length;
    }

    /**
     * Delete unused property options - options not used by any product
     */
    async deleteUnusedPropertyOptions(dryRun = false): Promise<number> {
        if (!this.isAuthenticated()) {
            return 0;
        }

        logger.info("Searching for unused property options...");

        const allOptions = await this.fetchAllPropertyOptionsWithGroup();
        logger.info(`Found ${allOptions.length} total property options`);

        if (allOptions.length === 0) {
            logger.info("No property options found.");
            return 0;
        }

        const usedOptionIds = await this.collectUsedPropertyOptionIds(
            allOptions.map((option) => option.id)
        );
        const unusedOptions = allOptions.filter((opt) => !usedOptionIds.has(opt.id));

        logger.info(`${unusedOptions.length} property options are unused`);

        if (unusedOptions.length === 0) {
            logger.info("No unused property options to delete.");
            return 0;
        }

        logUnusedOptionsByGroup(unusedOptions);

        if (dryRun) {
            logger.info(`[DRY RUN] Would delete ${unusedOptions.length} unused property options`);
            return unusedOptions.length;
        }

        logger.info(`Deleting ${unusedOptions.length} unused property options...`);
        await this.deleteInBatches(
            "property_group_option",
            unusedOptions.map((o) => o.id),
            PROPERTY_OPTION_DELETE_BATCH
        );

        logger.info(`Deleted ${unusedOptions.length} unused property options.`);
        return unusedOptions.length;
    }

    /**
     * Full SalesChannel cleanup: delete products, categories, and optionally the SalesChannel itself
     */
    async cleanupSalesChannel(
        salesChannelName: string,
        options: {
            /** Groups of the store ({@link findStorePropertyGroupIds}), deleted when now unused */
            propertyGroupIds?: string[];
            deleteManufacturers?: boolean;
            deleteSalesChannel?: boolean;
        } = {}
    ): Promise<SalesChannelCleanupResult> {
        const result: SalesChannelCleanupResult = {
            products: 0,
            categories: 0,
            propertyGroups: 0,
            manufacturers: 0,
            salesChannelDeleted: false,
            rootCategoryDeleted: false,
            errors: [],
        };

        const salesChannel = await this.getSalesChannelByName(salesChannelName);
        if (!salesChannel) {
            logger.info(`SalesChannel "${salesChannelName}" not found.`);
            return result;
        }

        logger.info(`Found SalesChannel "${salesChannelName}" (ID: ${salesChannel.id})`);

        // Order: products -> categories -> SalesChannel -> property groups
        // Property groups must be deleted AFTER products/SalesChannel to avoid FK constraints
        // from product_configurator_setting referencing property_group_option.
        const { id, navigationCategoryId } = salesChannel;

        await runCleanupStep(result.errors, "products", async () => {
            result.products = await this.deleteProductsInSalesChannel(id);
        });

        await runCleanupStep(result.errors, "categories", async () => {
            result.categories = await this.deleteCategoriesUnderRoot(navigationCategoryId);
        });

        if (options.deleteManufacturers) {
            logger.info(
                "Note: Manufacturer cleanup should be done via --processors=manufacturers for proper SalesChannel scoping."
            );
        }

        if (options.deleteSalesChannel) {
            await runCleanupStep(result.errors, "SalesChannel", async () => {
                result.salesChannelDeleted = await this.deleteSalesChannel(id);
                if (!result.salesChannelDeleted) {
                    throw new Error("Shopware refused it, its answer is in the log file");
                }
                result.rootCategoryDeleted = await this.deleteRootCategory(navigationCategoryId);
            });
        }

        const propertyGroupIds = options.propertyGroupIds ?? [];
        if (propertyGroupIds.length > 0) {
            await runCleanupStep(result.errors, "property groups", async () => {
                result.propertyGroups =
                    await this.deletePropertyGroupsWithoutProducts(propertyGroupIds);
            });
        }

        return result;
    }
}

/**
 * Run one cleanup step. A failure is recorded in `errors` so the next steps still run.
 */
async function runCleanupStep(
    errors: string[],
    label: string,
    step: () => Promise<void>
): Promise<void> {
    try {
        await step();
    } catch (error) {
        const message = errorMessage(error);
        errors.push(`Failed to delete ${label}: ${message}`);
        logger.error(`Failed to delete ${label}: ${message}`, { data: error });
    }
}
