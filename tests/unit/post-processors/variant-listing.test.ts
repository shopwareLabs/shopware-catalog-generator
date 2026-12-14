import { describe, expect, test } from "bun:test";

import type { VariantChild } from "../../../src/post-processors/variant-listing.js";
import type { BlueprintProduct, PriceDisplayRole } from "../../../src/types/index.js";

import {
    applyVariantListing,
    pickMostExpensiveVariant,
    variantListingConfig,
} from "../../../src/post-processors/variant-listing.js";
import { createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import { createMockApiHelpers } from "../../mocks/index.js";

function child(id: string, gross?: number): VariantChild {
    return { id, parentId: "parent", price: gross === undefined ? null : [{ gross }] };
}

function parent(id: string, priceDisplay?: PriceDisplayRole): BlueprintProduct {
    return createTestProduct({
        id,
        name: `Parent ${id}`,
        metadata: { isVariant: true, priceDisplay },
    });
}

describe("pickMostExpensiveVariant", () => {
    test("picks the most expensive child", () => {
        expect(pickMostExpensiveVariant([child("a", 10), child("b", 30), child("c", 20)])).toBe(
            "b"
        );
    });

    test("breaks a tie at the top by ID", () => {
        expect(pickMostExpensiveVariant([child("z", 30), child("m", 30), child("a", 10)])).toBe(
            "m"
        );
    });

    test("treats a child without price as 0", () => {
        expect(pickMostExpensiveVariant([child("a"), child("b", 5)])).toBe("b");
    });

    test("returns null when all children cost the same", () => {
        expect(pickMostExpensiveVariant([child("a", 10), child("b", 10)])).toBeNull();
    });

    test("returns null for fewer than two children", () => {
        expect(pickMostExpensiveVariant([child("a", 10)])).toBeNull();
        expect(pickMostExpensiveVariant([])).toBeNull();
    });
});

describe("variantListingConfig", () => {
    test("shows the parent for the variant parent price role", () => {
        expect(variantListingConfig(parent("p", "variant-parent-price"), "ignored")).toEqual({
            displayParent: true,
            mainVariantId: null,
        });
    });

    test("shows the main variant for the cheapest price role", () => {
        expect(variantListingConfig(parent("p", "variant-cheapest-price"), "main")).toEqual({
            displayParent: false,
            mainVariantId: "main",
        });
    });

    test("falls back to the Shopware default without a main variant", () => {
        expect(variantListingConfig(parent("p", "variant-cheapest-price"), null)).toBeNull();
    });

    test("uses the Shopware default for parents without a variant role", () => {
        expect(variantListingConfig(parent("p"), "main")).toBeNull();
        expect(variantListingConfig(parent("p", "list-price"), "main")).toBeNull();
    });
});

describe("applyVariantListing", () => {
    test("writes one sync with the config of every variant parent", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponse("product", [child("cheap", 10), child("expensive", 25)]);
        const { context } = createTestContext({ mockApi });

        const error = await applyVariantListing(context, [
            parent("from", "variant-parent-price"),
            parent("cheapest", "variant-cheapest-price"),
            parent("plain"),
        ]);

        expect(error).toBeNull();
        // Children are only read for the cheapest price role
        expect(mockApi.getCallsByEndpoint("search/product")).toHaveLength(1);
        expect(mockApi.getCallsByEndpoint("search/product")[0]?.body).toMatchObject({
            _filters: [{ type: "equals", field: "parentId", value: "cheapest" }],
        });
        const syncs = mockApi.getCallsByEndpoint("_action/sync");
        expect(syncs.map((c) => c.body)).toEqual([
            {
                variantListing: {
                    entity: "product",
                    action: "upsert",
                    payload: [
                        {
                            id: "from",
                            variantListingConfig: { displayParent: true, mainVariantId: null },
                        },
                        {
                            id: "cheapest",
                            variantListingConfig: {
                                displayParent: false,
                                mainVariantId: "expensive",
                            },
                        },
                        { id: "plain", variantListingConfig: null },
                    ],
                },
            },
        ]);
    });

    test("resets the cheapest price parent when its variants share one price", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponse("product", [child("a", 10), child("b", 10)]);
        const { context } = createTestContext({ mockApi });

        await applyVariantListing(context, [parent("p", "variant-cheapest-price")]);

        expect(mockApi.getCallsByEndpoint("_action/sync")[0]?.body).toEqual({
            variantListing: {
                entity: "product",
                action: "upsert",
                payload: [{ id: "p", variantListingConfig: null }],
            },
        });
    });

    test("makes no call in a dry run", async () => {
        const { context, mockApi } = createTestContext({ dryRun: true });

        const error = await applyVariantListing(context, [parent("p", "variant-cheapest-price")]);

        expect(error).toBeNull();
        expect(mockApi.getCalls()).toEqual([]);
    });

    test("makes no call without variant products", async () => {
        const { context, mockApi } = createTestContext();

        expect(await applyVariantListing(context, [])).toBeNull();
        expect(mockApi.getCalls()).toEqual([]);
    });

    test("returns an error message when the sync fails", async () => {
        const mockApi = createMockApiHelpers();
        mockApi.mockPostFailure("_action/sync", new Error("rejected"));
        const { context } = createTestContext({ mockApi });

        const error = await applyVariantListing(context, [parent("p", "variant-parent-price")]);

        expect(error).toStartWith("Failed to set the variant listing config:");
    });
});
