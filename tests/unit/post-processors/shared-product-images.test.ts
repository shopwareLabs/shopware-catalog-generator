import { describe, expect, test } from "bun:test";

import {
    linkSharedProductImages,
    productsWithImageSource,
    SHARED_IMAGE_BATCH_SIZE,
    sharedProductMediaId,
} from "../../../src/post-processors/shared-product-images.js";
import { ShopwareCapabilities } from "../../../src/shopware/version.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import { createMockProductMetadata } from "../../mocks/index.js";

function copyOf(id: string, sourceId: string) {
    return createTestProduct({
        id,
        name: `Copy ${id}`,
        metadata: createMockProductMetadata({ imageSourceId: sourceId }),
    });
}

describe("productsWithImageSource", () => {
    test("returns only products that share images", () => {
        const products = [createTestProduct({ id: "src" }), copyOf("c1", "src")];
        expect(productsWithImageSource(products).map((p) => p.id)).toEqual(["c1"]);
    });
});

describe("linkSharedProductImages", () => {
    test("does nothing without copies", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products: [createTestProduct({ id: "src" })] }),
        });

        const result = await linkSharedProductImages(context, []);

        expect(result).toEqual({ linked: 0, skipped: 0 });
        expect(mockApi.getCalls()).toHaveLength(0);
    });

    test("links the source gallery in position order with cover and sharing image", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({
                products: [createTestProduct({ id: "src" }), copyOf("c1", "src")],
            }),
            shopware: ShopwareCapabilities.fromVersion("6.7.10.0"),
        });
        mockApi.mockSearchResponse("product-media", [
            { productId: "src", mediaId: "m-side", position: 1 },
            { productId: "src", mediaId: "m-front", position: 0 },
        ]);
        const errors: string[] = [];

        const result = await linkSharedProductImages(context, errors);

        expect(errors).toEqual([]);
        expect(result).toEqual({ linked: 1, skipped: 0 });
        expect(mockApi.getCallsByEndpoint("_action/sync")[0]?.body).toEqual({
            sharedProductMedia: {
                entity: "product_media",
                action: "upsert",
                payload: [
                    {
                        id: sharedProductMediaId("c1", 0),
                        productId: "c1",
                        mediaId: "m-front",
                        position: 0,
                    },
                    {
                        id: sharedProductMediaId("c1", 1),
                        productId: "c1",
                        mediaId: "m-side",
                        position: 1,
                    },
                ],
            },
            sharedCovers: {
                entity: "product",
                action: "upsert",
                payload: [
                    {
                        id: "c1",
                        coverId: sharedProductMediaId("c1", 0),
                        openGraphMediaId: "m-front",
                    },
                ],
            },
        });
    });

    test("leaves out the sharing image on shops without it", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products: [copyOf("c1", "src")] }),
            shopware: ShopwareCapabilities.fromVersion("6.6.10.0"),
        });
        mockApi.mockSearchResponse("product-media", [
            { productId: "src", mediaId: "m-front", position: 0 },
        ]);

        await linkSharedProductImages(context, []);

        expect(mockApi.getCallsByEndpoint("_action/sync")[0]?.body).toMatchObject({
            sharedCovers: { payload: [{ id: "c1", coverId: sharedProductMediaId("c1", 0) }] },
        });
        expect(JSON.stringify(mockApi.getCallsByEndpoint("_action/sync"))).not.toContain(
            "openGraphMediaId"
        );
    });

    test("skips copies whose source has no media", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({
                products: [copyOf("c1", "src"), copyOf("c2", "no-images")],
            }),
        });
        mockApi.mockSearchResponse("product-media", [
            { productId: "src", mediaId: "m-front", position: 0 },
        ]);

        const result = await linkSharedProductImages(context, []);

        expect(result).toEqual({ linked: 1, skipped: 1 });
        const body = JSON.stringify(mockApi.getCallsByEndpoint("_action/sync")[0]?.body);
        expect(body).toContain('"productId":"c1"');
        expect(body).not.toContain('"c2"');
    });

    test("sends one sync per batch of products", async () => {
        const count = SHARED_IMAGE_BATCH_SIZE + 1;
        const copies = Array.from({ length: count }, (_, i) => copyOf(`c${i}`, "src"));
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products: copies }),
        });
        mockApi.mockSearchResponse("product-media", [
            { productId: "src", mediaId: "m-front", position: 0 },
        ]);

        const result = await linkSharedProductImages(context, []);

        expect(result.linked).toBe(count);
        expect(mockApi.getCallsByEndpoint("_action/sync")).toHaveLength(2);
    });

    test("uses the same IDs on every run", async () => {
        const run = async (): Promise<unknown> => {
            const { context, mockApi } = createTestContext({
                blueprint: createTestBlueprint({ products: [copyOf("c1", "src")] }),
            });
            mockApi.mockSearchResponse("product-media", [
                { productId: "src", mediaId: "m-front", position: 0 },
            ]);
            await linkSharedProductImages(context, []);
            return mockApi.getCallsByEndpoint("_action/sync")[0]?.body;
        };

        expect(await run()).toEqual(await run());
    });

    test("reports a failed batch as error", async () => {
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ products: [copyOf("c1", "src")] }),
        });
        mockApi.mockSearchResponse("product-media", [
            { productId: "src", mediaId: "m-front", position: 0 },
        ]);
        mockApi.mockPostFailure("_action/sync", new Error("Shopware down"));
        const errors: string[] = [];

        const result = await linkSharedProductImages(context, errors);

        expect(result).toEqual({ linked: 0, skipped: 1 });
        expect(errors[0]).toContain("Shopware down");
    });
});
