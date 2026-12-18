import { describe, expect, mock, test } from "bun:test";

import type { ProductMetadata } from "../../../src/types/index.js";
import type { MockApiHelpers } from "../../mocks/index.js";

import { buildProductReviews } from "../../../src/fixtures/review-data.js";
import {
    addReviewOutcome,
    buildReviewPayload,
    hasForeignReviews,
    ReviewProcessor,
} from "../../../src/post-processors/review-processor.js";
import { deterministicUUID } from "../../../src/utils/uuid.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import {
    createTranslationFile,
    DE,
    EN,
    source,
    translation,
} from "../../helpers/translation-factory.js";

describe("ReviewProcessor", () => {
    describe("metadata", () => {
        test("has correct name", () => {
            expect(ReviewProcessor.name).toBe("reviews");
        });

        test("has description", () => {
            expect(ReviewProcessor.description).toBeDefined();
            expect(ReviewProcessor.description.length).toBeGreaterThan(0);
        });

        test("has no dependencies", () => {
            expect(ReviewProcessor.dependsOn).toEqual([]);
        });
    });

    describe("process", () => {
        test("skips products with zero reviews", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 0 },
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: { reviewCount: 0 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 0 }],
                ["p2", { reviewCount: 0 }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap });
            const result = await ReviewProcessor.process(context);

            expect(result.skipped).toBe(2);
            expect(result.processed).toBe(0);
        });

        test("processes products with reviews in dry run mode", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 3 },
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: { reviewCount: 5 },
                    }),
                    createTestProduct({
                        id: "p3",
                        name: "Product 3",
                        metadata: { reviewCount: 0 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 3 }],
                ["p2", { reviewCount: 5 }],
                ["p3", { reviewCount: 0 }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await ReviewProcessor.process(context);

            expect(result.processed).toBe(2); // p1 and p2
            expect(result.skipped).toBe(1); // p3
            expect(result.errors).toHaveLength(0);
        });

        test("uses the blueprint metadata when no metadata file is cached (scale copies)", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 3 },
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: { reviewCount: 0 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await ReviewProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.skipped).toBe(1);
        });

        test("skips products that already have reviews in Shopware", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 3 },
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: { reviewCount: 5 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 3 }],
                ["p2", { reviewCount: 5 }],
            ]);

            const { context, mockApi } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
            });

            mockApi.mockSearchResponse("product-review", [{ id: "r1", productId: "p1" }]);

            mockApi.mockSyncSuccess();
            const result = await ReviewProcessor.process(context);

            // p1 keeps its legacy review, p2 has none and gets its 5 reviews
            expect(result.skipped).toBe(1);
            expect(result.processed).toBe(1);
            const rows = syncedReviewRows(mockApi);
            expect(rows).toHaveLength(5);
            expect(rows.every((row) => row.productId === "p2")).toBe(true);
        });

        test("creates reviews when product has no existing reviews", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 3 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 3 }],
            ]);

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });

            mockApi.mockPostResponse("search/product-review", {
                total: 0,
                data: [],
            });

            mockApi.mockSyncSuccess();
            const result = await ReviewProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.skipped).toBe(0);
            expect(result.errors).toHaveLength(0);

            expect(syncedReviewRows(mockApi)).toHaveLength(3);
        });

        test("handles API error when creating reviews", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 2 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 2 }],
            ]);

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });

            mockApi.mockPostResponse("search/product-review", {
                total: 0,
                data: [],
            });

            mockApi.mockPostFailure("_action/sync", new Error("API error"));
            const result = await ReviewProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.errors).toEqual([
                "createReviews failed (rows 1-2 of 2): 500 - API error",
            ]);
        });

        test("reports a product whose metadata cannot be read and continues", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({ id: "p1", name: "Product 1" }),
                    createTestProduct({ id: "p2", name: "Product 2" }),
                ],
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p2", { reviewCount: 2 }],
            ]);
            const { context, mockApi, mockCache } = createTestContext({ blueprint, metadataMap });
            const original = mockCache.loadProductMetadata.bind(mockCache);
            mockCache.loadProductMetadata = (scName: string, productId: string) => {
                if (productId === "p1") throw new Error("broken file");
                return original(scName, productId);
            };
            mockApi.mockPostResponse("search/product-review", { total: 0, data: [] });
            mockApi.mockSyncSuccess();

            const result = await ReviewProcessor.process(context);

            expect(result.errors).toEqual(["Failed to process reviews for Product 1: broken file"]);
            expect(result.processed).toBe(1);
            expect(result.skipped).toBe(0);
        });

        test("dry run writes nothing", async () => {
            const blueprint = createTestBlueprint({
                products: [createTestProduct({ id: "p1", name: "Product 1" })],
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 3 }],
            ]);
            const { context, mockApi } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: true,
            });

            await ReviewProcessor.process(context);

            expect(mockApi.syncEntitiesMock).not.toHaveBeenCalled();
            expect(mockApi.getCalls()).toHaveLength(0);
        });

        test("handles various review counts", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: { reviewCount: 1 },
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: { reviewCount: 5 },
                    }),
                    createTestProduct({
                        id: "p3",
                        name: "Product 3",
                        metadata: { reviewCount: 10 },
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { reviewCount: 1 }],
                ["p2", { reviewCount: 5 }],
                ["p3", { reviewCount: 10 }],
            ]);

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });
            mockApi.mockPostResponse("search/product-review", { total: 0, data: [] });
            mockApi.mockSyncSuccess();
            const result = await ReviewProcessor.process(context);

            expect(result.processed).toBe(3);
            expect(result.skipped).toBe(0);
        });
    });

    describe("cleanup", () => {
        test("returns early in dry run mode", async () => {
            const blueprint = createTestBlueprint({ products: [] });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: true,
            });

            const result = await ReviewProcessor.cleanup!(context);

            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("returns 0 deleted when no products found", async () => {
            const blueprint = createTestBlueprint({ products: [] });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });
            mockApi.mockSearchResponse("product", []);
            const result = await ReviewProcessor.cleanup!(context);

            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("returns 0 deleted when no reviews found", async () => {
            const blueprint = createTestBlueprint({ products: [] });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });
            mockApi.mockSearchResponse("product", [{ id: "p1" }, { id: "p2" }]);
            mockApi.mockSearchResponse("product-review", []);
            const result = await ReviewProcessor.cleanup(context);

            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("deletes reviews successfully", async () => {
            const blueprint = createTestBlueprint({ products: [] });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });
            mockApi.mockSearchResponse("product", [{ id: "p1" }, { id: "p2" }]);
            mockApi.mockSearchResponse("product-review", [
                { id: "r1" },
                { id: "r2" },
                { id: "r3" },
            ]);

            mockApi.deleteEntities = mock(async () => {});
            const result = await ReviewProcessor.cleanup!(context);

            expect(result.deleted).toBe(3);
            expect(result.errors).toHaveLength(0);
            expect(mockApi.deleteEntities).toHaveBeenCalledWith("product_review", [
                "r1",
                "r2",
                "r3",
            ]);
        });

        test("handles cleanup error", async () => {
            const blueprint = createTestBlueprint({ products: [] });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context, mockApi } = createTestContext({ blueprint, metadataMap });
            mockApi.searchEntities = mock(async () => {
                throw new Error("Search failed");
            });
            const result = await ReviewProcessor.cleanup!(context);

            expect(result.deleted).toBe(0);
            expect(result.errors.length).toBeGreaterThan(0);
            expect(result.errors[0]).toContain("Review cleanup failed");
        });
    });
});

describe("buildReviewPayload", () => {
    const product = { id: "p1", name: "Desk Lamp" };
    const english = buildProductReviews("p1", "Desk Lamp", 4);
    const germanFile = createTranslationFile({
        reviews: {
            p1: {
                reviews: english.map((_, i) => ({ title: `Titel ${i}`, content: `Inhalt ${i}` })),
                sourceHash: "h",
            },
        },
    });

    test("spreads reviews across languages, translated where a file exists", () => {
        const payload = buildReviewPayload(product, 4, "sc-1", [
            source(EN),
            translation(DE, germanFile),
        ]);
        expect(payload.map((r) => r.languageId)).toEqual([EN.id, DE.id, EN.id, DE.id]);
        expect(payload[0]?.title).toBe(english[0]?.title);
        expect(payload[1]).toMatchObject({ title: "Titel 1", content: "Inhalt 1" });
        expect(payload[3]).toMatchObject({ title: "Titel 3", content: "Inhalt 3" });
    });

    test("uses stable IDs so re-runs upsert the same rows", () => {
        const first = buildReviewPayload(product, 2, "sc-1", [source(EN)]);
        const second = buildReviewPayload(product, 2, "sc-1", [source(EN)]);
        expect(first.map((r) => r.id)).toEqual(second.map((r) => r.id));
        expect(first[0]?.id).toBe(deterministicUUID("review:p1:0"));
    });

    test("without languages, no languageId is set and texts stay English", () => {
        const [review] = buildReviewPayload(product, 1, "sc-1", []);
        expect(review).not.toHaveProperty("languageId");
        expect(review?.title).toBe(english[0]?.title);
    });

    test("falls back to English when a translated review is missing", () => {
        const partial = createTranslationFile({
            reviews: {
                p1: { reviews: [{ title: "Nur eins", content: "Inhalt" }], sourceHash: "h" },
            },
        });
        const payload = buildReviewPayload(product, 2, "sc-1", [translation(DE, partial)]);
        expect(payload[0]?.title).toBe("Nur eins");
        expect(payload[1]?.title).toBe(english[1]?.title);
    });
});

describe("hasForeignReviews", () => {
    const payload = [{ id: "a" }, { id: "b" }];

    test("no existing reviews", () => {
        expect(hasForeignReviews([], payload)).toBe(false);
    });

    test("only our own stable IDs", () => {
        expect(hasForeignReviews(["b", "a"], payload)).toBe(false);
    });

    test("any review with another ID (older run, manual review)", () => {
        expect(hasForeignReviews(["a", "legacy"], payload)).toBe(true);
    });
});

describe("ReviewProcessor re-run", () => {
    test("upserts reviews it created before, so language and text follow the translations", async () => {
        const blueprint = createTestBlueprint({
            products: [createTestProduct({ id: "p1", metadata: { reviewCount: 2 } })],
        });
        const metadataMap = new Map<string, Partial<ProductMetadata>>([["p1", { reviewCount: 2 }]]);
        const { context, mockApi } = createTestContext({ blueprint, metadataMap, dryRun: false });
        mockApi.mockSearchResponse("product-review", [
            { id: deterministicUUID("review:p1:0"), productId: "p1" },
            { id: deterministicUUID("review:p1:1"), productId: "p1" },
        ]);
        mockApi.mockSyncSuccess();

        const result = await ReviewProcessor.process(context);

        expect(result.processed).toBe(1);
        expect(result.skipped).toBe(0);
        expect(syncedReviewRows(mockApi)).toHaveLength(2);
    });
});

describe("ReviewProcessor bulk writes", () => {
    test("looks up existing reviews in bulk and writes them in chunks, not per product", async () => {
        const products = Array.from({ length: 300 }, (_, i) =>
            createTestProduct({ id: `p${i}`, name: `Product ${i}` })
        );
        const metadataMap = new Map<string, Partial<ProductMetadata>>(
            products.map((p) => [p.id, { reviewCount: 1 }])
        );
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products }),
            metadataMap,
        });
        mockApi.mockPostResponse("search/product-review", { total: 0, data: [] });
        mockApi.mockSyncSuccess();

        const result = await ReviewProcessor.process(context);

        expect(result.processed).toBe(300);
        // 100 product IDs per lookup, 250 rows per sync
        expect(mockApi.getCallsByEndpoint("search/product-review")).toHaveLength(3);
        const syncs = mockApi.getCallsByEndpoint("_action/sync");
        expect(syncs.map((call) => reviewRowsOf(call.body).length)).toEqual([250, 50]);
    });
});

/** Review rows of one sync body */
function reviewRowsOf(body: unknown): Array<Record<string, unknown>> {
    if (typeof body !== "object" || body === null || !("createReviews" in body)) return [];
    const operation = body.createReviews;
    if (typeof operation !== "object" || operation === null || !("payload" in operation)) {
        return [];
    }
    return Array.isArray(operation.payload) ? operation.payload : [];
}

/** All review rows sent with `_action/sync` */
function syncedReviewRows(mockApi: MockApiHelpers): Array<Record<string, unknown>> {
    return mockApi.getCallsByEndpoint("_action/sync").flatMap((call) => reviewRowsOf(call.body));
}

describe("addReviewOutcome", () => {
    const emptyTally = () => ({
        processed: 0,
        skipped: 0,
        totalReviews: 0,
        legacyProducts: 0,
        errors: new Array<string>(),
    });

    test("counts written products and their reviews", () => {
        const tally = emptyTally();
        addReviewOutcome(tally, { kind: "written", reviews: 3 });
        addReviewOutcome(tally, { kind: "written", reviews: 2, error: "boom" });

        expect(tally).toEqual({
            processed: 2,
            skipped: 0,
            totalReviews: 5,
            legacyProducts: 0,
            errors: ["boom"],
        });
    });

    test("counts skipped and legacy products separately", () => {
        const tally = emptyTally();
        addReviewOutcome(tally, { kind: "skipped", legacy: false });
        addReviewOutcome(tally, { kind: "skipped", legacy: true });

        expect(tally.skipped).toBe(2);
        expect(tally.legacyProducts).toBe(1);
        expect(tally.processed).toBe(0);
    });

    test("failed products only add an error", () => {
        const tally = emptyTally();
        addReviewOutcome(tally, { kind: "failed", error: "nope" });

        expect(tally).toEqual({ ...emptyTally(), errors: ["nope"] });
    });
});
