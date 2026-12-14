import { describe, expect, test } from "bun:test";

import type { BlueprintProduct, PriceDisplayRole } from "../../../../src/types/index.js";

import {
    ensurePriceDisplayCategory,
    PRICE_DISPLAY_CATEGORY,
    priceDisplayProductIds,
} from "../../../../src/post-processors/cms/price-display-category.js";
import { createTestBlueprint, createTestProduct } from "../../../helpers/blueprint-factory.js";
import { createTestContext } from "../../../helpers/post-processor-context.js";
import { createMockApiHelpers } from "../../../mocks/index.js";

function product(id: string, priceDisplay?: PriceDisplayRole): BlueprintProduct {
    return createTestProduct({ id, metadata: { priceDisplay } });
}

const PRODUCTS = [
    product("ref", "reference-price"),
    product("plain"),
    product("list", "list-price"),
    product("tiered", "tiered-price"),
];

interface CategorySync {
    priceDisplayCategory: {
        entity: string;
        action: string;
        payload: Array<{
            id: string;
            parentId: string;
            name: string;
            active: boolean;
            type: string;
            displayNestedProducts: boolean;
            visible: boolean;
        }>;
    };
    assignProducts: { entity: string; action: string; payload: unknown[] };
    unassignStale?: { entity: string; action: string; payload: unknown[] };
}

function isCategorySync(body: unknown): body is CategorySync {
    return typeof body === "object" && body !== null && "priceDisplayCategory" in body;
}

function categorySync(mockApi: ReturnType<typeof createMockApiHelpers>): CategorySync {
    const body = mockApi.getCallsByEndpoint("_action/sync")[0]?.body;
    if (!isCategorySync(body)) throw new Error("no price display category sync");
    return body;
}

describe("priceDisplayProductIds", () => {
    test("returns the products with a price display role", () => {
        expect(priceDisplayProductIds(PRODUCTS)).toEqual(["ref", "list", "tiered"]);
    });
});

describe("ensurePriceDisplayCategory", () => {
    test("skips the category without role products in the blueprint", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products: [product("plain")] }),
        });

        const error = await ensurePriceDisplayCategory(context, "products-id");

        expect(error).toBeNull();
        expect(mockApi.getCalls()).toEqual([]);
    });

    test("skips the category when no role product exists in Shopware", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponse("product", []);
        const { context } = createTestContext({
            blueprint: createTestBlueprint({ products: PRODUCTS }),
            mockApi,
        });

        const error = await ensurePriceDisplayCategory(context, "products-id");

        expect(error).toBeNull();
        expect(mockApi.getCallsByEndpoint("_action/sync")).toEqual([]);
    });

    test("creates the category with the role products that exist in Shopware", async () => {
        const mockApi = createMockApiHelpers();
        // "list" failed to upload
        mockApi.mockSearchResponse("product", [{ id: "tiered" }, { id: "ref" }]);
        const { context } = createTestContext({
            blueprint: createTestBlueprint({ products: PRODUCTS }),
            mockApi,
        });

        const error = await ensurePriceDisplayCategory(context, "products-id");

        expect(error).toBeNull();
        const sync = categorySync(mockApi);
        expect(sync.unassignStale).toBeUndefined();
        expect(sync.priceDisplayCategory.entity).toBe("category");
        expect(sync.priceDisplayCategory.action).toBe("upsert");
        expect(sync.priceDisplayCategory.payload).toEqual([
            {
                id: expect.any(String),
                parentId: "products-id",
                name: PRICE_DISPLAY_CATEGORY,
                active: true,
                type: "page",
                displayNestedProducts: false,
                visible: true,
            },
        ]);
        // Written from the product side, so Shopware updates the product category index.
        // Blueprint order, not search order
        const categoryId = sync.priceDisplayCategory.payload[0]?.id;
        expect(sync.assignProducts).toEqual({
            entity: "product",
            action: "upsert",
            payload: [
                { id: "ref", categories: [{ id: categoryId }] },
                { id: "tiered", categories: [{ id: categoryId }] },
            ],
        });
        expect(Object.keys(sync)).toEqual(["priceDisplayCategory", "assignProducts"]);
    });

    test("updates the existing category and unassigns products that lost their role", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponseSequence("product", [
            [{ id: "ref" }, { id: "list" }, { id: "tiered" }],
            [{ id: "ref" }, { id: "old-holder" }],
        ]);
        mockApi.mockPostResponse("search/category", { data: [{ id: "pd-cat" }] });
        const { context } = createTestContext({
            blueprint: createTestBlueprint({ products: PRODUCTS }),
            mockApi,
        });

        const error = await ensurePriceDisplayCategory(context, "products-id");

        expect(error).toBeNull();
        const sync = categorySync(mockApi);
        expect(sync.priceDisplayCategory.payload[0]?.id).toBe("pd-cat");
        expect(sync.assignProducts.payload).toEqual([
            { id: "ref", categories: [{ id: "pd-cat" }] },
            { id: "list", categories: [{ id: "pd-cat" }] },
            { id: "tiered", categories: [{ id: "pd-cat" }] },
        ]);
        expect(sync.unassignStale).toEqual({
            entity: "product_category",
            action: "delete",
            payload: [{ productId: "old-holder", categoryId: "pd-cat" }],
        });
    });

    test("leaves out the unassign operation when nothing is stale", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponseSequence("product", [[{ id: "ref" }], [{ id: "ref" }]]);
        mockApi.mockPostResponse("search/category", { data: [{ id: "pd-cat" }] });
        const { context } = createTestContext({
            blueprint: createTestBlueprint({ products: [product("ref", "reference-price")] }),
            mockApi,
        });

        await ensurePriceDisplayCategory(context, "products-id");

        expect(categorySync(mockApi).unassignStale).toBeUndefined();
    });

    test("returns an error message when the sync fails", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponse("product", [{ id: "ref" }]);
        mockApi.mockPostFailure("_action/sync", new Error("rejected"));
        const { context } = createTestContext({
            blueprint: createTestBlueprint({ products: PRODUCTS }),
            mockApi,
        });

        const error = await ensurePriceDisplayCategory(context, "products-id");

        expect(error).toStartWith(`Failed to save "${PRICE_DISPLAY_CATEGORY}":`);
    });
});
