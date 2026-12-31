/**
 * Generate Service - shared application logic for generate and process commands.
 *
 * Returns string[] (output lines) so both CLI (prints) and MCP (joins) can consume it.
 * Never calls console.log directly.
 */

import type { VariantSettingOverrides } from "../blueprint/index.js";
import type { DataCache } from "../cache.js";
import type {
    CatalogSlices,
    PostProcessorContext,
    PostProcessorResult,
} from "../post-processors/index.js";
import type { DataHydrator, ShopwareCapabilities } from "../shopware/index.js";
import type {
    HydratedBlueprint,
    LanguageSelection,
    ProductSyncResult,
    SalesChannelFull,
    SalesChannelInput,
} from "../types/index.js";
import type { BlueprintValidationResult } from "../utils/index.js";
import type { ShopwareConnection } from "./shopware-context.js";

import {
    applyColorSystem,
    applyAdminDemoData,
    applyPriceDisplay,
    formatAdminDemoData,
    catalogProductCount,
    catalogSlice,
    catalogSliceCount,
    fromSliceError,
    formatPriceDisplay,
    hasVariantOverrides,
    mergeSynonymPropertyGroups,
} from "../blueprint/index.js";
import { createCacheFromEnv } from "../cache.js";
import {
    DEFAULT_PROCESSOR_OPTIONS,
    registry,
    runProcessors,
    finishImport,
    runProcessorsInSlices,
} from "../post-processors/index.js";
import {
    buildPropertyMaps,
    detectShopwareCapabilities,
    getSalesChannelDomainUrls,
    syncCategories,
    syncProducts,
    syncPropertyGroups,
    syncPropertyIdsToBlueprint,
} from "../shopware/index.js";
import { createTemplateFetcherFromEnv } from "../templates/index.js";
import { isIncompleteHydration, logger, validateBlueprint } from "../utils/index.js";
import { createBlueprint, hydrateBlueprint, inspireBlueprint } from "./blueprint-service.js";
import {
    connectShopware,
    createProcessorDepsForConnection,
    shopwareConnectionFromEnv,
} from "./shopware-context.js";
import { summarizeTemplateInfo } from "./template-service.js";
import {
    formatTranslationForecast,
    resolveTargetLocales,
    runTranslation,
} from "./translation-service.js";

export interface GenerateOptions {
    products?: number;
    dryRun?: boolean;
    noTemplate?: boolean;
    /**
     * Languages to translate the catalog into. Undefined keeps English only, but cached
     * translations (e.g. from a template) are still uploaded.
     */
    languages?: LanguageSelection;
    /** Variant settings for a new blueprint (ignored with a warning for an existing one) */
    variants?: VariantSettingOverrides;
    /** Move the cached SalesChannel data to the trash first */
    clearCache?: boolean;
    /** Crawl this store for inspiration before the blueprint is created */
    inspirationUrl?: string;
    /** Upload only, no post-processors */
    skipProcessors?: boolean;
    /** Leave the shop unindexed after the post-processors (index it yourself afterwards) */
    skipReindex?: boolean;
    /**
     * Resume a scaled catalog at this slice (1-based, like the log line "Slice 6/25"). The
     * slices before it are neither uploaded nor processed, and slice 0's store-level
     * processors are skipped (they ran already). Default 1.
     */
    fromSlice?: number;
    /** Demo customers besides the demo logins (default: keep existing, else 50; 0 = none) */
    customers?: number;
    /** Demo orders (default: keep existing, else 300; 0 = none) */
    orders?: number;
    /** Shopware to upload to (default: SW_ENV_URL integration) */
    connection?: ShopwareConnection;
    /** Live progress for callers that report while the run is going (HTTP server) */
    hooks?: GenerateHooks;
}

export interface GenerateHooks {
    /** Every output line, as soon as it is written */
    onLine?: (line: string) => void;
    onProgress?: (phase: GeneratePhase, current: number, total: number) => void;
}

export type GeneratePhase = "blueprint" | "upload" | "processors";

/** What a finished upload produced (absent for errors before the upload and for dry runs) */
export interface GenerateSummary {
    salesChannelId: string;
    salesChannelName: string;
    categories: number;
    products: number;
    failedProducts: number;
    propertyGroups: number;
    processors: { name: string; processed: number; errors: string[] }[];
}

export interface GenerateRun {
    lines: string[];
    summary?: GenerateSummary;
}

/** Output lines of a run, forwarded to the onLine hook as they are written */
class RunOutput {
    readonly lines: string[] = [];

    constructor(private readonly onLine?: (line: string) => void) {}

    push(...lines: string[]): void {
        this.lines.push(...lines);
        for (const line of lines) this.onLine?.(line);
    }

    /** Add the final lines and return the run */
    end(...lines: string[]): GenerateRun {
        this.push(...lines);
        return { lines: this.lines };
    }
}

/**
 * Build an "Error:" line when any post-processor reported errors without throwing,
 * so CLI wrappers exit non-zero instead of recording a false pass.
 * Returns undefined when every processor finished cleanly.
 */
export function formatProcessorErrorLine(results: PostProcessorResult[]): string | undefined {
    const failed = results.filter((r) => r.errors.length > 0);
    if (failed.length === 0) {
        return undefined;
    }
    const totalErrors = failed.reduce((sum, r) => sum + r.errors.length, 0);
    const summary = failed.map((r) => `${r.name} (${r.errors.length})`).join(", ");
    return `Error: ${totalErrors} post-processor error(s): ${summary}`;
}

/**
 * Build the "Error:" line for products Shopware rejected during upload.
 * Returns undefined when every product was accepted.
 */
export function formatProductSyncErrorLine(result: ProductSyncResult): string | undefined {
    if (result.failed === 0) {
        return undefined;
    }
    const total = result.synced + result.failed;
    return `Error: ${result.failed} of ${total} products failed to upload (see log for the Shopware response)`;
}

/**
 * Full pipeline: blueprint, hydration, translation, upload, post-processors.
 * The single implementation behind CLI, MCP and the HTTP server.
 * Without a description, the crawled brand description or "{name} webshop" is used.
 */
export async function runGenerate(
    salesChannelName: string,
    description: string | undefined,
    options: GenerateOptions = {}
): Promise<GenerateRun> {
    const progress = options.hooks?.onProgress ?? (() => {});

    logger.configure({ enabled: true });

    const out = new RunOutput(options.hooks?.onLine);
    const cache = createCacheFromEnv();
    const effectiveDescription = await startRun(salesChannelName, description, options, cache, out);

    const connection = options.connection ?? shopwareConnectionFromEnv();
    if (!connection) {
        return out.end(`Error: SW_ENV_URL environment variable is required`);
    }
    const loginError = await checkShopwareLogin(connection, options);
    if (loginError) return out.end(loginError);

    progress("blueprint", 0, 2);
    const blueprintError = await prepareBlueprints(
        salesChannelName,
        effectiveDescription,
        options,
        connection,
        out
    );
    if (blueprintError) return out.end(blueprintError);
    progress("blueprint", 2, 2);

    const loaded = await loadValidatedBlueprint(salesChannelName, options, connection, out);
    if (typeof loaded === "string") return out.end(loaded);
    const sliceError = fromSliceError(loaded, options.fromSlice);
    if (sliceError) return out.end(sliceError);

    const translation = await runTranslationStep(
        salesChannelName,
        options.languages,
        Boolean(options.dryRun)
    );
    out.push(...translation.lines);
    if (translation.error) return out.end(translation.error);

    out.push(`Step 3: Syncing to Shopware...`);

    if (options.dryRun) {
        return out.end(
            `  [DRY RUN] Would sync to ${connection.url}`,
            ``,
            `=== Dry Run Complete ===`
        );
    }

    return syncToShopware(
        { salesChannelName, blueprint: loaded, cache, connection, locales: translation.locales },
        options,
        out,
        progress
    );
}

/**
 * Check the credentials with one API request before any AI work, so a wrong password fails
 * fast instead of after a paid hydration. The upload connects again later.
 */
async function checkShopwareLogin(
    connection: ShopwareConnection,
    options: GenerateOptions
): Promise<string | null> {
    if (options.dryRun) return null;
    const failed = `Error: Authentication with Shopware failed (${connection.url})`;
    try {
        const dataHydrator = await connectShopware(connection);
        return (await dataHydrator.verifyLogin()) ? null : failed;
    } catch {
        return failed;
    }
}

/**
 * Clear the cache if asked, crawl inspiration and print the run header.
 * Returns the description used for the blueprint.
 */
async function startRun(
    salesChannelName: string,
    description: string | undefined,
    options: GenerateOptions,
    cache: DataCache,
    out: RunOutput
): Promise<string> {
    if (options.clearCache) {
        cache.clearSalesChannel(salesChannelName);
    }
    const inspirationLines = await runInspirationStep(salesChannelName, options.inspirationUrl);
    const effectiveDescription =
        description ||
        cache.loadInspiration(salesChannelName)?.brandDescription ||
        `${salesChannelName} webshop`;

    out.push(
        `=== Shopware Data Generator v2 ===`,
        `Name: ${salesChannelName}`,
        `Description: ${effectiveDescription}`,
        `Log file: ${logger.getLogFile()}`,
        ``
    );
    if (options.clearCache) out.push(`Cleared cached data for "${salesChannelName}"`);
    out.push(...inspirationLines);
    return effectiveDescription;
}

interface SyncInput {
    salesChannelName: string;
    blueprint: HydratedBlueprint;
    cache: DataCache;
    connection: ShopwareConnection;
    /** Locales with a translation, created as SalesChannel domains */
    locales: string[];
}

/** Steps 3 and 4: connect, upload the catalog and run the post-processors */
async function syncToShopware(
    input: SyncInput,
    options: GenerateOptions,
    out: RunOutput,
    progress: ProgressFn
): Promise<GenerateRun> {
    const { salesChannelName, blueprint, cache, connection } = input;

    let dataHydrator: DataHydrator;
    try {
        dataHydrator = await connectShopware(connection);
    } catch (error) {
        return out.end(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }

    const deps = createProcessorDepsForConnection(connection, dataHydrator, {
        skipProviders: options.skipProcessors,
    });
    const shopware = await detectShopwareCapabilities(deps.apiHelpers);
    out.push(`  Shopware: ${shopware.describe()}`);

    const upload = await uploadCatalog(
        {
            salesChannelName,
            blueprint,
            cache,
            dataHydrator,
            shopware,
            locales: input.locales,
            startSlice: (options.fromSlice ?? 1) - 1,
        },
        out,
        progress
    );
    out.push(``, `=== Sync Complete ===`, ``);

    const processorResults = await runAllProcessors(
        {
            salesChannelId: upload.salesChannel.id,
            salesChannelName,
            blueprint,
            cache,
            textProvider: deps.textProvider,
            imageProvider: deps.imageProvider,
            api: deps.apiHelpers,
            shopware,
            options: {
                ...DEFAULT_PROCESSOR_OPTIONS,
                dryRun: false,
                skipReindex: Boolean(options.skipReindex),
            },
        },
        Boolean(options.skipProcessors),
        out,
        progress,
        upload.slices
    );

    const storefrontUrls = await getSalesChannelDomainUrls(deps.apiHelpers, upload.salesChannel.id);
    out.push(...formatCompletion(salesChannelName, storefrontUrls, upload, processorResults));
    return {
        lines: out.lines,
        summary: buildSummary(salesChannelName, blueprint, upload, processorResults),
    };
}

type ProgressFn = (phase: GeneratePhase, current: number, total: number) => void;

interface UploadInput {
    salesChannelName: string;
    blueprint: HydratedBlueprint;
    cache: DataCache;
    dataHydrator: DataHydrator;
    shopware: ShopwareCapabilities;
    /** Locales with a translation, created as SalesChannel domains */
    locales: string[];
    /** First slice to upload (0-based); a resumed run (`fromSlice`) skips the ones before */
    startSlice: number;
}

interface UploadResult {
    salesChannel: SalesChannelFull;
    categories: number;
    /** Summed over the slices uploaded so far */
    productSync: ProductSyncResult;
    /** Upload slices: the first one is uploaded, `load` uploads the others (scaled catalogs) */
    slices: CatalogSlices;
}

/**
 * Upload slices from `start` on. The first one is uploaded right away (the upload step);
 * `load` returns it and uploads every later slice when the processors reach it. Slices
 * before `start` (a resumed run) are never uploaded.
 */
export async function planSliceUpload(
    count: number,
    start: number,
    uploadSlice: (index: number) => Promise<HydratedBlueprint>
): Promise<CatalogSlices> {
    const first = await uploadSlice(start);
    return {
        count,
        start,
        load: async (index) => (index === start ? first : uploadSlice(index)),
    };
}

/**
 * The SalesChannel to upload to. An existing one gets the payment methods, shipping methods and
 * countries that stores from older generator versions lack.
 */
export async function findOrCreateSalesChannel(
    dataHydrator: Pick<
        DataHydrator,
        "createSalesChannel" | "ensureCheckoutAssignments" | "findSalesChannelByName"
    >,
    input: SalesChannelInput
): Promise<{ salesChannel: SalesChannelFull; isNew: boolean }> {
    const existing = await dataHydrator.findSalesChannelByName(input.name);
    if (existing) {
        await dataHydrator.ensureCheckoutAssignments(existing.id);
        return { salesChannel: existing, isNew: false };
    }
    return { salesChannel: await dataHydrator.createSalesChannel(input), isNew: true };
}

/**
 * Step 3: SalesChannel, categories, property groups and products. A resumed run does the
 * store setup again (idempotent upserts of the seed-sized tree and groups; they also map the
 * blueprint IDs to the Shopware IDs every slice needs), but not the products of earlier slices.
 */
async function uploadCatalog(
    input: UploadInput,
    out: RunOutput,
    progress: ProgressFn
): Promise<UploadResult> {
    const { salesChannelName, blueprint, dataHydrator, shopware } = input;
    progress("upload", 0, 4);

    const { salesChannel, isNew } = await findOrCreateSalesChannel(dataHydrator, {
        name: salesChannelName,
        description: blueprint.salesChannel.description,
        imperialEnglishDomain: shopware.supports("measurementUnits"),
        locales: input.locales,
    });
    const verb = isNew ? "Created" : "Using existing";
    out.push(`  ${verb} SalesChannel: ${salesChannel.name} (${salesChannel.id})`);
    progress("upload", 1, 4);

    const categoryIdMap = await syncCategories(dataHydrator, blueprint, salesChannel, isNew);
    out.push(`  Synced ${categoryIdMap.size} categories`);
    progress("upload", 2, 4);

    for (const merge of mergeSynonymPropertyGroups(blueprint)) {
        out.push(`  Merged property group "${merge.from}" into "${merge.to}"`);
    }
    await syncPropertyGroups(dataHydrator, blueprint);
    out.push(`  Synced ${blueprint.propertyGroups.length} property groups`);
    progress("upload", 3, 4);

    const propertyMaps = buildPropertyMaps(blueprint);
    syncPropertyIdsToBlueprint(blueprint, propertyMaps);
    input.cache.saveHydratedBlueprint(salesChannelName, blueprint);

    // A rejected batch does not stop the run: post-processors still finish the products that
    // were uploaded (the rejected ones are left out of the slice), and the error line at the
    // end makes the CLI exit non-zero.
    const productSync: ProductSyncResult = { synced: 0, failed: 0, rejectedIds: [] };
    const uploadSlice = async (index: number): Promise<HydratedBlueprint> => {
        const slice = catalogSlice(blueprint, index);
        const result = await syncProducts(
            dataHydrator,
            slice,
            salesChannel,
            categoryIdMap,
            propertyMaps.propertyOptionMap,
            shopware
        );
        productSync.synced += result.synced;
        productSync.failed += result.failed;
        productSync.rejectedIds.push(...result.rejectedIds);
        out.push(formatSliceSync(result, slice, blueprint, index));
        return withoutRejectedProducts(slice, result.rejectedIds);
    };
    const slices = await planSliceUpload(
        catalogSliceCount(blueprint),
        input.startSlice,
        uploadSlice
    );
    progress("upload", 4, 4);
    return { salesChannel, categories: categoryIdMap.size, productSync, slices };
}

/**
 * The slice without the products Shopware rejected. Processors would otherwise write their
 * rows for missing products, and Shopware fails the whole chunk (foreign key errors, updates
 * of a missing product treated as inserts).
 */
export function withoutRejectedProducts(
    slice: HydratedBlueprint,
    rejectedIds: string[]
): HydratedBlueprint {
    if (rejectedIds.length === 0) return slice;
    const rejected = new Set(rejectedIds);
    return { ...slice, products: slice.products.filter((p) => !rejected.has(p.id)) };
}

/** "Synced n of m products", with the slice for a scaled catalog */
function formatSliceSync(
    result: ProductSyncResult,
    slice: HydratedBlueprint,
    blueprint: HydratedBlueprint,
    index: number
): string {
    const count = catalogSliceCount(blueprint);
    if (count === 1) return `  Synced ${result.synced} of ${slice.products.length} products`;
    return (
        `  Synced ${result.synced} of ${slice.products.length} products ` +
        `(slice ${index + 1}/${count}, catalog ${catalogProductCount(blueprint)})`
    );
}

/**
 * Step 4: every registered post-processor, unless skipped. A scaled catalog uploads and
 * processes its other slices here, one at a time (also when the processors are skipped).
 */
async function runAllProcessors(
    context: PostProcessorContext,
    skip: boolean,
    out: RunOutput,
    progress: ProgressFn,
    slices: CatalogSlices
): Promise<PostProcessorResult[]> {
    const names = skip ? [] : registry.getNames();
    out.push(skip ? `Skipping post-processors` : `Running post-processors...`);
    progress("processors", 0, names.length);
    const results =
        slices.count > 1
            ? await runProcessorsInSlices(context, names, slices)
            : names.length === 0
              ? []
              : await runProcessors(context, names);
    progress("processors", names.length, names.length);
    // Products are uploaded without indexing, so a run without processors still indexes
    if (skip) results.push(...(await finishImport(context)));
    return results;
}

/** Storefront line of the summary: the SalesChannel's domains as Shopware has them */
export function formatStorefrontLine(urls: string[]): string {
    if (urls.length === 0) {
        return `Storefront: no domains found`;
    }
    return `Storefront: ${urls.join(", ")}`;
}

function formatCompletion(
    salesChannelName: string,
    storefrontUrls: string[],
    upload: UploadResult,
    results: PostProcessorResult[]
): string[] {
    const totalProcessed = results.reduce((sum, r) => sum + r.processed, 0);
    const totalErrors = results.reduce((sum, r) => sum + r.errors.length, 0);
    const errorLines = [
        formatProductSyncErrorLine(upload.productSync),
        formatProcessorErrorLine(results),
    ].filter((line): line is string => line !== undefined);

    return [
        ``,
        `=== Generation Complete ===`,
        `SalesChannel: ${salesChannelName}`,
        formatStorefrontLine(storefrontUrls),
        `Post-processors: ${totalProcessed} processed, ${totalErrors} errors`,
        ...errorLines,
    ];
}

function buildSummary(
    salesChannelName: string,
    blueprint: HydratedBlueprint,
    upload: UploadResult,
    results: PostProcessorResult[]
): GenerateSummary {
    return {
        salesChannelId: upload.salesChannel.id,
        salesChannelName,
        categories: upload.categories,
        products: upload.productSync.synced,
        failedProducts: upload.productSync.failed,
        propertyGroups: blueprint.propertyGroups.length,
        processors: results.map((r) => ({
            name: r.name,
            processed: r.processed,
            errors: r.errors,
        })),
    };
}

/** Signature of runGenerate, injected by CLI, MCP and server so tests can record the call */
export type RunGenerate = typeof runGenerate;

/** Step 0 (optional): crawl a real store. A failed crawl never stops the run. */
async function runInspirationStep(
    salesChannelName: string,
    inspirationUrl: string | undefined
): Promise<string[]> {
    if (!inspirationUrl) return [];
    if (createCacheFromEnv().hasInspiration(salesChannelName)) {
        return [`Step 0: Using cached inspiration`];
    }
    try {
        const lines = await inspireBlueprint(inspirationUrl, salesChannelName);
        const error = lines.find((l) => l.startsWith("Error:"));
        if (error) return [`  ⚠ Inspiration crawl failed: ${error.slice("Error: ".length)}`];
        return [`Step 0: Inspiration saved from ${inspirationUrl}`];
    } catch (error) {
        return [
            `  ⚠ Inspiration crawl failed: ${error instanceof Error ? error.message : String(error)}`,
        ];
    }
}

/** Pre-generated template, only when nothing is hydrated yet. Returns whether it was used. */
async function tryUseTemplate(
    salesChannelName: string,
    options: GenerateOptions,
    cache: DataCache,
    out: RunOutput
): Promise<boolean> {
    if (options.noTemplate || cache.hasHydratedBlueprint(salesChannelName)) return false;

    out.push(`Checking for pre-generated template...`);
    const usedTemplate = await createTemplateFetcherFromEnv().tryUseTemplate(
        salesChannelName,
        cache
    );
    if (!usedTemplate) {
        out.push(`No template found, will generate from scratch`);
        return false;
    }
    out.push(`Using pre-generated template for "${salesChannelName}"`);
    const templateInfo = cache.loadTemplateInfo(salesChannelName);
    if (templateInfo) out.push(`  Template: ${summarizeTemplateInfo(templateInfo)}`);
    return true;
}

/** Step 1: create the blueprint unless a template or an earlier run provides one */
async function ensureBlueprint(
    salesChannelName: string,
    description: string,
    options: GenerateOptions,
    usedTemplate: boolean,
    out: RunOutput
): Promise<string | undefined> {
    if (usedTemplate || createCacheFromEnv().hasBlueprint(salesChannelName)) {
        if (options.variants && hasVariantOverrides(options.variants)) {
            out.push(
                `⚠ Variant settings are ignored for an existing blueprint. ` +
                    `Use: blueprint hydrate --name=${salesChannelName} --only=variants`
            );
        }
        out.push(
            usedTemplate ? `Step 1: Using template blueprint` : `Step 1: Using existing blueprint`
        );
        return undefined;
    }

    out.push(`Step 1: Creating blueprint...`);
    const lines = await createBlueprint(
        salesChannelName,
        description,
        options.products ?? 90,
        options.variants
    );
    const createError = lines.find((l) => l.startsWith("Error:"));
    if (createError) return createError;
    out.push(...lines.filter((l) => !l.startsWith("===")));
    return undefined;
}

/** Steps 1 and 2: template, blueprint and hydration. Returns an "Error:" line on failure. */
async function prepareBlueprints(
    salesChannelName: string,
    description: string,
    options: GenerateOptions,
    connection: ShopwareConnection,
    out: RunOutput
): Promise<string | undefined> {
    const cache = createCacheFromEnv();
    const usedTemplate = await tryUseTemplate(salesChannelName, options, cache, out);

    const blueprintError = await ensureBlueprint(
        salesChannelName,
        description,
        options,
        usedTemplate,
        out
    );
    if (blueprintError) return blueprintError;
    options.hooks?.onProgress?.("blueprint", 1, 2);

    if (!usedTemplate && !cache.hasHydratedBlueprint(salesChannelName)) {
        return runHydration(salesChannelName, connection, out);
    }
    out.push(
        usedTemplate
            ? `Step 2: Using template hydrated blueprint`
            : `Step 2: Using existing hydrated blueprint`
    );
    return undefined;
}

interface ValidatedBlueprint {
    blueprint: HydratedBlueprint;
    validation: BlueprintValidationResult;
}

function validateWithFixes(blueprint: HydratedBlueprint): ValidatedBlueprint {
    return {
        blueprint,
        validation: validateBlueprint(blueprint, { autoFix: true, logFixes: false }),
    };
}

/**
 * Load and validate the hydrated blueprint. A broken one from a failed run (no products or
 * categories) is deleted and hydrated again. Returns an "Error:" line on failure.
 */
async function loadOrRehydrate(
    salesChannelName: string,
    connection: ShopwareConnection,
    out: RunOutput
): Promise<ValidatedBlueprint | string> {
    const cache = createCacheFromEnv();
    const blueprint = cache.loadHydratedBlueprint(salesChannelName);
    if (!blueprint) return `Error: Failed to load hydrated blueprint`;

    const loaded = validateWithFixes(blueprint);
    if (loaded.validation.valid || !isIncompleteHydration(loaded.validation)) return loaded;

    out.push(
        `  Detected incomplete hydrated blueprint (likely from a previous failed attempt). Re-hydrating...`
    );
    cache.deleteHydratedBlueprint(salesChannelName);

    const hydrateError = await runHydration(salesChannelName, connection, out);
    if (hydrateError) return hydrateError;

    const rehydrated = cache.loadHydratedBlueprint(salesChannelName);
    if (!rehydrated) return `Error: Failed to load hydrated blueprint after re-hydration`;
    return validateWithFixes(rehydrated);
}

function formatValidationError(
    salesChannelName: string,
    validation: BlueprintValidationResult
): string {
    const issues = validation.issues.map((i) => `  - ${i.message}`).join("\n");
    return [
        `Error: Blueprint validation failed:`,
        issues,
        ``,
        `This may be caused by an interrupted hydration (e.g., API credits exhausted).`,
        `To retry: bun run blueprint hydrate --name=${salesChannelName} --rehydrate`,
    ].join("\n");
}

/** Warning lines when fewer products were hydrated than the blueprint has */
function partialHydrationWarning(
    salesChannelName: string,
    blueprint: HydratedBlueprint,
    cache: DataCache
): string[] {
    const expectedProducts = cache.loadBlueprint(salesChannelName)?.products.length ?? 0;
    if (blueprint.products.length >= expectedProducts) return [];
    return [
        ``,
        `  ⚠ Partial hydration: ${blueprint.products.length}/${expectedProducts} products were generated.`,
        `  Some branches may have failed (e.g., API rate limit or credits exhausted).`,
        `  To regenerate all products: bun run blueprint hydrate --name=${salesChannelName} --rehydrate`,
        ``,
    ];
}

/**
 * Load the hydrated blueprint, re-hydrate a broken one from a failed run, validate it and
 * apply the colour system, price display roles and demo data. Returns the blueprint or an "Error:" line.
 */
async function loadValidatedBlueprint(
    salesChannelName: string,
    options: GenerateOptions,
    connection: ShopwareConnection,
    out: RunOutput
): Promise<HydratedBlueprint | string> {
    const loaded = await loadOrRehydrate(salesChannelName, connection, out);
    if (typeof loaded === "string") return loaded;

    const { blueprint, validation } = loaded;
    if (!validation.valid) return formatValidationError(salesChannelName, validation);
    if (validation.fixesApplied > 0) {
        out.push(`  Auto-fixed ${validation.fixesApplied} blueprint issue(s)`);
    }

    // Blueprints from older runs and templates get the colour system and the price display
    // roles before translation and upload (no AI: unknown shades are estimated)
    const cache = createCacheFromEnv();
    applyColorSystem(blueprint, cache.loadColorShades(salesChannelName));
    out.push(...formatPriceDisplay(applyPriceDisplay(blueprint)));
    // After the variants are final: demo orders refer to products and variants
    const { customers, orders } = options;
    out.push(...formatAdminDemoData(applyAdminDemoData(blueprint, { customers, orders })));
    cache.saveHydratedBlueprint(salesChannelName, blueprint);

    out.push(...partialHydrationWarning(salesChannelName, blueprint, cache));
    return blueprint;
}

interface TranslationStepResult {
    lines: string[];
    /** Locales with a cached translation (become SalesChannel domains) */
    locales: string[];
    error?: string;
}

/**
 * Step 2b: translate the catalog. Without a selection, cached translations (e.g. from a
 * template) are kept and nothing is sent to the AI.
 */
async function runTranslationStep(
    salesChannelName: string,
    languages: LanguageSelection | undefined,
    dryRun: boolean
): Promise<TranslationStepResult> {
    const cache = createCacheFromEnv();
    const cached = cache.listTranslationLocales(salesChannelName);

    if (!languages || languages.mode === "none") {
        const lines =
            cached.length > 0
                ? [`Step 2b: Using cached translations (${cached.join(", ")})`]
                : [`Step 2b: English only (use --languages=all or --languages=de-DE to translate)`];
        return { lines, locales: cached };
    }

    if (dryRun) {
        const locales = await resolveTargetLocales(languages, salesChannelName);
        return {
            lines: [
                `Step 2b: [DRY RUN] Would translate into ${locales.join(", ") || "nothing"}`,
                ...formatTranslationForecast(cache, salesChannelName, locales),
            ],
            locales: cached,
        };
    }

    const result = await runTranslation(salesChannelName, { languages });
    const error = result.lines.find((l) => l.startsWith("Error:"));
    if (error) return { lines: [`Step 2b: Translating...`], locales: [], error };
    return { lines: [`Step 2b: Translating...`, ...result.lines], locales: result.locales };
}

async function runHydration(
    salesChannelName: string,
    connection: ShopwareConnection,
    out: RunOutput
): Promise<string | undefined> {
    out.push(`Step 2: Hydrating blueprint...`);
    const lines = await hydrateBlueprint(salesChannelName, { connection });
    const errorLine = lines.find((l) => l.startsWith("Error:"));
    if (errorLine) {
        return errorLine;
    }
    out.push(...lines.filter((l) => !l.startsWith("===") && l !== ``));
    return undefined;
}

/** Whether one of the processors runs once per slice of a scaled catalog */
function hasPerProductProcessor(selected: string[]): boolean {
    return selected.some((name) => registry.get(name)?.perProduct === true);
}

/**
 * "Error: ..." line when `process` cannot resume at `fromSlice`: an invalid slice, or no
 * selected processor runs per slice (the store-level ones ran with slice 1)
 */
function processResumeError(
    blueprint: HydratedBlueprint,
    selected: string[],
    fromSlice: number | undefined
): string | undefined {
    const sliceError = fromSliceError(blueprint, fromSlice);
    if (sliceError || fromSlice === undefined || fromSlice === 1) return sliceError;
    if (hasPerProductProcessor(selected)) return undefined;
    return (
        `Error: Cannot resume at slice ${fromSlice}: none of the selected processors runs ` +
        `per slice (only slice 1 runs the others)`
    );
}

/**
 * Run the processors of `process`. A scaled catalog runs its per-product processors on every
 * slice from `start` on (built in memory, nothing is uploaded); other selections need slice 0 only.
 */
async function runSelectedProcessors(
    context: PostProcessorContext,
    selected: string[],
    blueprint: HydratedBlueprint,
    start: number
): Promise<PostProcessorResult[]> {
    const count = catalogSliceCount(blueprint);
    if (count === 1 || !hasPerProductProcessor(selected)) return runProcessors(context, selected);
    return runProcessorsInSlices(context, selected, {
        count,
        start,
        load: async (index) => catalogSlice(blueprint, index),
    });
}

export interface ProcessRunOptions {
    /** No shop reindex at the end (the caller indexes later) */
    skipReindex?: boolean;
    /** Resume a scaled catalog at this slice (1-based); earlier slices are not processed */
    fromSlice?: number;
}

export async function runProcessorsForSalesChannel(
    salesChannelName: string,
    processors: string[],
    dryRun: boolean,
    { skipReindex = false, fromSlice }: ProcessRunOptions = {}
): Promise<string[]> {
    const results: string[] = [`=== Post-Processors ===`, `Name: ${salesChannelName}`, ``];

    const cache = createCacheFromEnv();
    const blueprint = cache.loadHydratedBlueprint(salesChannelName);
    if (!blueprint) {
        return [
            ...results,
            `Error: No hydrated blueprint found for "${salesChannelName}". ` +
                `Run: generate --name=${salesChannelName}`,
        ];
    }
    const selectedProcessors = processors.length > 0 ? processors : registry.getNames();
    const resumeError = processResumeError(blueprint, selectedProcessors, fromSlice);
    if (resumeError) return [...results, resumeError];

    const connection = shopwareConnectionFromEnv();
    if (!connection) {
        return [...results, `Error: SW_ENV_URL environment variable is required`];
    }

    let dataHydrator: DataHydrator;
    try {
        dataHydrator = await connectShopware(connection);
    } catch (error) {
        return [...results, `Error: ${error instanceof Error ? error.message : String(error)}`];
    }

    const salesChannel = await dataHydrator.findSalesChannelByName(salesChannelName);
    if (!salesChannel) {
        return [
            ...results,
            `Error: SalesChannel "${salesChannelName}" not found in Shopware. ` +
                `Run: generate --name=${salesChannelName}`,
        ];
    }

    const deps = createProcessorDepsForConnection(connection, dataHydrator);

    results.push(`Running processors: ${selectedProcessors.join(", ")}`);
    if (dryRun) results.push(`(Dry run mode - no changes will be made)`);
    results.push(``);

    const context: PostProcessorContext = {
        salesChannelId: salesChannel.id,
        salesChannelName,
        blueprint: catalogSlice(blueprint, 0),
        cache,
        textProvider: deps.textProvider,
        imageProvider: deps.imageProvider,
        api: deps.apiHelpers,
        shopware: await detectShopwareCapabilities(deps.apiHelpers),
        options: { ...DEFAULT_PROCESSOR_OPTIONS, dryRun, skipReindex },
    };
    const processorResults = await runSelectedProcessors(
        context,
        selectedProcessors,
        blueprint,
        (fromSlice ?? 1) - 1
    );
    return [...results, ...formatProcessSummary(processorResults)];
}

/** Closing lines of `process`, with an "Error:" line when a processor reported errors */
function formatProcessSummary(processorResults: PostProcessorResult[]): string[] {
    const totalProcessed = processorResults.reduce((sum, r) => sum + r.processed, 0);
    const totalErrors = processorResults.reduce((sum, r) => sum + r.errors.length, 0);
    const errorLine = formatProcessorErrorLine(processorResults);
    return [
        `=== Post-Processing Complete ===`,
        `Processed: ${totalProcessed}`,
        `Errors: ${totalErrors}`,
        ...(errorLine ? [errorLine] : []),
    ];
}
