import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
    CleanupDeps,
    CleanupShopware,
    CoreCleanupOptions,
} from "../../../src/services/cleanup-service.js";

import { catalogProductIds, scaleCatalog } from "../../../src/blueprint/scale.js";
import { DataCache } from "../../../src/cache.js";
import { cachedBannerMediaId } from "../../../src/post-processors/category-image-processor.js";
import { registry } from "../../../src/post-processors/index.js";
import {
    cleanupGlobal,
    cleanupSalesChannelData,
    resolveCleanupProcessors,
} from "../../../src/services/cleanup-service.js";
import {
    createTestBlueprint,
    createTestCategory,
    createTestProduct,
} from "../../helpers/blueprint-factory.js";

interface FakeShopware extends CleanupShopware {
    calls: string[];
}

function fakeShopware(overrides: Partial<CleanupShopware> = {}): FakeShopware {
    const calls: string[] = [];
    return {
        calls,
        url: "http://shop.test",
        findSalesChannelId: async (name) => (name === "garden" ? "sc-garden" : null),
        cleanupProcessors: async (_name, id, processors, dryRun) => {
            calls.push(`processors:${id}:${processors.join(",")}:${dryRun}`);
            return processors.map((name) => ({ name, deleted: 2, errors: [], durationMs: 0 }));
        },
        cleanupCore: async (_name, options: CoreCleanupOptions) => {
            calls.push(`core:${options.deleteSalesChannel}:${options.propertyGroupIds.join("+")}`);
            return {
                products: 5,
                categories: 3,
                propertyGroups: 1,
                salesChannelDeleted: options.deleteSalesChannel,
                rootCategoryDeleted: options.deleteSalesChannel,
                errors: [],
            };
        },
        findStoreDependents: async (id) => {
            calls.push(`find-dependents:${id}`);
            return { orders: [], customers: [], newsletterRecipientIds: [], reviewIds: [] };
        },
        deleteStoreDependents: async (id) => {
            calls.push(`dependents:${id}`);
            return { orders: 0, customers: 0, newsletterRecipients: 0, reviews: 0, errors: [] };
        },
        deleteProductsByIds: async (ids) => {
            calls.push(`products-by-id:${ids.join(",")}`);
            return ids.length;
        },
        findStorePropertyGroupIds: async (name) => {
            calls.push(`find-groups:${name}`);
            return ["group-1"];
        },
        findStoreMediaIds: async (name) => {
            calls.push(`find-media:${name}`);
            return ["media-1", "media-2"];
        },
        deleteStoreLeftovers: async (name) => {
            calls.push(`leftovers:${name}`);
            return 3;
        },
        deleteUnusedMedia: async (ids) => {
            calls.push(`media:${ids.join(",")}`);
            return { deleted: ids.length, kept: 0 };
        },
        deleteUnusedPropertyGroups: async (dryRun) => {
            calls.push(`unused-props:${dryRun}`);
            return 4;
        },
        deleteUnusedPropertyOptions: async (dryRun) => {
            calls.push(`unused-options:${dryRun}`);
            return 6;
        },
        deleteOrphanedProductMedia: async (dryRun) => {
            calls.push(`orphaned-media:${dryRun}`);
            return 1;
        },
        ...overrides,
    };
}

const BASE = {
    salesChannel: "garden",
    deleteSalesChannel: false,
    deleteProps: false,
    processors: [],
    full: false,
    dryRun: false,
};

describe("cleanup-service", () => {
    let root: string;
    let cache: DataCache;
    let shopware: FakeShopware;
    let deps: CleanupDeps;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-service-"));
        cache = new DataCache({ cacheDir: path.join(root, "generated") });
        shopware = fakeShopware();
        deps = { cache, connect: async () => shopware };
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    const errors = (lines: string[]): string[] => lines.filter((l) => l.startsWith("Error:"));

    test("core cleanup deletes products and categories, not processor entities", async () => {
        const lines = await cleanupSalesChannelData(BASE, deps);

        expect(shopware.calls).toEqual([
            "find-media:garden",
            "products-by-id:",
            "core:false:",
            "media:media-1,media-2",
        ]);
        expect(lines).toContain("Products deleted: 5");
        expect(lines.some((l) => l.startsWith("Note: Processor entities"))).toBe(true);
        expect(errors(lines)).toEqual([]);
    });

    test("deletes the cached blueprint's products by ID before the core cleanup", async () => {
        // Product IDs are deterministic: leftovers of a deleted SalesChannel would be reused
        cache.saveHydratedBlueprint(
            "garden",
            createTestBlueprint({
                products: [createTestProduct({ id: "p-1" }), createTestProduct({ id: "p-2" })],
            })
        );

        const lines = await cleanupSalesChannelData(BASE, deps);

        expect(shopware.calls).toEqual([
            "find-media:garden",
            "products-by-id:p-1,p-2",
            "core:false:",
            "media:media-1,media-2",
        ]);
        expect(lines).toContain("Products deleted by blueprint ID: 2");
        expect(errors(lines)).toEqual([]);
    });

    test("deletes every product of a scaled catalog, not only the saved copy 0", async () => {
        const seed = createTestBlueprint({
            salesChannel: { name: "electronics", description: "Electronics" },
            products: [createTestProduct({ id: "s-1" }), createTestProduct({ id: "s-2" })],
        });
        const { blueprint } = scaleCatalog(seed, { name: "garden", products: 5 });
        cache.saveHydratedBlueprint("garden", blueprint);

        await cleanupSalesChannelData(BASE, deps);

        expect(shopware.calls).toContain(
            `products-by-id:${catalogProductIds(blueprint).join(",")}`
        );
        expect(catalogProductIds(blueprint)).toHaveLength(5);
    });

    test("dry run never runs the core cleanup", async () => {
        const lines = await cleanupSalesChannelData(
            { ...BASE, deleteSalesChannel: true, deleteProps: true, dryRun: true },
            deps
        );

        // Only the lookup of the orders and customers that go with the SalesChannel
        expect(shopware.calls).toEqual(["find-dependents:sc-garden"]);
        expect(lines).toContain("[DRY RUN] Would delete:");
        expect(lines).toContain("  - The SalesChannel and its root category");
        expect(lines).toContain("  - All its orders and customers, also the ones added by hand");
    });

    test("deletes orders and customers before products and SalesChannel", async () => {
        await cleanupSalesChannelData({ ...BASE, full: true, deleteSalesChannel: true }, deps);

        expect(shopware.calls).toEqual([
            "find-dependents:sc-garden",
            "find-media:garden",
            `processors:sc-garden:${registry.getNames().join(",")}:false`,
            "dependents:sc-garden",
            "products-by-id:",
            "core:true:",
            "media:media-1,media-2",
        ]);
    });

    test("keeps products and SalesChannel when an order could not be deleted", async () => {
        const base = fakeShopware();
        shopware = {
            ...base,
            deleteStoreDependents: async () => ({
                orders: 0,
                customers: 0,
                newsletterRecipients: 0,
                reviews: 0,
                errors: ["1 order(s) were kept"],
            }),
        };

        const lines = await cleanupSalesChannelData({ ...BASE, deleteSalesChannel: true }, deps);

        expect(errors(lines)).toEqual([
            "Error: Orders and customers not fully deleted: 1 order(s) were kept",
        ]);
        expect(shopware.calls).toEqual(["find-dependents:sc-garden", "find-media:garden"]);
    });

    test("deletes nothing when the orders cannot be looked up", async () => {
        shopware = fakeShopware({
            findStoreDependents: async () => {
                throw new Error("search down");
            },
        });

        const lines = await cleanupSalesChannelData(
            { ...BASE, full: true, deleteSalesChannel: true },
            deps
        );

        expect(errors(lines)).toEqual(["Error: Nothing deleted, store check failed: search down"]);
        expect(shopware.calls).toEqual([]);
    });

    test("does not look for orders of a SalesChannel that is already gone", async () => {
        await cleanupSalesChannelData(
            { ...BASE, salesChannel: "gone", deleteSalesChannel: true },
            deps
        );

        expect(shopware.calls.some((call) => call.includes("dependents"))).toBe(false);
    });

    test("full dry run passes dryRun to the processors and skips the core cleanup", async () => {
        await cleanupSalesChannelData({ ...BASE, full: true, dryRun: true }, deps);

        expect(shopware.calls).toEqual([
            `processors:sc-garden:${registry.getNames().join(",")}:true`,
        ]);
    });

    test("full runs every processor, then the core cleanup, and keeps the SalesChannel", async () => {
        await cleanupSalesChannelData({ ...BASE, full: true }, deps);

        expect(shopware.calls).toEqual([
            "find-media:garden",
            `processors:sc-garden:${registry.getNames().join(",")}:false`,
            "products-by-id:",
            "core:false:",
            "media:media-1,media-2",
        ]);
    });

    test("processors only clean up their entities", async () => {
        const lines = await cleanupSalesChannelData({ ...BASE, processors: ["reviews"] }, deps);

        expect(shopware.calls).toEqual(["processors:sc-garden:reviews:false"]);
        expect(lines).toContain("Total deleted: 2");
    });

    test("an unknown processor fails before connecting", async () => {
        let connected = false;
        const lines = await cleanupSalesChannelData(
            { ...BASE, processors: ["unicorns"] },
            {
                cache,
                connect: async () => {
                    connected = true;
                    return shopware;
                },
            }
        );

        expect(errors(lines)[0]).toStartWith("Error: Unknown processor(s): unicorns");
        expect(connected).toBe(false);
    });

    test("a missing SalesChannel is an error for processor cleanup", async () => {
        const lines = await cleanupSalesChannelData(
            { ...BASE, salesChannel: "missing", processors: ["reviews"] },
            deps
        );

        expect(errors(lines)).toEqual(['Error: SalesChannel "missing" not found in Shopware.']);
        expect(shopware.calls).toEqual([]);
    });

    test.each([false, true])(
        "full cleanup of a deleted store is a note, not an error (dry run: %p)",
        async (dryRun) => {
            const lines = await cleanupSalesChannelData(
                { ...BASE, salesChannel: "gone", full: true, dryRun },
                deps
            );

            expect(errors(lines)).toEqual([]);
            expect(lines).toContain(
                'Note: SalesChannel "gone" not found in Shopware. ' +
                    "Processor cleanups skipped, cleaning up its leftovers."
            );
            expect(shopware.calls.some((call) => call.startsWith("processors:"))).toBe(false);
            expect(shopware.calls.includes("leftovers:gone")).toBe(!dryRun);
        }
    );

    test("processor and core errors become Error lines (non-zero CLI exit)", async () => {
        shopware = fakeShopware({
            cleanupProcessors: async () => [
                { name: "reviews", deleted: 0, errors: ["boom"], durationMs: 0 },
            ],
            cleanupCore: async () => {
                throw new Error("core down");
            },
        });

        const lines = await cleanupSalesChannelData({ ...BASE, full: true }, deps);

        expect(errors(lines)).toEqual([
            "Error: Processor cleanup errors: reviews: boom",
            "Error: Core cleanup failed: core down",
        ]);
    });

    test("looks up property groups and images before anything is deleted", async () => {
        const lines = await cleanupSalesChannelData(
            { ...BASE, full: true, deleteSalesChannel: true, deleteProps: true },
            deps
        );

        expect(shopware.calls).toEqual([
            "find-dependents:sc-garden",
            "find-groups:garden",
            "find-media:garden",
            `processors:sc-garden:${registry.getNames().join(",")}:false`,
            "dependents:sc-garden",
            "products-by-id:",
            "core:true:group-1",
            "media:media-1,media-2",
        ]);
        expect(lines).toContain("Page, banner and theme images deleted: 2");
    });

    test("deletes nothing when the lookup fails", async () => {
        shopware = fakeShopware({
            findStoreMediaIds: async () => {
                throw new Error("search down");
            },
        });

        const lines = await cleanupSalesChannelData({ ...BASE, full: true }, deps);

        expect(shopware.calls).toEqual([]);
        expect(errors(lines)).toEqual(["Error: Nothing deleted, store check failed: search down"]);
    });

    test("deletes leftover pages and themes only when the store is already gone", async () => {
        await cleanupSalesChannelData(BASE, deps);
        expect(shopware.calls).not.toContain("leftovers:garden");

        const lines = await cleanupSalesChannelData({ ...BASE, salesChannel: "gone" }, deps);
        expect(lines).toContain("Leftover pages and themes deleted: 3");
        const leftovers = shopware.calls.indexOf("leftovers:gone");
        expect(leftovers).toBeGreaterThan(-1);
        expect(shopware.calls.lastIndexOf("media:media-1,media-2")).toBeGreaterThan(leftovers);
    });

    test("reports images that are still shown and a failed image cleanup", async () => {
        shopware = fakeShopware({ deleteUnusedMedia: async () => ({ deleted: 1, kept: 3 }) });
        const kept = await cleanupSalesChannelData(BASE, deps);
        expect(kept).toContain("Images kept, still shown somewhere: 3");

        shopware = fakeShopware({
            deleteUnusedMedia: async () => {
                throw new Error("media down");
            },
        });
        const failed = await cleanupSalesChannelData(BASE, deps);
        expect(errors(failed)).toEqual(["Error: Image cleanup failed: media down"]);
    });

    test("looks for page and theme files by name and for the cached banners by ID", async () => {
        const child = createTestCategory({ id: "cat-child" });
        const parent = createTestCategory({ id: "cat-parent", children: [child] });
        cache.saveHydratedBlueprint("garden", createTestBlueprint({ categories: [parent] }));
        cache.images.saveImageWithView(
            "garden",
            "cat-child",
            "banner",
            Buffer.from("banner").toString("base64"),
            "prompt",
            "model",
            "category_media"
        );
        const queries: Array<{ fileNames: string[]; mediaIds: string[] }> = [];
        shopware = fakeShopware({
            findStoreMediaIds: async (_name, query) => {
                queries.push(query);
                return [];
            },
        });

        await cleanupSalesChannelData(BASE, deps);

        const bannerId = cachedBannerMediaId(cache.images, "garden", "cat-child");
        expect(bannerId).toMatch(/^[0-9a-f]{32}$/);
        expect(queries[0]?.mediaIds).toEqual([bannerId ?? ""]);
        expect(queries[0]?.fileNames).toContain("cms-garden-home-hero");
        expect(queries[0]?.fileNames).toContain("garden-logo");
    });

    const coreSection = (lines: string[]): string[] => {
        const start = lines.indexOf("=== Core Cleanup ===");
        const end = lines.indexOf("", start);
        return lines.slice(start, end + 1);
    };

    test("core cleanup reports the options and counts", async () => {
        const plain = await cleanupSalesChannelData(BASE, deps);
        expect(coreSection(plain)).toEqual([
            "=== Core Cleanup ===",
            "Delete SalesChannel: No",
            "Delete property groups: No",
            "=== Core Cleanup Complete ===",
            "Products deleted: 5",
            "Categories deleted: 3",
            "",
        ]);

        const all = await cleanupSalesChannelData(
            { ...BASE, deleteProps: true, deleteSalesChannel: true },
            deps
        );
        expect(coreSection(all)).toEqual([
            "=== Core Cleanup ===",
            "Delete SalesChannel: Yes",
            "Delete property groups: Yes",
            "Deleted with the SalesChannel:",
            "  Orders: 0 (0 added by hand)",
            "  Customers: 0 (0 added by hand)",
            "  Newsletter recipients: 0",
            "  Reviews: 0",
            "=== Core Cleanup Complete ===",
            "Products deleted: 5",
            "Categories deleted: 3",
            "Property groups deleted: 1",
            "SalesChannel deleted: Yes",
            "Root category deleted: Yes",
            "",
        ]);
    });

    test("core cleanup reports what was not deleted and its errors", async () => {
        shopware = fakeShopware({
            cleanupCore: async () => ({
                products: 0,
                categories: 0,
                propertyGroups: 0,
                salesChannelDeleted: false,
                rootCategoryDeleted: false,
                errors: ["a", "b"],
            }),
        });

        const lines = await cleanupSalesChannelData({ ...BASE, deleteSalesChannel: true }, deps);

        expect(lines).toContain("SalesChannel deleted: No");
        expect(lines).toContain("Root category deleted: No");
        expect(errors(lines)).toEqual(["Error: Core cleanup errors: a; b"]);
    });

    test("core dry run lists only the selected deletions", async () => {
        const plain = await cleanupSalesChannelData({ ...BASE, dryRun: true }, deps);
        expect(coreSection(plain)).toEqual([
            "=== Core Cleanup ===",
            "Delete SalesChannel: No",
            "Delete property groups: No",
            "[DRY RUN] Would delete:",
            '  - Products in SalesChannel "garden"',
            "  - Products of its cached blueprint (also without the SalesChannel)",
            "  - Categories under its root category",
            "  - Its page, banner and theme images that nothing else shows",
            "",
        ]);

        const all = await cleanupSalesChannelData(
            { ...BASE, dryRun: true, deleteProps: true, deleteSalesChannel: true },
            deps
        );
        expect(all).toContain("  - Property groups that only its products use");
        expect(all).toContain("  - The SalesChannel and its root category");
    });

    test("a failed core cleanup still shows the header", async () => {
        shopware = fakeShopware({
            cleanupCore: async () => {
                throw new Error("down");
            },
        });

        const lines = await cleanupSalesChannelData(BASE, deps);
        const start = lines.indexOf("=== Core Cleanup ===");

        expect(lines.slice(start, start + 4)).toEqual([
            "=== Core Cleanup ===",
            "Delete SalesChannel: No",
            "Delete property groups: No",
            "Error: Core cleanup failed: down",
        ]);
    });

    test("a failed connection is an error", async () => {
        const lines = await cleanupSalesChannelData(BASE, {
            cache,
            connect: async () => {
                throw new Error("SW_ENV_URL environment variable is required");
            },
        });

        expect(lines).toEqual(["Error: SW_ENV_URL environment variable is required"]);
    });

    test("hints at the local cache only when it exists", async () => {
        const without = await cleanupSalesChannelData(BASE, deps);
        cache.saveSalesChannelMetadata("garden", "Garden");
        const withCache = await cleanupSalesChannelData(BASE, deps);

        expect(without.some((l) => l.includes("cache_clear"))).toBe(false);
        expect(withCache.some((l) => l.includes("cache_clear"))).toBe(true);
    });

    test("global cleanups pass dryRun and sum their counts", async () => {
        const lines = await cleanupGlobal(
            { targets: ["unused-props", "unused-options", "orphaned-media"], dryRun: true },
            deps
        );

        expect(shopware.calls).toEqual([
            "unused-props:true",
            "unused-options:true",
            "orphaned-media:true",
        ]);
        expect(lines.at(-1)).toBe("Total entities that would be deleted: 11");
    });

    test("a failing global cleanup is an error, the others still run", async () => {
        shopware = fakeShopware({
            deleteUnusedPropertyGroups: async () => {
                throw new Error("timeout");
            },
        });

        const lines = await cleanupGlobal(
            { targets: ["unused-props", "orphaned-media"], dryRun: false },
            deps
        );

        expect(errors(lines)).toEqual(["Error: Unused Property Groups cleanup failed: timeout"]);
        expect(shopware.calls).toEqual(["orphaned-media:false"]);
    });

    test("resolveCleanupProcessors expands all and full", () => {
        expect(resolveCleanupProcessors(["all"], false)).toEqual(registry.getNames());
        expect(resolveCleanupProcessors([], true)).toEqual(registry.getNames());
        expect(resolveCleanupProcessors(["cms-home"], false)).toEqual(["cms-home"]);
    });
});
