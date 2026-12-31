import { describe, expect, test } from "bun:test";

import type { HydratedBlueprint } from "../../../src/types/index.js";

import {
    catalogProductCount,
    catalogProductIds,
    catalogSlice,
    catalogSliceCount,
    COPY_REVIEW_SHARE,
    copyReviewCount,
    fromSliceError,
    scaleCatalog,
    type ScaleCatalogOptions,
    type ScaledCatalog,
    scaledCategoryId,
    scaledProductId,
    scaledProductName,
} from "../../../src/blueprint/scale.js";
import { isPlaceholder, validateBlueprint } from "../../../src/utils/index.js";
import {
    createTestBlueprint,
    createTestCategory,
    createTestProduct,
} from "../../helpers/blueprint-factory.js";
import { createMockProductMetadata } from "../../mocks/index.js";

const NOW = "2026-12-16T10:00:00.000Z";

function createSeed(): HydratedBlueprint {
    const audio = createTestCategory({
        id: "cat-audio",
        name: "Audio",
        hasImage: true,
        imageDescription: "Speakers on a shelf",
        children: [
            createTestCategory({
                id: "cat-speakers",
                name: "Speakers",
                level: 2,
                parentId: "cat-audio",
                hasImage: true,
                imageDescription: "A speaker",
            }),
        ],
    });
    const video = createTestCategory({
        id: "cat-video",
        name: "Video",
        children: [
            createTestCategory({
                id: "cat-tv",
                name: "TVs",
                level: 2,
                parentId: "cat-video",
            }),
        ],
    });
    const product = (id: string, name: string, categoryId: string, rootId: string) =>
        createTestProduct({
            id,
            name,
            price: 100,
            primaryCategoryId: categoryId,
            categoryIds: [rootId, categoryId],
            metaTitle: name,
            metaDescription: "Seed meta",
            metadata: createMockProductMetadata({
                ean: "1234567890123",
                manufacturerNumber: `MPN-${id}`,
                priceDisplay: id === "p1" ? "list-price" : undefined,
            }),
        });
    return createTestBlueprint({
        salesChannel: {
            name: "electronics",
            description: "Consumer electronics",
            baseUrl: "https://electronics.example.com",
        },
        categories: [audio, video],
        products: [
            product("p1", "Bookshelf Speaker", "cat-speakers", "cat-audio"),
            product("p2", "Floor Speaker", "cat-speakers", "cat-audio"),
            product("p3", "OLED TV", "cat-tv", "cat-video"),
        ],
        brandColors: { primary: "#112233", secondary: "#445566" },
    });
}

/** scaleCatalog with every slice built, so the tests see the whole catalog */
function scaleAll(seed: HydratedBlueprint, options: ScaleCatalogOptions): ScaledCatalog {
    const scaled = scaleCatalog(seed, options);
    const slices = Array.from({ length: catalogSliceCount(scaled.blueprint) }, (_, index) =>
        catalogSlice(scaled.blueprint, index)
    );
    return {
        ...scaled,
        blueprint: { ...scaled.blueprint, products: slices.flatMap((slice) => slice.products) },
    };
}

describe("scaleCatalog", () => {
    test("leaves out the demo customers and orders of the seed store", () => {
        const seed: HydratedBlueprint = { ...createSeed(), customers: [], orders: [] };
        const { blueprint } = scaleCatalog(seed, { name: "loadtest", products: 7, now: NOW });
        expect("customers" in blueprint).toBe(false);
        expect("orders" in blueprint).toBe(false);
    });

    test("builds exactly the requested number of products in seed order", () => {
        const { blueprint, copies } = scaleAll(createSeed(), {
            name: "loadtest",
            products: 7,
            now: NOW,
        });

        expect(copies).toBe(3);
        expect(blueprint.products).toHaveLength(7);
        const seed = createSeed().products;
        expect(blueprint.products.map((p) => p.name)).toEqual([
            "Bookshelf Speaker",
            "Floor Speaker",
            "OLED TV",
            ...seed.map((p) => scaledProductName(p, 1)),
            scaledProductName(seed[0] ?? createTestProduct(), 2),
        ]);
    });

    test("gives every product a unique name that is not a placeholder", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 30 });
        const names = blueprint.products.map((p) => p.name);

        expect(new Set(names).size).toBe(30);
        expect(names.some(isPlaceholder)).toBe(false);
    });

    test("IDs are deterministic and differ per store name", () => {
        const first = scaleAll(createSeed(), { name: "loadtest", products: 6, now: NOW });
        const second = scaleAll(createSeed(), { name: "loadtest", products: 6, now: NOW });
        const other = scaleAll(createSeed(), { name: "other", products: 6, now: NOW });

        expect(second.blueprint).toEqual(first.blueprint);
        expect(first.blueprint.products[0]?.id).toBe(scaledProductId("loadtest", "p1", 0));
        expect(first.blueprint.products[3]?.id).toBe(scaledProductId("loadtest", "p1", 1));
        expect(other.blueprint.products[0]?.id).not.toBe(first.blueprint.products[0]?.id);
        expect(new Set(first.blueprint.products.map((p) => p.id)).size).toBe(6);
    });

    test("uses the seed category tree once, so the navigation keeps its size", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 60 });

        expect(blueprint.categories.map((c) => c.name)).toEqual(["Audio", "Video"]);
        const [audio] = blueprint.categories;
        expect(audio?.id).toBe(scaledCategoryId("loadtest", "cat-audio", 0));
        expect(audio?.children[0]?.parentId).toBe(audio?.id);
        expect(audio?.hasImage).toBe(true);
        expect(audio?.imageDescription).toBe("Speakers on a shelf");
    });

    test("puts every copy into the categories of its seed product", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 60 });
        const speakers = blueprint.products.filter((p) => p.name.startsWith("Bookshelf Speaker"));

        expect(speakers).toHaveLength(20);
        for (const product of speakers) {
            expect(product.primaryCategoryId).toBe(scaledCategoryId("loadtest", "cat-speakers", 0));
            expect(product.categoryIds).toEqual([
                scaledCategoryId("loadtest", "cat-audio", 0),
                scaledCategoryId("loadtest", "cat-speakers", 0),
            ]);
        }
    });

    test("copy 0 keeps the seed product data, later copies share its images", () => {
        const seed = createSeed();
        const { blueprint, productIds } = scaleAll(seed, { name: "loadtest", products: 6 });
        const [first, , , copy] = blueprint.products;

        expect(first?.name).toBe("Bookshelf Speaker");
        expect(first?.price).toBe(100);
        expect(first?.metaTitle).toBe("Bookshelf Speaker");
        expect(first?.metadata.imageSourceId).toBeUndefined();
        expect(first?.metadata.priceDisplay).toBe("list-price");
        expect(first?.metadata.manufacturerNumber).toBe("MPN-p1");

        expect(copy?.metadata.imageSourceId).toBe(first?.id);
        expect(copy?.metadata.imageSourceName).toBe(first?.name);
        expect(copy?.metadata.priceDisplay).toBeUndefined();
        expect(copy?.metadata.manufacturerNumber).toBe("MPN-p1-1");
        expect(copy?.metaTitle).toBe(copy?.name);
        expect(productIds.get("p1")).toBe(first?.id);
        // The seed is not changed
        expect(seed.products[0]?.id).toBe("p1");
    });

    test("every product gets its own valid EAN-13", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 6 });
        const eans = blueprint.products.map((p) => p.metadata.ean);

        expect(new Set(eans).size).toBe(6);
        expect(eans.every((ean) => /^\d{13}$/.test(ean))).toBe(true);
    });

    test("spreads copy prices within ±20% of the seed price", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 60 });
        const copies = blueprint.products.slice(3);

        expect(copies.every((p) => p.price >= 80 && p.price <= 120)).toBe(true);
        expect(new Set(copies.map((p) => p.price)).size).toBeGreaterThan(10);
        expect(copies.every((p) => Math.round(p.price * 100) === p.price * 100)).toBe(true);
    });

    test("keeps store data of the seed with the new name", () => {
        const { blueprint } = scaleAll(createSeed(), {
            name: "loadtest",
            products: 3,
            now: NOW,
        });

        expect(blueprint.salesChannel).toEqual({
            name: "loadtest",
            description: "Consumer electronics",
        });
        expect(blueprint.brandColors).toEqual({ primary: "#112233", secondary: "#445566" });
        expect(blueprint.createdAt).toBe(NOW);
        expect(blueprint.hydratedAt).toBe(NOW);
    });

    test("the scaled blueprint passes validation", () => {
        const seed = createSeed();
        expect(validateBlueprint(seed, { logFixes: false }).valid).toBe(true);

        const { blueprint } = scaleAll(seed, { name: "loadtest", products: 50 });
        const result = validateBlueprint(blueprint, { logFixes: false });

        expect(result.issues.filter((i) => i.type === "error")).toEqual([]);
        expect(result.valid).toBe(true);
    });

    test("rejects an empty seed and invalid product counts", () => {
        const empty = createTestBlueprint();
        expect(() => scaleCatalog(empty, { name: "x", products: 5 })).toThrow("no products");
        expect(() => scaleCatalog(createSeed(), { name: "x", products: 0 })).toThrow();
        expect(() => scaleCatalog(createSeed(), { name: "x", products: 1.5 })).toThrow();
    });
});

describe("scaledProductName", () => {
    const speaker = createTestProduct({
        id: "p1",
        name: "Speaker",
        metadata: createMockProductMetadata({ manufacturerName: "Kaventra Audio" }),
    });

    test("keeps the seed name for copy 0, then adds a model code from the brand", () => {
        expect(scaledProductName(speaker, 0)).toBe("Speaker");
        expect(scaledProductName(speaker, 7)).toMatch(/^Speaker KA-\d{4}$/);
        expect(scaledProductName(speaker, 7)).toBe(scaledProductName(speaker, 7));
    });

    test("model codes do not repeat across copies", () => {
        const names = Array.from({ length: 8999 }, (_, i) => scaledProductName(speaker, i + 1));
        expect(new Set(names).size).toBe(8999);
        expect(scaledProductName(speaker, 12_345)).toBe("Speaker KA-22345");
    });

    test("uses the product name when there is no brand", () => {
        const plain = createTestProduct({
            id: "p2",
            name: "Floor Speaker",
            metadata: createMockProductMetadata({ manufacturerName: undefined }),
        });
        expect(scaledProductName(plain, 1)).toMatch(/^Floor Speaker FS-\d{4}$/);
    });
});

describe("copyReviewCount", () => {
    test("keeps the seed's reviews for a long tail of copies only", () => {
        const counts = Array.from({ length: 2000 }, (_, i) => copyReviewCount(5, `product-${i}`));
        const kept = counts.filter((count) => count === 5).length;

        expect(counts.every((count) => count === 0 || count === 5)).toBe(true);
        expect(kept / counts.length).toBeGreaterThan(COPY_REVIEW_SHARE / 2);
        expect(kept / counts.length).toBeLessThan(COPY_REVIEW_SHARE * 2);
    });

    test("gives the same answer on every run", () => {
        expect(copyReviewCount(8, "product-42")).toBe(copyReviewCount(8, "product-42"));
    });

    test("leaves copy 0 with the seed's reviews", () => {
        const { blueprint } = scaleAll(createSeed(), { name: "loadtest", products: 6 });
        const seedCounts = createSeed().products.map((p) => p.metadata.reviewCount);

        const firstCopy = blueprint.products.slice(0, seedCounts.length);
        expect(firstCopy.map((p) => p.metadata.reviewCount)).toEqual(seedCounts);
    });
});

describe("scale recipe and slices", () => {
    test("the saved blueprint holds only copy 0 and the recipe", () => {
        const { blueprint } = scaleCatalog(createSeed(), {
            name: "loadtest",
            products: 10,
            sliceSize: 4,
            now: NOW,
        });

        expect(blueprint.products.map((p) => p.id)).toEqual(
            ["p1", "p2", "p3"].map((id) => scaledProductId("loadtest", id, 0))
        );
        expect(blueprint.scale).toEqual({
            seed: "electronics",
            products: 10,
            // rounded up to whole copies of the 3 seed products
            sliceSize: 6,
            seedProductIds: Object.fromEntries(
                ["p1", "p2", "p3"].map((id) => [scaledProductId("loadtest", id, 0), id])
            ),
        });
        expect(catalogProductCount(blueprint)).toBe(10);
        expect(catalogSliceCount(blueprint)).toBe(2);
    });

    test("slices cover the catalog once, the last one partial", () => {
        const { blueprint } = scaleCatalog(createSeed(), {
            name: "loadtest",
            products: 10,
            sliceSize: 6,
            now: NOW,
        });

        const first = catalogSlice(blueprint, 0).products;
        const second = catalogSlice(blueprint, 1).products;
        expect(first).toHaveLength(6);
        expect(second).toHaveLength(4);
        // every slice starts with copy k of the first seed product
        expect(second[0]?.id).toBe(scaledProductId("loadtest", "p1", 2));
        expect([...first, ...second].map((p) => p.id)).toEqual(catalogProductIds(blueprint));
        expect(new Set(catalogProductIds(blueprint)).size).toBe(10);
    });

    test("later copies take changes made to copy 0 after scaling", () => {
        const { blueprint } = scaleCatalog(createSeed(), {
            name: "loadtest",
            products: 6,
            now: NOW,
        });
        const first = blueprint.products[0];
        if (!first) throw new Error("missing copy 0");
        first.description = "Updated at upload time";
        first.metadata.priceDisplay = "list-price";

        const copy = catalogSlice(blueprint, 0).products[3];
        expect(copy?.description).toBe("Updated at upload time");
        expect(copy?.metadata.priceDisplay).toBeUndefined();
        expect(copy?.metadata.imageSourceId).toBe(first.id);
    });

    test("a normal blueprint is its own single slice", () => {
        const seed = createSeed();
        expect(catalogSliceCount(seed)).toBe(1);
        expect(catalogSlice(seed, 0)).toBe(seed);
        expect(catalogProductCount(seed)).toBe(3);
        expect(catalogProductIds(seed)).toEqual(["p1", "p2", "p3"]);
    });

    test("fewer products than the seed keep only the first seed products", () => {
        const { blueprint } = scaleCatalog(createSeed(), { name: "x", products: 2, now: NOW });
        expect(blueprint.products).toHaveLength(2);
        expect(catalogSliceCount(blueprint)).toBe(1);
        expect(catalogSlice(blueprint, 0).products).toHaveLength(2);
    });

    test("rejects an invalid slice size", () => {
        expect(() => scaleCatalog(createSeed(), { name: "x", products: 5, sliceSize: 0 })).toThrow(
            "Slice size"
        );
    });
});

describe("fromSliceError", () => {
    const scaled = (): HydratedBlueprint =>
        scaleCatalog(createSeed(), { name: "loadtest", products: 10, sliceSize: 2, now: NOW })
            .blueprint;

    test("accepts no value and slice 1 on every blueprint", () => {
        expect(fromSliceError(createSeed(), undefined)).toBeUndefined();
        expect(fromSliceError(createSeed(), 1)).toBeUndefined();
        expect(fromSliceError(scaled(), 1)).toBeUndefined();
    });

    test("accepts every slice of a scaled catalog", () => {
        const blueprint = scaled();
        const count = catalogSliceCount(blueprint);

        expect(count).toBeGreaterThan(2);
        expect(fromSliceError(blueprint, 2)).toBeUndefined();
        expect(fromSliceError(blueprint, count)).toBeUndefined();
    });

    test("rejects a slice after the last one", () => {
        const blueprint = scaled();
        const count = catalogSliceCount(blueprint);

        expect(fromSliceError(blueprint, count + 1)).toBe(
            `Error: Cannot resume at slice ${count + 1}: the catalog has ${count} slices`
        );
    });

    test("rejects a later slice on a blueprint that is not scaled", () => {
        expect(fromSliceError(createSeed(), 2)).toStartWith(
            "Error: Cannot resume at slice 2: the catalog has one slice"
        );
    });

    test("rejects values that are not a whole number of 1 or more", () => {
        for (const value of [0, -1, 2.5, Number.NaN]) {
            expect(fromSliceError(scaled(), value)).toBe(
                `Error: fromSlice must be a whole number of 1 or more (got: ${value})`
            );
        }
    });
});
