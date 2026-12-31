/**
 * Cleanup service - delete generated data from Shopware, shared by the cleanup CLI and MCP tools.
 *
 * Every function returns output lines; a line starting with "Error:" marks a failure.
 * Dry run never deletes anything: processor cleanups get dryRun=true and the core cleanup
 * (products, categories, SalesChannel) only lists what it would delete.
 */

import fs from "node:fs";

import type { DataCache } from "../cache.js";
import type { PostProcessorCleanupResult } from "../post-processors/index.js";
import type {
    StoreDependents,
    StoreDependentsResult,
    StoreMediaCleanupResult,
    StoreMediaQuery,
} from "../shopware/index.js";
import type { BlueprintCategory, HydratedBlueprint } from "../types/index.js";

import { buildCmsImageSpecs } from "../blueprint/hydrators/image.js";
import { catalogProductIds } from "../blueprint/scale.js";
import { createCacheFromEnv } from "../cache.js";
import { cachedBannerMediaId } from "../post-processors/category-image-processor.js";
import {
    cleanupProcessors,
    DEFAULT_PROCESSOR_OPTIONS,
    registry,
} from "../post-processors/index.js";
import {
    deleteStoreDependents,
    deleteStoreLeftovers,
    deleteUnusedMedia,
    detectShopwareCapabilities,
    findStoreDependents,
    findStoreMediaIds,
} from "../shopware/index.js";
import {
    connectShopware,
    createProcessorDepsForConnection,
    shopwareConnectionFromEnv,
} from "./shopware-context.js";
import { storeDependentLines } from "./store-dependents-report.js";

type Env = Record<string, string | undefined>;

export interface CoreCleanupOptions {
    /** Property groups of the store, deleted when no product uses them any more */
    propertyGroupIds: string[];
    deleteSalesChannel: boolean;
}

export interface CoreCleanupResult {
    products: number;
    categories: number;
    propertyGroups: number;
    salesChannelDeleted: boolean;
    rootCategoryDeleted: boolean;
    errors: string[];
}

/** The Shopware operations cleanup needs (a fake in tests) */
export interface CleanupShopware {
    readonly url: string;
    findSalesChannelId(name: string): Promise<string | null>;
    cleanupProcessors(
        salesChannelName: string,
        salesChannelId: string,
        processors: string[],
        dryRun: boolean
    ): Promise<PostProcessorCleanupResult[]>;
    cleanupCore(salesChannelName: string, options: CoreCleanupOptions): Promise<CoreCleanupResult>;
    /** Orders, customers, newsletter recipients and reviews that block deleting the SalesChannel */
    findStoreDependents(salesChannelId: string): Promise<StoreDependents>;
    deleteStoreDependents(salesChannelId: string): Promise<StoreDependentsResult>;
    /** Delete these products if they exist, with or without a SalesChannel */
    deleteProductsByIds(productIds: string[]): Promise<number>;
    /** Property groups the store's products use */
    findStorePropertyGroupIds(salesChannelName: string): Promise<string[]>;
    /** Page, banner and theme images of the store, with or without a SalesChannel */
    findStoreMediaIds(
        salesChannelName: string,
        query: Omit<StoreMediaQuery, "rootCategoryId">
    ): Promise<string[]>;
    /** Delete the pages and theme of a store without a SalesChannel, except used ones */
    deleteStoreLeftovers(salesChannelName: string): Promise<number>;
    /** Delete these media, except files something still shows */
    deleteUnusedMedia(mediaIds: string[]): Promise<StoreMediaCleanupResult>;
    deleteUnusedPropertyGroups(dryRun: boolean): Promise<number>;
    deleteUnusedPropertyOptions(dryRun: boolean): Promise<number>;
    deleteOrphanedProductMedia(dryRun: boolean): Promise<number>;
}

export interface CleanupDeps {
    /** Connect to Shopware; throws when the connection is missing or rejected */
    connect: () => Promise<CleanupShopware>;
    cache: DataCache;
}

export interface SalesChannelCleanupOptions {
    salesChannel: string;
    deleteSalesChannel: boolean;
    deleteProps: boolean;
    /** Processor names, or "all" for every processor */
    processors: string[];
    /** All processor cleanups, then the core cleanup */
    full: boolean;
    dryRun: boolean;
}

export type GlobalCleanupTarget = "unused-props" | "unused-options" | "orphaned-media";

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

function emptyBlueprint(salesChannelName: string): HydratedBlueprint {
    const now = new Date().toISOString();
    return {
        version: "1.0",
        salesChannel: { name: salesChannelName, description: "" },
        categories: [],
        products: [],
        propertyGroups: [],
        createdAt: now,
        hydratedAt: now,
    };
}

/** Connect with SW_ENV_URL / SW_CLIENT_ID / SW_CLIENT_SECRET */
async function connectCleanupFromEnv(env: Env, cache: DataCache): Promise<CleanupShopware> {
    const connection = shopwareConnectionFromEnv(env);
    if (!connection) throw new Error("SW_ENV_URL environment variable is required");
    const hydrator = await connectShopware(connection);
    const { apiHelpers } = createProcessorDepsForConnection(connection, hydrator, {
        skipProviders: true,
    });

    return {
        url: connection.url,
        // By name only: getStandardSalesChannel falls back to the Storefront channel,
        // which must never be cleaned up by accident
        findSalesChannelId: async (name) =>
            (await hydrator.findSalesChannelByName(name))?.id ?? null,
        cleanupProcessors: async (salesChannelName, salesChannelId, processors, dryRun) =>
            cleanupProcessors(
                {
                    salesChannelId,
                    salesChannelName,
                    // Processor cleanup works without a blueprint (it searches Shopware)
                    blueprint:
                        cache.loadHydratedBlueprint(salesChannelName) ??
                        emptyBlueprint(salesChannelName),
                    cache,
                    api: apiHelpers,
                    shopware: await detectShopwareCapabilities(apiHelpers),
                    options: { ...DEFAULT_PROCESSOR_OPTIONS, dryRun },
                },
                processors
            ),
        cleanupCore: (salesChannelName, options) =>
            hydrator.cleanupSalesChannel(salesChannelName, {
                ...options,
                // Manufacturers belong to the manufacturers processor
                deleteManufacturers: false,
            }),
        findStoreDependents: (id) => findStoreDependents(apiHelpers, id),
        deleteStoreDependents: (id) => deleteStoreDependents(apiHelpers, id),
        deleteProductsByIds: (productIds) => hydrator.deleteProductsByIds(productIds),
        findStorePropertyGroupIds: (name) => hydrator.findStorePropertyGroupIds(name),
        findStoreMediaIds: async (name, query) =>
            findStoreMediaIds(apiHelpers, {
                ...query,
                rootCategoryId: await hydrator.findCleanupRootCategoryId(name),
            }),
        deleteStoreLeftovers: (name) => deleteStoreLeftovers(apiHelpers, name),
        deleteUnusedMedia: (mediaIds) => deleteUnusedMedia(apiHelpers, mediaIds),
        deleteUnusedPropertyGroups: (dryRun) => hydrator.deleteUnusedPropertyGroups(dryRun),
        deleteUnusedPropertyOptions: (dryRun) => hydrator.deleteUnusedPropertyOptions(dryRun),
        deleteOrphanedProductMedia: (dryRun) => hydrator.deleteOrphanedProductMedia(dryRun),
    };
}

/** Default deps from the environment (CLI and MCP) */
export function cleanupDepsFromEnv(env: Env = process.env): CleanupDeps {
    const cache = createCacheFromEnv(env);
    return { cache, connect: () => connectCleanupFromEnv(env, cache) };
}

async function connectOrError(
    deps: CleanupDeps
): Promise<{ shopware: CleanupShopware } | { error: string }> {
    try {
        return { shopware: await deps.connect() };
    } catch (error) {
        return { error: `Error: ${errorMessage(error)}` };
    }
}

/** Processors to clean up: "all" and full expand to every processor */
export function resolveCleanupProcessors(processors: string[], full: boolean): string[] {
    if (full || processors.includes("all")) return registry.getNames();
    return processors;
}

function cleanableProcessorNames(): string[] {
    return registry
        .getAll()
        .filter((processor) => typeof processor.cleanup === "function")
        .map((processor) => processor.name);
}

/** What the core cleanup deletes besides the SalesChannel, collected before anything is deleted */
interface StoreInventory {
    /** Every product of the catalog, also the slices of a scaled one (built from the recipe) */
    productIds: string[];
    propertyGroupIds: string[];
    /** False when the SalesChannel was already deleted before this cleanup */
    storeExists: boolean;
    mediaIds: string[];
}

/** File names of the store's page images (CMS processors) and theme images (theme processor) */
export function storeImageFileNames(salesChannel: string): string[] {
    return [
        ...buildCmsImageSpecs(salesChannel, "").map((spec) => `cms-${salesChannel}-${spec.key}`),
        ...["logo", "favicon", "share"].map((name) => `${salesChannel}-${name}`),
    ];
}

/** Banner media of the cached categories, so banners of a deleted store are found too */
function cachedBannerMediaIds(
    cache: DataCache,
    salesChannel: string,
    categories: BlueprintCategory[]
): string[] {
    return categories.flatMap((category) => {
        const mediaId = cachedBannerMediaId(cache.images, salesChannel, category.id);
        const children = cachedBannerMediaIds(cache, salesChannel, category.children);
        return mediaId ? [mediaId, ...children] : children;
    });
}

async function collectStoreInventory(
    shopware: CleanupShopware,
    { salesChannel, deleteProps }: SalesChannelCleanupOptions,
    cache: DataCache
): Promise<StoreInventory> {
    const hydrated = cache.loadHydratedBlueprint(salesChannel);
    return {
        productIds: hydrated ? catalogProductIds(hydrated) : [],
        propertyGroupIds: deleteProps ? await shopware.findStorePropertyGroupIds(salesChannel) : [],
        storeExists: (await shopware.findSalesChannelId(salesChannel)) !== null,
        mediaIds: await shopware.findStoreMediaIds(salesChannel, {
            fileNames: storeImageFileNames(salesChannel),
            mediaIds: cachedBannerMediaIds(cache, salesChannel, hydrated?.categories ?? []),
        }),
    };
}

/** What has to go before the SalesChannel, only looked up when the SalesChannel is deleted */
interface DependentsPlan {
    salesChannelId: string;
    /** Collected before the processors run, so it also shows what they delete */
    lines: string[];
}

async function planDependents(
    shopware: CleanupShopware,
    { salesChannel, deleteSalesChannel }: SalesChannelCleanupOptions,
    cache: DataCache
): Promise<DependentsPlan | null> {
    if (!deleteSalesChannel) return null;
    const salesChannelId = await shopware.findSalesChannelId(salesChannel);
    if (!salesChannelId) return null;
    const found = await shopware.findStoreDependents(salesChannelId);
    const lines = storeDependentLines(found, cache.loadHydratedBlueprint(salesChannel));
    return { salesChannelId, lines };
}

/** Delete the data of one SalesChannel (processor entities and/or products and categories) */
export async function cleanupSalesChannelData(
    options: SalesChannelCleanupOptions,
    deps: CleanupDeps = cleanupDepsFromEnv()
): Promise<string[]> {
    const { salesChannel, dryRun } = options;
    const processors = resolveCleanupProcessors(options.processors, options.full);
    const unknown = processors.filter((name) => !registry.has(name));
    if (unknown.length > 0) {
        return [
            `Error: Unknown processor(s): ${unknown.join(", ")}. ` +
                `Available: all, ${registry.getNames().join(", ")}`,
        ];
    }
    const runCore = processors.length === 0 || options.full;

    const connected = await connectOrError(deps);
    if ("error" in connected) return [connected.error];
    const { shopware } = connected;

    const lines = [
        "=== Shopware Cleanup ===",
        `Environment: ${shopware.url}`,
        `SalesChannel: ${salesChannel}`,
        ...(dryRun ? ["[DRY RUN] Preview mode - no changes will be made"] : []),
        "",
    ];

    // First of all: the processor cleanup unlinks banners and deletes products
    let inventory: StoreInventory | null = null;
    let dependents: DependentsPlan | null = null;
    if (runCore) {
        try {
            dependents = await planDependents(shopware, options, deps.cache);
            if (!dryRun) inventory = await collectStoreInventory(shopware, options, deps.cache);
        } catch (error) {
            return [...lines, `Error: Nothing deleted, store check failed: ${errorMessage(error)}`];
        }
    }

    if (processors.length > 0) {
        lines.push(...(await cleanupProcessorEntities(shopware, options, processors)));
    }
    if (!runCore) return lines;

    lines.push(...(await cleanupCoreData(shopware, options, inventory, dependents)));
    if (processors.length === 0) lines.push(...processorHint(salesChannel));
    lines.push(...cacheHint(deps.cache, salesChannel));
    return lines;
}

/** With full, the core cleanup still removes what is left of a deleted store: not an error */
function missingStoreLines(salesChannel: string, full: boolean): string[] {
    const missing = `SalesChannel "${salesChannel}" not found in Shopware.`;
    if (!full) return [`Error: ${missing}`];
    return [`Note: ${missing} Processor cleanups skipped, cleaning up its leftovers.`, ""];
}

async function cleanupProcessorEntities(
    shopware: CleanupShopware,
    { salesChannel, dryRun, full }: SalesChannelCleanupOptions,
    processors: string[]
): Promise<string[]> {
    const salesChannelId = await shopware.findSalesChannelId(salesChannel);
    if (!salesChannelId) return missingStoreLines(salesChannel, full);

    let results: PostProcessorCleanupResult[];
    try {
        results = await shopware.cleanupProcessors(
            salesChannel,
            salesChannelId,
            processors,
            dryRun
        );
    } catch (error) {
        return [`Error: Processor cleanup failed: ${errorMessage(error)}`];
    }

    const errors = results.flatMap((result) => result.errors.map((e) => `${result.name}: ${e}`));
    const deleted = results.reduce((sum, result) => sum + result.deleted, 0);
    return [
        `Processors: ${processors.join(", ")}`,
        ...results.map(
            (r) => `  ${r.name}: ${r.deleted} deleted${r.errors.length ? ", errors" : ""}`
        ),
        `=== Processor Cleanup Complete ===`,
        dryRun ? `Total that would be deleted: ${deleted}` : `Total deleted: ${deleted}`,
        ...(errors.length > 0 ? [`Error: Processor cleanup errors: ${errors.join("; ")}`] : []),
        "",
    ];
}

/** Lines that are only shown when `enabled` */
function when(enabled: boolean, ...lines: string[]): string[] {
    return enabled ? lines : [];
}

const yesNo = (value: boolean): string => (value ? "Yes" : "No");

function coreDryRunLines(options: SalesChannelCleanupOptions): string[] {
    return [
        "[DRY RUN] Would delete:",
        `  - Products in SalesChannel "${options.salesChannel}"`,
        "  - Products of its cached blueprint (also without the SalesChannel)",
        "  - Categories under its root category",
        "  - Its page, banner and theme images that nothing else shows",
        ...when(options.deleteProps, "  - Property groups that only its products use"),
        ...when(
            options.deleteSalesChannel,
            "  - The SalesChannel and its root category",
            "  - All its orders and customers, also the ones added by hand"
        ),
        "",
    ];
}

function coreResultLines(result: CoreCleanupResult, options: SalesChannelCleanupOptions): string[] {
    return [
        "=== Core Cleanup Complete ===",
        `Products deleted: ${result.products}`,
        `Categories deleted: ${result.categories}`,
        ...when(options.deleteProps, `Property groups deleted: ${result.propertyGroups}`),
        ...when(
            options.deleteSalesChannel,
            `SalesChannel deleted: ${yesNo(result.salesChannelDeleted)}`,
            `Root category deleted: ${yesNo(result.rootCategoryDeleted)}`
        ),
        ...when(
            result.errors.length > 0,
            `Error: Core cleanup errors: ${result.errors.join("; ")}`
        ),
        "",
    ];
}

async function cleanupCoreData(
    shopware: CleanupShopware,
    options: SalesChannelCleanupOptions,
    inventory: StoreInventory | null,
    dependents: DependentsPlan | null
): Promise<string[]> {
    const header = [
        "=== Core Cleanup ===",
        `Delete SalesChannel: ${yesNo(options.deleteSalesChannel)}`,
        `Delete property groups: ${yesNo(options.deleteProps)}`,
        ...(dependents?.lines ?? []),
    ];
    if (!inventory) return [...header, ...coreDryRunLines(options)];

    try {
        // First of all: Shopware keeps a SalesChannel that still has orders or customers
        const blocked = await cleanupDependents(shopware, dependents);
        if (blocked.length > 0) return [...header, ...blocked];

        // Before the core cleanup: leftovers can block deleting property groups
        const leftovers = await shopware.deleteProductsByIds(inventory.productIds);
        const result = await shopware.cleanupCore(options.salesChannel, {
            propertyGroupIds: inventory.propertyGroupIds,
            deleteSalesChannel: options.deleteSalesChannel,
        });
        return [
            ...header,
            ...when(leftovers > 0, `Products deleted by blueprint ID: ${leftovers}`),
            ...coreResultLines(result, options),
            ...(await cleanupStoreLeftovers(shopware, options.salesChannel, inventory)),
            ...(await cleanupStoreMedia(shopware, inventory.mediaIds)),
        ];
    } catch (error) {
        return [...header, `Error: Core cleanup failed: ${errorMessage(error)}`];
    }
}

/** Error lines when something stays: then the rest of the store stays too, for the next run */
async function cleanupDependents(
    shopware: CleanupShopware,
    dependents: DependentsPlan | null
): Promise<string[]> {
    if (!dependents) return [];
    const { errors } = await shopware.deleteStoreDependents(dependents.salesChannelId);
    if (errors.length === 0) return [];
    return [
        `Error: Orders and customers not fully deleted: ${errors.join("; ")}`,
        "The core cleanup did not run (products, categories, SalesChannel). Run it again.",
        "",
    ];
}

/** The processor cleanup needs the SalesChannel: without one, delete pages and theme by name */
async function cleanupStoreLeftovers(
    shopware: CleanupShopware,
    salesChannel: string,
    { storeExists }: StoreInventory
): Promise<string[]> {
    if (storeExists) return [];
    const deleted = await shopware.deleteStoreLeftovers(salesChannel);
    return when(deleted > 0, `Leftover pages and themes deleted: ${deleted}`);
}

/** Last step: the images of deleted pages, categories and themes have no usage left */
async function cleanupStoreMedia(shopware: CleanupShopware, mediaIds: string[]): Promise<string[]> {
    if (mediaIds.length === 0) return [];
    try {
        const { deleted, kept } = await shopware.deleteUnusedMedia(mediaIds);
        return [
            `Page, banner and theme images deleted: ${deleted}`,
            ...when(kept > 0, `Images kept, still shown somewhere: ${kept}`),
            "",
        ];
    } catch (error) {
        return [`Error: Image cleanup failed: ${errorMessage(error)}`, ""];
    }
}

function processorHint(salesChannel: string): string[] {
    const cleanable = cleanableProcessorNames();
    if (cleanable.length === 0) return [];
    return [
        "Note: Processor entities (CMS pages, customers, promotions, ...) were not removed.",
        `      Use processors=all or full=true (CLI: --salesChannel="${salesChannel}" --full).`,
        `      Cleanable processors: ${cleanable.join(", ")}`,
        "",
    ];
}

function cacheHint(cache: DataCache, salesChannel: string): string[] {
    if (!fs.existsSync(cache.getSalesChannelDir(salesChannel))) return [];
    return [
        "Note: Local cache preserved. To also clear it: " +
            `cache_clear (CLI: bun run cache:clear -- ${salesChannel})`,
    ];
}

const GLOBAL_CLEANUPS: Record<
    GlobalCleanupTarget,
    { title: string; run: (shopware: CleanupShopware, dryRun: boolean) => Promise<number> }
> = {
    "unused-props": {
        title: "Unused Property Groups",
        run: (shopware, dryRun) => shopware.deleteUnusedPropertyGroups(dryRun),
    },
    "unused-options": {
        title: "Unused Property Options",
        run: (shopware, dryRun) => shopware.deleteUnusedPropertyOptions(dryRun),
    },
    "orphaned-media": {
        title: "Orphaned Product Media",
        run: (shopware, dryRun) => shopware.deleteOrphanedProductMedia(dryRun),
    },
};

/** Shop-wide cleanups that need no SalesChannel (unused properties, orphaned media) */
export async function cleanupGlobal(
    options: { targets: GlobalCleanupTarget[]; dryRun: boolean },
    deps: CleanupDeps = cleanupDepsFromEnv()
): Promise<string[]> {
    const { targets, dryRun } = options;
    if (targets.length === 0) return ["Error: Nothing to clean up"];

    const connected = await connectOrError(deps);
    if ("error" in connected) return [connected.error];
    const { shopware } = connected;

    const lines = [
        "=== Global Cleanup ===",
        `Environment: ${shopware.url}`,
        ...(dryRun ? ["[DRY RUN] Preview mode - no changes will be made"] : []),
        "",
    ];
    let total = 0;
    for (const target of targets) {
        const cleanup = GLOBAL_CLEANUPS[target];
        try {
            const count = await cleanup.run(shopware, dryRun);
            total += count;
            lines.push(`${cleanup.title}: ${count} ${dryRun ? "would be deleted" : "deleted"}`);
        } catch (error) {
            lines.push(`Error: ${cleanup.title} cleanup failed: ${errorMessage(error)}`);
        }
    }
    lines.push(
        "",
        dryRun
            ? `Total entities that would be deleted: ${total}`
            : `Total entities deleted: ${total}`
    );
    return lines;
}
