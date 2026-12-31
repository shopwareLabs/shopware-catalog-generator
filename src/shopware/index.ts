/**
 * Shopware module - API client, hydrator, cleanup, and export operations
 */

import type {
    ExportResult,
    ExportValidation,
    ProductInput,
    PropertyGroup,
    SalesChannelFull,
} from "../types/index.js";
import type { ExistingProperty } from "../utils/index.js";
import type { AdminApiClient } from "./admin-client.js";

import { ShopwareCleanup } from "./cleanup.js";
import { ShopwareExporter } from "./export.js";
import { ShopwareHydrator } from "./hydrator.js";

// Re-export types for convenience
export type {
    ExportResult,
    ExportValidation,
    ProductInput,
    PropertyGroup,
    PropertyOption,
    SalesChannel,
} from "../types/index.js";
// Export new official client wrapper and helpers
export {
    type AdminApiClient,
    type AdminClientConfig,
    createShopwareAdminClient,
} from "./admin-client.js";
export {
    createApiHelpers,
    ShopwareApiHelpers,
    type ShopwareFilter,
    type SyncOperation,
    type TokenGetter,
} from "./api-helpers.js";
export { ShopwareCleanup } from "./cleanup.js";
// Export individual classes
export { ShopwareClient } from "./client.js";
export { ShopwareExporter } from "./export.js";
export { ShopwareHydrator } from "./hydrator.js";
// Export language resolution and translation payloads
export {
    getShopLanguages,
    languageOf,
    type LanguageContent,
    type LocaleContent,
    planLanguageContent,
    planReviewLanguages,
    loadAllTranslations,
    resolveLocaleContent,
    SYSTEM_LANGUAGE_ID,
} from "./languages.js";
export { deleteOrders, type OrderDeletionApi, type OrderDeletionResult } from "./order-deletion.js";
export {
    deleteStoreDependents,
    findStoreDependents,
    type StoreCustomer,
    type StoreDependents,
    type StoreDependentsResult,
    type StoreOrder,
} from "./store-dependents.js";
export { deleteStoreLeftovers } from "./store-leftovers.js";
export {
    deleteUnusedMedia,
    findStoreMediaIds,
    type StoreMediaCleanupResult,
    type StoreMediaQuery,
} from "./store-media.js";
export {
    buildTranslationOperations,
    type CmsPageStructure,
    type TranslationPayloadInput,
} from "./translation-payload.js";
// Export storefront domain checks (used by the E2E verifier)
export {
    checkStorefrontUrl,
    collectDomainUrls,
    describeStorefrontFailure,
    getSalesChannelDomainUrls,
    type StorefrontCheckOptions,
    type StorefrontDomainCheck,
    type StorefrontVerification,
    verifyStorefrontDomains,
} from "./storefront-check.js";
// Export sync utilities
export type { PropertyMaps } from "./sync.js";
export {
    compareShopwareVersions,
    detectShopwareCapabilities,
    parseShopwareVersion,
    ShopwareCapabilities,
} from "./version.js";
export {
    buildPropertyMaps,
    syncCategories,
    syncProducts,
    syncPropertyGroups,
    syncPropertyIdsToBlueprint,
} from "./sync.js";

/**
 * Combined DataHydrator class for backwards compatibility
 * Provides hydration, cleanup, and export methods in a single class
 */
export class DataHydrator extends ShopwareHydrator {
    private cleanup: ShopwareCleanup;
    private exporter: ShopwareExporter;

    constructor(client?: AdminApiClient) {
        super(client);
        this.cleanup = new ShopwareCleanup(client);
        this.exporter = new ShopwareExporter(client);
    }

    // Override authentication to also authenticate cleanup and exporter instances
    override async authenticateWithClientCredentials(
        envPath: string,
        clientId: string | undefined,
        clientSecret: string | undefined
    ): Promise<boolean> {
        const result = await super.authenticateWithClientCredentials(
            envPath,
            clientId,
            clientSecret
        );
        await this.cleanup.authenticateWithClientCredentials(envPath, clientId, clientSecret);
        await this.exporter.authenticateWithClientCredentials(envPath, clientId, clientSecret);
        return result;
    }

    override async authenticateWithUserCredentials(
        envPath: string,
        userName: string,
        password: string
    ): Promise<boolean> {
        const result = await super.authenticateWithUserCredentials(envPath, userName, password);
        await this.cleanup.authenticateWithUserCredentials(envPath, userName, password);
        await this.exporter.authenticateWithUserCredentials(envPath, userName, password);
        return result;
    }

    // Delegate export methods
    async exportSalesChannel(salesChannel: SalesChannelFull): Promise<ExportResult> {
        return this.exporter.exportSalesChannel(salesChannel);
    }

    async exportCategories(
        rootCategoryId: string,
        validation: ExportValidation
    ): Promise<import("../types/index.js").CategoryNode[]> {
        return this.exporter.exportCategories(rootCategoryId, validation);
    }

    async exportProductsInCategory(
        categoryId: string,
        categoryName: string,
        validation: ExportValidation
    ): Promise<ProductInput[]> {
        return this.exporter.exportProductsInCategory(categoryId, categoryName, validation);
    }

    async exportPropertyGroups(validation: ExportValidation): Promise<PropertyGroup[]> {
        return this.exporter.exportPropertyGroups(validation);
    }

    async getExistingPropertyGroups(): Promise<ExistingProperty[]> {
        return this.exporter.getExistingPropertyGroups();
    }

    // Delegate cleanup methods
    async deleteProductsByCategory(categoryName: string): Promise<number> {
        return this.cleanup.deleteProductsByCategory(categoryName);
    }

    async deleteCategory(categoryName: string): Promise<boolean> {
        return this.cleanup.deleteCategory(categoryName);
    }

    async deletePropertyGroups(groupNames: string[]): Promise<number> {
        return this.cleanup.deletePropertyGroups(groupNames);
    }

    async findStorePropertyGroupIds(salesChannelName: string): Promise<string[]> {
        return this.cleanup.findStorePropertyGroupIds(salesChannelName);
    }

    /** Root category of the SalesChannel the cleanup finds for this name */
    async findCleanupRootCategoryId(salesChannelName: string): Promise<string | null> {
        const salesChannel = await this.cleanup.getSalesChannelByName(salesChannelName);
        return salesChannel?.navigationCategoryId || null;
    }

    async deleteOrphanedProductMedia(dryRun = false): Promise<number> {
        return this.cleanup.deleteOrphanedProductMedia(dryRun);
    }

    async deleteProductsByIds(productIds: string[]): Promise<number> {
        return this.cleanup.deleteProductsByIds(productIds);
    }

    async deleteUnusedPropertyGroups(dryRun = false): Promise<number> {
        return this.cleanup.deleteUnusedPropertyGroups(dryRun);
    }

    async deleteUnusedPropertyOptions(dryRun = false): Promise<number> {
        return this.cleanup.deleteUnusedPropertyOptions(dryRun);
    }

    async cleanupSalesChannel(
        salesChannelName: string,
        options: {
            propertyGroupIds?: string[];
            deleteManufacturers?: boolean;
            deleteSalesChannel?: boolean;
        } = {}
    ): Promise<{
        products: number;
        categories: number;
        propertyGroups: number;
        manufacturers: number;
        salesChannelDeleted: boolean;
        rootCategoryDeleted: boolean;
        errors: string[];
    }> {
        return this.cleanup.cleanupSalesChannel(salesChannelName, options);
    }

    override async hydrateEnvWithPropertyGroups(
        propertyGroups: PropertyGroup[]
    ): Promise<PropertyGroup[]> {
        return super.hydrateEnvWithPropertyGroups(propertyGroups);
    }

    override async hydrateEnvWithProducts(
        products: ProductInput[],
        category: string,
        salesChannelName: string = "Storefront"
    ): Promise<number | false> {
        return super.hydrateEnvWithProducts(products, category, salesChannelName);
    }
}
