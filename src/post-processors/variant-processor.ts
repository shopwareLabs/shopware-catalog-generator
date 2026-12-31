/**
 * Variant Processor - Creates product variants in Shopware
 *
 * Creates child variant products based on property options:
 * - Finds products with isVariant: true in metadata
 * - Converts parent to configurable product
 * - Creates child variants with property options
 * - Applies price modifiers per variant
 */

import type { BlueprintProduct, CachedPropertyGroup, VariantConfig } from "../types/index.js";
import type {
    PostProcessor,
    PostProcessorCleanupResult,
    PostProcessorContext,
    PostProcessorResult,
} from "./index.js";

import { blueprintVariantSettings, capVariantConfigs } from "../blueprint/variant-settings.js";
import { PropertyCache } from "../property-cache.js";
import { searchAllByEqualsAny, searchAllByFilter } from "../shopware/api-helpers.js";
import { netFromGross } from "../shopware/tax.js";
import {
    apiPost,
    cartesianProduct,
    createShortHash,
    generateUUID,
    logger,
    productNumberFor,
    toKebabCase,
    uniqueById,
} from "../utils/index.js";
import {
    errorMessage,
    type OwnedRow,
    productMetadata,
    syncOwnedRows,
    syncWithRetry,
} from "./processor-utils.js";
import { applyVariantListing } from "./variant-listing.js";
import {
    type ExistingVariants,
    isVariantPlanEmpty,
    planVariantReconcile,
    type VariantReconcilePlan,
} from "./variant-reconcile.js";

interface PropertyOption {
    id: string;
    name: string;
}

interface PropertyGroup {
    id: string;
    name: string;
    options: PropertyOption[];
}

/** A variant config matched to a Shopware property group and its options */
interface ResolvedVariantGroup {
    group: PropertyGroup;
    selectedOptions: PropertyOption[];
    priceModifiers: Record<string, number>;
}

/** Resolved groups of a product plus the reasons why configs were dropped or changed */
interface GroupResolution {
    resolved: ResolvedVariantGroup[];
    issues: string[];
}

/** Options picked for one variant config (resolved is null when the config is dropped) */
interface OptionSelection {
    resolved: ResolvedVariantGroup | null;
    issue: string | null;
}

/** What happened to one variant product */
type VariantOutcome = "processed" | "skipped" | "failed";

/** Product data returned by the variant check */
interface ExistingVariantData {
    children?: Array<{ id: string; optionIds?: string[]; options?: Array<{ id: string }> }>;
    configuratorSettings?: Array<{ id: string; optionId: string }>;
}

/** A variant product with its resolved property groups */
interface ResolvedProduct {
    product: BlueprintProduct;
    resolution: GroupResolution;
}

/** A variant product with the changes its variants need */
interface ProductVariantPlan extends ResolvedProduct {
    existing: ExistingVariants;
    plan: VariantReconcilePlan<PropertyOption>;
}

const NO_VARIANTS: ExistingVariants = { children: [], settings: [] };

/**
 * Variant Processor implementation
 */
class VariantProcessorImpl implements PostProcessor {
    readonly name = "variants";
    readonly description = "Create product variants in Shopware";
    readonly dependsOn: string[] = ["manufacturers"]; // Run after manufacturers
    readonly perProduct = true;

    // Cache for property groups from Shopware
    private shopwareGroupCache: Map<string, PropertyGroup> = new Map();
    // Cached currency ID (resolved once per run)
    private resolvedCurrencyId: string | null = null;
    // Track which groups we've ensured exist in Shopware
    private ensuredGroups: Set<string> = new Set();
    // Property cache for group definitions
    private propertyCache: PropertyCache | null = null;

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        const { blueprint } = context;
        const startTime = Date.now();

        // Initialize store-scoped property cache for this sales channel
        const cacheDir = process.env.CACHE_DIR || "./generated";
        this.propertyCache = PropertyCache.forStore(
            cacheDir,
            toKebabCase(context.salesChannelName)
        );

        const variantProducts = blueprint.products.filter((p) => p.metadata.isVariant);
        if (variantProducts.length === 0) {
            return {
                name: this.name,
                processed: 0,
                skipped: blueprint.products.length,
                errors: [],
                durationMs: Date.now() - startTime,
            };
        }

        logger.info(`    Creating variants for ${variantProducts.length} products...`, {
            cli: true,
        });

        // Older blueprints were hydrated without a variant cap
        const { maxVariants } = blueprintVariantSettings(blueprint);
        const counts: Record<VariantOutcome, number> = { processed: 0, skipped: 0, failed: 0 };
        const errors: string[] = [];

        const listed: BlueprintProduct[] = [];
        if (context.options.dryRun) {
            for (const product of variantProducts) {
                const outcome = logDryRun(context, product, maxVariants);
                counts[outcome]++;
                listed.push(product);
            }
        } else {
            const outcomes = await this.createAllVariants(
                context,
                variantProducts,
                maxVariants,
                errors
            );
            for (const [product, outcome] of outcomes) {
                counts[outcome]++;
                if (outcome !== "failed") listed.push(product);
            }
        }

        // After the variants exist: the "Variants from" role points at one of them
        const listingError = await applyVariantListing(context, listed);
        if (listingError) errors.push(listingError);

        return {
            name: this.name,
            processed: counts.processed,
            skipped: counts.skipped,
            errors,
            durationMs: Date.now() - startTime,
        };
    }

    /**
     * Create the variants of all products: resolve the property groups per product, load
     * the existing variants in bulk, then write every change in chunks.
     */
    private async createAllVariants(
        context: PostProcessorContext,
        products: BlueprintProduct[],
        maxVariants: number,
        errors: string[]
    ): Promise<Map<BlueprintProduct, VariantOutcome>> {
        const outcomes = new Map<BlueprintProduct, VariantOutcome>();
        const resolved: ResolvedProduct[] = [];
        for (const product of products) {
            const result = await this.resolveProduct(context, product, maxVariants, errors);
            if (typeof result === "string") outcomes.set(product, result);
            else resolved.push(result);
        }

        const existing = await this.fetchExistingVariants(context, resolved, errors);
        if (!existing) {
            for (const r of resolved) outcomes.set(r.product, "failed");
            return outcomes;
        }
        const plans = resolved.flatMap((r) => {
            const plan = planProduct(r, existing.get(r.product.id) ?? NO_VARIANTS);
            if (!plan) outcomes.set(r.product, "skipped");
            return plan ? [plan] : [];
        });

        const failed = await this.writeVariantPlans(context, plans, errors);
        for (const plan of plans) {
            const isFailed = failed.has(plan.product.id);
            outcomes.set(plan.product, isFailed ? "failed" : "processed");
            if (!isFailed) logCreated(plan);
        }
        if (failed.size > 0) {
            logger.warn(`Failed to create variants for ${failed.size} products`, { cli: true });
        }
        return outcomes;
    }

    /** Variant configs and property groups of one product, or why it is left out */
    private async resolveProduct(
        context: PostProcessorContext,
        product: BlueprintProduct,
        maxVariants: number,
        errors: string[]
    ): Promise<ResolvedProduct | VariantOutcome> {
        const variantConfigs = loadVariantConfigs(context, product, maxVariants);
        if (!variantConfigs) return "skipped";

        try {
            const resolution = await this.resolvePropertyGroups(context, variantConfigs);
            if (resolution.resolved.length > 0) return { product, resolution };
            logger.info(
                `      ⊘ ${product.name}: No suitable property groups found${formatIssues(resolution.issues)}`,
                { cli: true }
            );
            return "skipped";
        } catch (error) {
            const errorMsg = `Failed to create variants for ${product.name}: ${errorMessage(error)}`;
            errors.push(errorMsg);
            logger.warn(errorMsg, { cli: true });
            return "failed";
        }
    }

    /**
     * Find property group directly from the blueprint (already has synced Shopware IDs)
     * This is faster and more reliable than searching Shopware API
     */
    private findPropertyGroupInBlueprint(
        context: PostProcessorContext,
        groupName: string
    ): PropertyGroup | null {
        const normalizedName = groupName.toLowerCase().trim();
        const groups = context.blueprint.propertyGroups;

        const match =
            groups.find((group) => group.name.toLowerCase() === normalizedName) ??
            groups.find((group) => isPartialNameMatch(group.name.toLowerCase(), normalizedName));

        return match ? toPropertyGroup(match) : null;
    }

    /**
     * Get the primary currency ID, caching the result for subsequent calls.
     */
    private async getCurrencyId(context: PostProcessorContext): Promise<string> {
        if (this.resolvedCurrencyId) return this.resolvedCurrencyId;
        this.resolvedCurrencyId = await context.api.getDefaultCurrencyId();
        return this.resolvedCurrencyId;
    }

    /**
     * Ensure a property group exists in Shopware with the cached options (once per
     * group) and the selected options of this variant config.
     *
     * The variant options can differ from the cached plain-property options
     * (e.g. "Small, Medium, Large" vs. "100ml, 200ml"), so both are added.
     */
    private async ensurePropertyGroupInShopware(
        context: PostProcessorContext,
        config: VariantConfig
    ): Promise<PropertyGroup | null> {
        const groupName = config.group;
        const cachedGroup = this.propertyCache?.get(groupName) ?? null;
        const existingGroup = await this.getPropertyGroup(context, groupName);
        if (!cachedGroup && !existingGroup) {
            logger.debug(`No cached property group definition for "${groupName}"`);
            return null;
        }

        const firstEnsure = !this.ensuredGroups.has(groupName);
        this.ensuredGroups.add(groupName);

        // Compare option names, not counts: a shop group can have more options
        // (plain product properties) and still lack the variant options
        const wanted = wantedGroupOptions(config, cachedGroup, firstEnsure);
        const newOptions = missingOptions(wanted, existingGroup);
        if (existingGroup && newOptions.length === 0) {
            return existingGroup;
        }

        const definition = groupDefinition(groupName, cachedGroup);
        return await this.syncPropertyGroup(context, definition, existingGroup, newOptions);
    }

    /**
     * Create or update a property group in Shopware with the cached options,
     * then return the fresh group from Shopware. Throws when the options were not saved.
     */
    private async syncPropertyGroup(
        context: PostProcessorContext,
        cachedGroup: Pick<CachedPropertyGroup, "name" | "displayType">,
        existingGroup: PropertyGroup | null,
        newOptions: PropertyOption[]
    ): Promise<PropertyGroup | null> {
        const groupName = cachedGroup.name;
        logger.info(
            `      Adding ${newOptions.length} option(s) to variant property group "${groupName}"...`,
            { cli: true }
        );

        const allOptions = [...(existingGroup?.options || []), ...newOptions];
        const response = await syncWithRetry(context, "property group sync", {
            createPropertyGroup: {
                entity: "property_group",
                action: "upsert",
                payload: [
                    {
                        id: existingGroup?.id || generateUUID(),
                        name: cachedGroup.name,
                        sortingType: "alphanumeric",
                        displayType: cachedGroup.displayType,
                        options: allOptions.map((o) => ({ id: o.id, name: o.name })),
                    },
                ],
            },
        });

        // Clear Shopware cache so we get fresh data
        this.shopwareGroupCache.delete(groupName);
        const group = await this.getPropertyGroup(context, groupName);
        if (response.ok) return group;

        logger.apiError("_action/sync (property group)", response.status, {
            groupName,
            error: response.errorText ?? "Unknown error",
        });
        // Shopware 6.5 and 6.6 can answer 500 after the write: clearing the cache of every
        // product with a changed option exceeds the memory limit of large shops
        const savedIds = new Set(group?.options.map((o) => o.id) ?? []);
        if (!newOptions.every((o) => savedIds.has(o.id))) {
            throw new Error(
                `property group "${groupName}" could not be saved (status ${response.status})`
            );
        }
        logger.warn(`      Shopware reported an error, but saved property group "${groupName}"`, {
            cli: true,
        });
        return group;
    }

    /**
     * Get property group by name with options from Shopware (exact match, then contains)
     */
    private async getPropertyGroup(
        context: PostProcessorContext,
        groupName: string
    ): Promise<PropertyGroup | null> {
        const cached = this.shopwareGroupCache.get(groupName);
        if (cached) {
            return cached;
        }

        try {
            const group =
                (await searchPropertyGroup(context, "equals", groupName)) ??
                (await searchPropertyGroup(context, "contains", groupName));
            if (group) {
                this.shopwareGroupCache.set(groupName, group);
            }
            return group;
        } catch (error) {
            logger.warn(`Failed to get property group "${groupName}"`, { data: error });
            return null;
        }
    }

    /**
     * Load the child variants (with their options) and configurator settings of all
     * products in one bulk search. Null when the search fails: creating variants without
     * knowing the existing ones would add a second set to every parent.
     */
    private async fetchExistingVariants(
        context: PostProcessorContext,
        resolved: ResolvedProduct[],
        errors: string[]
    ): Promise<Map<string, ExistingVariants> | null> {
        if (resolved.length === 0) return new Map();
        try {
            const rows = await this.searchExistingVariants(
                context,
                resolved.map((r) => r.product.id)
            );
            return new Map(rows.map((row) => [row.id, toExistingVariants(row)]));
        } catch (error) {
            const message = `Variant check failed for ${resolved.length} products: ${errorMessage(error)}`;
            errors.push(message);
            logger.warn(message, { cli: true });
            return null;
        }
    }

    private async searchExistingVariants(
        context: PostProcessorContext,
        productIds: string[]
    ): Promise<Array<ExistingVariantData & { id: string }>> {
        return searchAllByEqualsAny<ExistingVariantData & { id: string }>(
            context,
            "product",
            "id",
            productIds,
            {
                associations: {
                    children: { associations: { options: {} } },
                    configuratorSettings: {},
                },
                includes: {
                    product: ["id", "children", "options", "configuratorSettings"],
                    property_group_option: ["id"],
                    product_configurator_setting: ["id", "optionId"],
                },
            }
        );
    }

    /**
     * Find the property group of a variant config: blueprint first, then the
     * PropertyCache (creating the group in Shopware if needed), then a Shopware search.
     *
     * The blueprint group only collects the options that products use as plain
     * properties (e.g. "Size: Medium"), so it is skipped when it lacks the selected
     * variant options. The blueprint group is still the last resort.
     */
    private async findPropertyGroup(
        context: PostProcessorContext,
        config: VariantConfig
    ): Promise<PropertyGroup | null> {
        const blueprintGroup = this.findPropertyGroupInBlueprint(context, config.group);
        if (blueprintGroup && hasSelectedOptions(blueprintGroup, config)) {
            return blueprintGroup;
        }
        return (
            (await this.ensurePropertyGroupInShopware(context, config)) ??
            (await this.getPropertyGroup(context, config.group)) ??
            blueprintGroup
        );
    }

    /**
     * Resolve variant configs to actual Shopware property groups
     * Uses PropertyCache for group definitions and creates groups in Shopware if needed
     */
    private async resolvePropertyGroups(
        context: PostProcessorContext,
        configs: VariantConfig[]
    ): Promise<GroupResolution> {
        const resolution: GroupResolution = { resolved: [], issues: [] };

        for (const config of configs) {
            const propertyGroup = await this.findPropertyGroup(context, config);
            const selection = selectVariantOptions(config, propertyGroup);
            if (selection.issue) resolution.issues.push(selection.issue);
            if (selection.resolved) resolution.resolved.push(selection.resolved);
        }

        return resolution;
    }

    /**
     * Bring the variants of all products in line with the blueprint, one step after the
     * other: remove stale variants and settings, add missing configurator settings, create
     * missing variants, make them visible. Each step is written in chunks; a product in a
     * failed chunk is left out of the later steps. Returns the IDs of failed products.
     */
    private async writeVariantPlans(
        context: PostProcessorContext,
        plans: ProductVariantPlan[],
        errors: string[]
    ): Promise<Set<string>> {
        const failed = new Set<string>();
        const write = (
            operation: string,
            entity: string,
            action: "upsert" | "delete",
            rows: OwnedRow[]
        ): Promise<void> => syncOwnedRows(context, operation, entity, action, rows, failed, errors);

        await write("deleteStaleChildren", "product", "delete", staleChildRows(plans));
        await write(
            "deleteStaleSettings",
            "product_configurator_setting",
            "delete",
            staleSettingRows(plans)
        );
        await write("updateParent", "product", "upsert", configuratorRows(plans));
        const variants = await this.variantRows(context, plans);
        await write("createVariants", "product", "upsert", variants);
        await write(
            "addVisibility",
            "product_visibility",
            "upsert",
            visibilityRows(variants, context.salesChannelId)
        );
        return failed;
    }

    /** One new child variant per missing option combination of every product */
    private async variantRows(
        context: PostProcessorContext,
        plans: ProductVariantPlan[]
    ): Promise<OwnedRow[]> {
        if (!plans.some((p) => p.plan.missingCombos.length > 0)) return [];
        const [currencyId, { taxRate }] = await Promise.all([
            this.getCurrencyId(context),
            context.api.getStandardTax(),
        ]);
        return plans.flatMap(({ product, resolution, plan }) =>
            plan.missingCombos.map((combo) => ({
                ownerId: product.id,
                row: variantRow(product, resolution.resolved, combo, { currencyId, taxRate }),
            }))
        );
    }

    /**
     * Cleanup variants for products in the SalesChannel
     *
     * 1. Get all parent products in the SalesChannel (products with visibilities)
     * 2. Find child products (variants) with those parentIds
     * 3. Delete child products
     * 4. Clear configuratorSettings from parent products
     */
    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        if (context.options.dryRun) {
            logger.info(`    [DRY RUN] Would delete variants for products in SalesChannel`, {
                cli: true,
            });
            return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
        }

        if (!context.api) {
            const errors = ["API helpers not available - cannot perform cleanup"];
            return { name: this.name, deleted: 0, errors, durationMs: 0 };
        }

        let deleted = 0;
        try {
            const parentIds = await findParentProductIds(context);
            if (parentIds.length === 0) {
                logger.info(`    No products found in SalesChannel`, { cli: true });
                return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
            }

            logger.info(`    Found ${parentIds.length} parent products in SalesChannel`, {
                cli: true,
            });
            deleted = await deleteVariantChildren(context, parentIds);
            await clearConfiguratorSettings(context, parentIds);
        } catch (error) {
            const errors = [`Variant cleanup failed: ${errorMessage(error)}`];
            return { name: this.name, deleted, errors, durationMs: 0 };
        }

        return { name: this.name, deleted, errors: [], durationMs: 0 };
    }
}

/** Shopware's limit for product.productNumber */
const MAX_PRODUCT_NUMBER_LENGTH = 64;

/**
 * Product number of a variant: the parent's number plus the option names ("AI-7K2Q9X4M1A-blue-256gb").
 * Option names are unique per group, so the suffix is unique per parent; a 5-char hash of the
 * full suffix is added only when it has to be cut to fit 64 characters.
 */
export function variantProductNumber(parentId: string, combo: PropertyOption[]): string {
    const parentNumber = productNumberFor(parentId);
    const optionSuffix = combo.map((o) => o.name.toLowerCase().replace(/\s+/g, "-")).join("-");
    const full = `${parentNumber}-${optionSuffix}`;
    if (full.length <= MAX_PRODUCT_NUMBER_LENGTH) return full;
    const hashSuffix = createShortHash(optionSuffix, 5);
    const maxSuffixLength = MAX_PRODUCT_NUMBER_LENGTH - parentNumber.length - hashSuffix.length - 2;
    return `${parentNumber}-${optionSuffix.slice(0, maxSuffixLength)}-${hashSuffix}`;
}

/**
 * Capped variant configs of a variant product, or null when the product has
 * no cached variant metadata or no configs
 */
function loadVariantConfigs(
    context: PostProcessorContext,
    product: BlueprintProduct,
    maxVariants: number
): VariantConfig[] | null {
    const metadata = productMetadata(context, product);
    if (!metadata.isVariant) return null;

    // Use variantConfigs from metadata (new format)
    const storedConfigs = metadata.variantConfigs ?? product.metadata.variantConfigs;
    if (!storedConfigs) return null;

    const variantConfigs = capVariantConfigs(storedConfigs, maxVariants);
    return variantConfigs.length > 0 ? variantConfigs : null;
}

/** Log the variant groups of a product in a dry run */
function logDryRun(
    context: PostProcessorContext,
    product: BlueprintProduct,
    maxVariants: number
): VariantOutcome {
    const variantConfigs = loadVariantConfigs(context, product, maxVariants);
    if (!variantConfigs) return "skipped";
    const groupNames = variantConfigs.map((c) => c.group).join(" + ");
    logger.info(`      [DRY RUN] ${product.name} -> ${groupNames} variants`, { cli: true });
    return "processed";
}

/** Changes the variants of a product need, or null when it is complete */
function planProduct(
    resolved: ResolvedProduct,
    existing: ExistingVariants
): ProductVariantPlan | null {
    const combinations = cartesianProduct(
        resolved.resolution.resolved.map((g) => g.selectedOptions)
    );
    const plan = planVariantReconcile(combinations, existing);
    if (!isVariantPlanEmpty(plan)) return { ...resolved, existing, plan };
    logger.info(`      ⊘ ${resolved.product.name}: Already configured as variant product`, {
        cli: true,
    });
    return null;
}

function logCreated({ product, resolution, existing, plan }: ProductVariantPlan): void {
    const groupNames = resolution.resolved.map((g) => g.group.name).join(" + ");
    logger.info(
        `      ✓ ${product.name}: ${describeVariantPlan(plan, existing)} (${groupNames})${formatIssues(resolution.issues)}`,
        { cli: true }
    );
}

function staleChildRows(plans: ProductVariantPlan[]): OwnedRow[] {
    return plans.flatMap(({ product, plan }) =>
        plan.staleChildIds.map((id) => ({ ownerId: product.id, row: { id } }))
    );
}

function staleSettingRows(plans: ProductVariantPlan[]): OwnedRow[] {
    return plans.flatMap(({ product, plan }) =>
        plan.staleSettingIds.map((id) => ({ ownerId: product.id, row: { id } }))
    );
}

/** Parent rows that add the configurator settings the parent does not have yet */
function configuratorRows(plans: ProductVariantPlan[]): OwnedRow[] {
    return plans
        .filter(({ plan }) => plan.missingOptionIds.length > 0)
        .map(({ product, plan }) => ({
            ownerId: product.id,
            row: {
                id: product.id,
                configuratorSettings: plan.missingOptionIds.map((optionId) => ({
                    id: generateUUID(),
                    optionId,
                })),
            },
        }));
}

/** Price of a variant: the parent price times the price modifier of each option */
function variantPrice(
    price: number,
    resolvedGroups: ResolvedVariantGroup[],
    combo: PropertyOption[]
): number {
    const modifier = combo.reduce(
        (total, option, i) => total * (resolvedGroups[i]?.priceModifiers[option.name] || 1),
        1
    );
    return Math.round(price * modifier * 100) / 100;
}

function variantRow(
    product: { id: string; price: number },
    resolvedGroups: ResolvedVariantGroup[],
    combo: PropertyOption[],
    { currencyId, taxRate }: { currencyId: string; taxRate: number }
): Record<string, unknown> {
    const gross = variantPrice(product.price, resolvedGroups, combo);
    return {
        id: generateUUID(),
        parentId: product.id,
        productNumber: variantProductNumber(product.id, combo),
        stock: Math.floor(Math.random() * 100) + 10,
        options: combo.map((o) => ({ id: o.id })),
        price: [
            {
                currencyId,
                gross,
                net: netFromGross(gross, taxRate),
                linked: true,
            },
        ],
    };
}

/** One SalesChannel visibility per new variant */
function visibilityRows(variants: OwnedRow[], salesChannelId: string): OwnedRow[] {
    return variants.map(({ ownerId, row }) => ({
        ownerId,
        row: { id: generateUUID(), productId: row.id, salesChannelId, visibility: 30 },
    }));
}

/** Issue list as log suffix: " (a; b)", or "" when there are none */
function formatIssues(issues: string[]): string {
    return issues.length > 0 ? ` (${issues.join("; ")})` : "";
}

/** The group contains every selected option (case-insensitive) */
function hasSelectedOptions(group: PropertyGroup, config: VariantConfig): boolean {
    const names = new Set(group.options.map((o) => o.name.toLowerCase()));
    return config.selectedOptions.every((o) => names.has(o.toLowerCase()));
}

/** One name contains the other (both lowercase) */
function isPartialNameMatch(groupName: string, searchName: string): boolean {
    return groupName.includes(searchName) || searchName.includes(groupName);
}

/** Property group with only the id and name of each option */
function toPropertyGroup(group: {
    id: string;
    name: string;
    options: PropertyOption[];
}): PropertyGroup {
    return {
        id: group.id,
        name: group.name,
        options: group.options.map((o) => ({ id: o.id, name: o.name })),
    };
}

/** Cached options (first time a group is ensured) plus the selected variant options */
function wantedGroupOptions(
    config: VariantConfig,
    cachedGroup: CachedPropertyGroup | null,
    includeCached: boolean
): string[] {
    const cachedOptions = includeCached ? (cachedGroup?.options ?? []) : [];
    return [...cachedOptions, ...config.selectedOptions];
}

/** Name and display type for a group sync, from the cache when there is one */
function groupDefinition(
    groupName: string,
    cachedGroup: CachedPropertyGroup | null
): Pick<CachedPropertyGroup, "name" | "displayType"> {
    return {
        name: cachedGroup?.name ?? groupName,
        displayType: cachedGroup?.displayType ?? "text",
    };
}

/** Option names that the Shopware group does not have yet (case-insensitive, once each), with new IDs */
function missingOptions(names: string[], existingGroup: PropertyGroup | null): PropertyOption[] {
    const seen = new Set(existingGroup?.options.map((o) => o.name.toLowerCase()) || []);
    return names
        .filter((name) => {
            const key = name.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .map((name) => ({ id: generateUUID(), name }));
}

/** Search one property group (with options) by name in Shopware */
async function searchPropertyGroup(
    context: PostProcessorContext,
    filterType: "equals" | "contains",
    groupName: string
): Promise<PropertyGroup | null> {
    const response = await apiPost(context, "search/property-group", {
        filter: [{ type: filterType, field: "name", value: groupName }],
        associations: { options: {} },
        limit: 1,
    });
    if (!response.ok) return null;

    const data = (await response.json()) as {
        data?: Array<{ id: string; name: string; options?: PropertyOption[] }>;
    };
    const group = data.data?.[0];
    if (!group?.options) return null;

    return toPropertyGroup({ id: group.id, name: group.name, options: group.options });
}

/** Map the product search result to existing children (with option IDs) and settings */
function toExistingVariants(product: ExistingVariantData | undefined): ExistingVariants {
    return {
        children: (product?.children ?? []).map((child) => ({
            id: child.id,
            optionIds: child.options?.map((o) => o.id) ?? child.optionIds ?? [],
        })),
        settings: (product?.configuratorSettings ?? []).map((s) => ({
            id: s.id,
            optionId: s.optionId,
        })),
    };
}

/** Log text for a variant plan: a fresh product or a repaired one */
function describeVariantPlan(
    plan: VariantReconcilePlan<PropertyOption>,
    existing: ExistingVariants
): string {
    const created = plan.missingCombos.length;
    if (existing.children.length === 0) return `Created ${created} variants`;
    return `Completed variants: ${created} added, ${plan.staleChildIds.length} stale removed, ${existing.children.length - plan.staleChildIds.length} kept`;
}

/**
 * One group option per selected name, in group order.
 *
 * A shop group can hold the same name in different cases ("10 Pairs", "10 pairs").
 * Taking both gives two variants with the same product number, so an exact match
 * wins and a case-insensitive match is only the fallback.
 */
function matchSelectedOptions(names: string[], groupOptions: PropertyOption[]): PropertyOption[] {
    const keys = new Set(names.map((name) => name.toLowerCase()));
    const matched = new Set(
        [...keys].flatMap((key) => {
            const match =
                groupOptions.find((o) => names.includes(o.name) && o.name.toLowerCase() === key) ??
                groupOptions.find((o) => o.name.toLowerCase() === key);
            return match ? [match.id] : [];
        })
    );
    return groupOptions.filter((o) => matched.has(o.id));
}

/**
 * Pick the options of a variant config from its property group.
 * Falls back to the first three options when fewer than two selected options match.
 */
function selectVariantOptions(
    config: VariantConfig,
    propertyGroup: PropertyGroup | null
): OptionSelection {
    const optionCount = propertyGroup?.options.length ?? 0;
    if (!propertyGroup || optionCount < 2) {
        logger.debug(`Skipping variant config "${config.group}": not enough options`, {
            data: { found: !!propertyGroup, optionCount },
        });
        const issue = propertyGroup
            ? `${config.group}: only ${optionCount} option(s)`
            : `${config.group}: group not found`;
        return { resolved: null, issue };
    }

    // One option per ID: a group can list the same option twice, and Shopware
    // rejects duplicate configurator settings.
    const groupOptions = uniqueById(propertyGroup.options);
    const selectedOptions = matchSelectedOptions(config.selectedOptions, groupOptions);
    const { priceModifiers } = config;

    if (selectedOptions.length >= 2) {
        return { resolved: { group: propertyGroup, selectedOptions, priceModifiers }, issue: null };
    }

    const fallbackOptions = groupOptions.slice(0, 3);
    if (fallbackOptions.length < 2) {
        return { resolved: null, issue: null };
    }

    const selectedText =
        config.selectedOptions.length > 0 ? config.selectedOptions.join(", ") : "none";
    return {
        resolved: { group: propertyGroup, selectedOptions: fallbackOptions, priceModifiers },
        issue: `${config.group}: selected options mismatch (${selectedText}); used fallback options`,
    };
}

/** IDs of all parent products visible in the SalesChannel */
async function findParentProductIds(context: PostProcessorContext): Promise<string[]> {
    const parents = await searchAllByFilter<{ id: string }>(context, "product", [
        {
            type: "equals",
            field: "visibilities.salesChannelId",
            value: context.salesChannelId,
        },
        {
            type: "equals",
            field: "parentId",
            value: null,
        },
    ]);
    return parents.map((parent) => parent.id);
}

/** Delete all variant products of the given parents, returns the deleted count */
async function deleteVariantChildren(
    context: PostProcessorContext,
    parentIds: string[]
): Promise<number> {
    const variants = await searchAllByEqualsAny<{ id: string }>(
        context,
        "product",
        "parentId",
        parentIds,
        { includes: { product: ["id"] } }
    );

    if (variants.length === 0) {
        logger.info(`    No variant products found`, { cli: true });
        return 0;
    }

    logger.info(`    Found ${variants.length} variant products`, { cli: true });
    await context.api.deleteEntities(
        "product",
        variants.map((variant) => variant.id)
    );
    return variants.length;
}

/** Delete the configurator settings of every parent that has some */
async function clearConfiguratorSettings(
    context: PostProcessorContext,
    parentIds: string[]
): Promise<void> {
    const parentsWithConfigurator = await searchAllByEqualsAny<{
        id: string;
        configuratorSettings?: unknown[];
    }>(context, "product", "id", parentIds, { associations: { configuratorSettings: {} } });

    const parentsToUpdate = parentsWithConfigurator.filter(
        (p) => p.configuratorSettings && p.configuratorSettings.length > 0
    );
    if (parentsToUpdate.length === 0) return;

    for (const parent of parentsToUpdate) {
        await deleteParentConfiguratorSettings(context, parent.id);
    }
    logger.info(
        `    ✓ Cleared configurator settings from ${parentsToUpdate.length} parent products`,
        { cli: true }
    );
}

/** Delete the configurator settings of one parent product (errors are ignored) */
async function deleteParentConfiguratorSettings(
    context: PostProcessorContext,
    parentId: string
): Promise<void> {
    try {
        const settings = await context.api.searchEntities<{ id: string }>(
            "product-configurator-setting",
            [{ type: "equals", field: "productId", value: parentId }],
            { limit: 100 }
        );
        if (settings.length === 0) return;

        await context.api.deleteEntities(
            "product_configurator_setting",
            settings.map((s) => s.id)
        );
    } catch {
        // Settings might not exist, skip
    }
}

/** Variant processor singleton */
export const VariantProcessor = new VariantProcessorImpl();
