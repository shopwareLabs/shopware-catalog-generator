/**
 * Scale service - builds a large hydrated blueprint from a hydrated seed store (no AI).
 *
 * Load tests need catalogs far bigger than AI hydration can pay for. `scaleBlueprint` copies
 * a hydrated seed store (from the cache or a published template) into a new SalesChannel with
 * `scaleCatalog()` and copies the seed's cached images and CMS/theme data over. The saved
 * blueprint holds copy 0 and a recipe; `generate` builds the other copies slice by slice in
 * memory, so the cache stays at seed size whatever the product count. Only the copy-0
 * products own images; the other copies share them (`metadata.imageSourceId`).
 * `generate --name=<new store>` uploads it.
 */

import fs from "node:fs";
import path from "node:path";

import type { DataCache } from "../cache.js";
import type { MediaType } from "../image-cache.js";
import type { HydratedBlueprint } from "../types/index.js";

import {
    catalogProductCount,
    catalogSliceCount,
    scaleCatalog,
    type ScaledCatalog,
} from "../blueprint/scale.js";
import { createCacheFromEnv } from "../cache.js";
import { createTemplateFetcherFromEnv } from "../templates/index.js";
import { countCategories, validateBlueprint } from "../utils/index.js";

/** Files of the seed store the upload reads besides the blueprint */
const SEED_FILES = ["cms-blueprint.json", "color-shades.json", "manufacturers.json"];

/** Folders of the seed store copied as a whole (store properties, shared media) */
const SEED_DIRS = [
    "properties",
    path.join("images", "cms_media"),
    path.join("images", "theme_media"),
    path.join("images", "property_images"),
];

export interface ScaleBlueprintOptions {
    /** Hydrated store to copy (cache, else a published template) */
    seed: string;
    /** Number of products of the new catalog */
    products: number;
    /** Products per upload slice (default 10,000, rounded up to whole copies of the seed) */
    sliceSize?: number;
    /** Replace an existing hydrated blueprint of the target (old cache goes to the trash) */
    force?: boolean;
}

/** Injectable dependencies (tests); defaults come from the environment */
export interface ScaleDeps {
    cache?: DataCache;
    /** Copy a published template into the cache; returns whether it was found */
    useTemplate?: (name: string, cache: DataCache) => Promise<boolean>;
}

interface CopiedFiles {
    productImages: number;
    categoryImages: number;
    other: number;
}

export async function scaleBlueprint(
    salesChannelName: string,
    options: ScaleBlueprintOptions,
    deps: ScaleDeps = {}
): Promise<string[]> {
    const startTime = Date.now();
    const cache = deps.cache ?? createCacheFromEnv();
    const blocked = checkTarget(salesChannelName, options, cache);
    if (blocked) return [blocked];

    const seed = await loadSeed(options.seed, cache, deps);
    if (!seed) {
        return [
            `Error: No hydrated blueprint for seed "${options.seed}" in the cache and no published template. ` +
                `Hydrate it first: bun run blueprint hydrate --name=${options.seed}`,
        ];
    }

    const scaled = scaleCatalog(seed, {
        name: salesChannelName,
        products: options.products,
        sliceSize: options.sliceSize,
    });
    const validation = validateBlueprint(scaled.blueprint, { logFixes: false });
    if (!validation.valid) {
        const errors = validation.issues.filter((i) => i.type === "error").map((i) => i.message);
        return [`Error: Scaled blueprint is invalid: ${errors.join("; ")}`];
    }

    if (options.force) cache.clearSalesChannel(salesChannelName);
    cache.saveBlueprint(salesChannelName, scaled.blueprint);
    cache.saveHydratedBlueprint(salesChannelName, scaled.blueprint);
    const copied = copySeedFiles(cache, options.seed, salesChannelName, scaled);

    return formatScaleResult(salesChannelName, options.seed, seed, scaled, copied, {
        durationMs: Date.now() - startTime,
        diskBytes: directorySize(cache.getSalesChannelDir(salesChannelName)),
    });
}

/** "Error:" line when the target cannot be written, else undefined */
function checkTarget(
    salesChannelName: string,
    options: ScaleBlueprintOptions,
    cache: DataCache
): string | undefined {
    if (salesChannelName === options.seed) {
        return `Error: The new store needs another name than the seed "${options.seed}"`;
    }
    if (options.force || !cache.hasHydratedBlueprint(salesChannelName)) return undefined;
    return (
        `Error: Hydrated blueprint already exists for "${salesChannelName}". ` +
        `Scaling replaces it (product names, IDs and images). Use --force to replace it.`
    );
}

/** Seed hydrated blueprint from the cache, else from a published template */
async function loadSeed(
    seed: string,
    cache: DataCache,
    deps: ScaleDeps
): Promise<HydratedBlueprint | null> {
    const cached = cache.loadHydratedBlueprint(seed);
    if (cached) return cached;

    const useTemplate =
        deps.useTemplate ??
        ((name: string, target: DataCache) =>
            createTemplateFetcherFromEnv().tryUseTemplate(name, target));
    if (!(await useTemplate(seed, cache))) return null;
    return cache.loadHydratedBlueprint(seed);
}

/**
 * Copy the seed's cached files to the new store: product images to the copy-0 products,
 * category banners to the copy-0 categories, CMS and theme media, CMS texts, colour shades.
 * Translations are not copied (load tests run in English).
 */
function copySeedFiles(
    cache: DataCache,
    seed: string,
    target: string,
    scaled: ScaledCatalog
): CopiedFiles {
    const seedDir = cache.getSalesChannelDir(seed);
    const targetDir = cache.getSalesChannelDir(target);
    const copyMedia = (mediaType: MediaType, ids: Map<string, string>): number =>
        copyRenamedFiles(
            cache.images.getMediaTypeDir(seed, mediaType),
            cache.images.getMediaTypeDir(target, mediaType),
            ids
        );

    const files = SEED_FILES.filter((file) =>
        copyIfExists(path.join(seedDir, file), path.join(targetDir, file))
    );
    const dirs = SEED_DIRS.filter((dir) =>
        copyIfExists(path.join(seedDir, dir), path.join(targetDir, dir))
    );
    return {
        productImages: copyMedia("product_media", scaled.productIds),
        categoryImages: copyMedia("category_media", scaled.categoryIds),
        other: files.length + dirs.length,
    };
}

/**
 * Copy every file named `{oldId}-...` (images, colour images and their `.json` files) as
 * `{newId}-...`. Returns the number of copied files.
 */
export function copyRenamedFiles(
    sourceDir: string,
    targetDir: string,
    ids: Map<string, string>
): number {
    if (!fs.existsSync(sourceDir)) return 0;
    const files = fs.readdirSync(sourceDir);
    fs.mkdirSync(targetDir, { recursive: true });

    let copied = 0;
    for (const [oldId, newId] of ids) {
        const prefix = `${oldId}-`;
        for (const file of files.filter((f) => f.startsWith(prefix))) {
            const renamed = `${newId}-${file.slice(prefix.length)}`;
            fs.copyFileSync(path.join(sourceDir, file), path.join(targetDir, renamed));
            copied++;
        }
    }
    return copied;
}

/** Copy a file or folder when it exists; returns whether it did */
function copyIfExists(source: string, target: string): boolean {
    if (!fs.existsSync(source)) return false;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true });
    return true;
}

/** Total size of all files below a folder in bytes */
export function directorySize(dir: string): number {
    if (!fs.existsSync(dir)) return 0;
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0);
}

function formatScaleResult(
    target: string,
    seedName: string,
    seed: HydratedBlueprint,
    scaled: ScaledCatalog,
    copied: CopiedFiles,
    stats: { durationMs: number; diskBytes: number }
): string[] {
    const { blueprint } = scaled;
    return [
        `✓ Scaled "${seedName}" (${seed.products.length} products) to "${target}"`,
        `  Products: ${catalogProductCount(blueprint)} (${scaled.copies} copies of the seed)`,
        `  Upload: ${catalogSliceCount(blueprint)} slice(s) of up to ${blueprint.scale?.sliceSize ?? blueprint.products.length} products, built in memory`,
        `  Categories: ${countCategories(blueprint.categories)}`,
        `  Copied: ${copied.productImages} product image files, ` +
            `${copied.categoryImages} category banner files, ${copied.other} other files/folders`,
        `  Copies after the first share the images of the first copy (no AI, no new images)`,
        `  Disk: ${(stats.diskBytes / 1024 / 1024).toFixed(1)} MB`,
        `  Took ${(stats.durationMs / 1000).toFixed(1)}s`,
        `Next: bun run generate --name=${target}`,
    ];
}
