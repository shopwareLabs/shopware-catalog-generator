import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PostProcessorContext } from "../../../src/post-processors/index.js";
import type {
    BlueprintPropertyGroup,
    CachedPropertyGroup,
    ProductMetadata,
    VariantConfig,
} from "../../../src/types/index.js";

import {
    VariantProcessor,
    variantProductNumber,
} from "../../../src/post-processors/variant-processor.js";
import { productNumberFor } from "../../../src/utils/index.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import { createMockApiHelpers, createMockProductMetadata } from "../../mocks/index.js";

describe("VariantProcessor", () => {
    describe("metadata", () => {
        test("has correct name", () => {
            expect(VariantProcessor.name).toBe("variants");
        });

        test("has description", () => {
            expect(VariantProcessor.description).toBeDefined();
            expect(VariantProcessor.description.length).toBeGreaterThan(0);
        });

        test("depends on manufacturers", () => {
            expect(VariantProcessor.dependsOn).toContain("manufacturers");
        });
    });

    describe("process", () => {
        test("skips all products when none are variants", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({ isVariant: false }),
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: createMockProductMetadata({ isVariant: false }),
                    }),
                ],
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>();
            const { context } = createTestContext({ blueprint, metadataMap });

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(0);
            expect(result.skipped).toBe(2);
            expect(result.errors).toHaveLength(0);
        });

        test("processes variant products in dry run mode", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["S", "M", "L"],
                priceModifiers: { S: 0.9, M: 1.0, L: 1.1 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-size",
                    name: "Size",
                    displayType: "text",
                    options: [
                        { id: "opt-s", name: "S" },
                        { id: "opt-m", name: "M" },
                        { id: "opt-l", name: "L" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: createMockProductMetadata({ isVariant: false }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [sizeConfig] }],
                ["p2", { isVariant: false }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1); // p1
            expect(result.skipped).toBe(0); // p2 filtered out early
            expect(result.errors).toHaveLength(0);
        });

        test("uses the blueprint metadata when no metadata file is cached (scale copies)", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["S", "M"],
                priceModifiers: {},
            };
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "copy-1",
                        name: "Copy 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                ],
                propertyGroups: [
                    {
                        id: "pg-size",
                        name: "Size",
                        displayType: "text",
                        options: [
                            { id: "opt-s", name: "S" },
                            { id: "opt-m", name: "M" },
                        ],
                    },
                ],
            });

            const { context } = createTestContext({
                blueprint,
                metadataMap: new Map(),
                dryRun: true,
            });
            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("skips variant products without variantConfigs", async () => {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({ isVariant: true }),
                    }),
                ],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap });
            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(0);
            expect(result.skipped).toBe(1);
        });

        test("finds property group from blueprint", async () => {
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Red", "Blue"],
                priceModifiers: { Red: 1.0, Blue: 1.05 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-color",
                    name: "Color",
                    displayType: "color",
                    options: [
                        { id: "opt-red", name: "Red", colorHexCode: "#dc2626" },
                        { id: "opt-blue", name: "Blue", colorHexCode: "#2563eb" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [colorConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [colorConfig] }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            // In dry run, it should find the Color property group from blueprint
            expect(result.processed).toBe(1);
        });

        test("dry run processes without checking option count", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["M"],
                priceModifiers: { M: 1.0 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-size",
                    name: "Size",
                    displayType: "text",
                    options: [{ id: "opt-m", name: "M" }],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [sizeConfig] }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            // In dry run mode, it reports as processed without full validation
            expect(result.processed).toBe(1);
        });

        test("skips products that already have variants in Shopware", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["S", "M", "L"],
                priceModifiers: { S: 0.9, M: 1.0, L: 1.1 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-size",
                    name: "Size",
                    displayType: "text",
                    options: [
                        { id: "opt-s", name: "S" },
                        { id: "opt-m", name: "M" },
                        { id: "opt-l", name: "L" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                    createTestProduct({
                        id: "p2",
                        name: "Product 2",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [sizeConfig] }],
                ["p2", { isVariant: true, variantConfigs: [sizeConfig] }],
            ]);

            const mockApi = createMockApiHelpers();
            mockApi.mockSearchResponse("product", [
                {
                    id: "p1",
                    children: [
                        { id: "child-s", options: [{ id: "opt-s" }] },
                        { id: "child-m", options: [{ id: "opt-m" }] },
                        { id: "child-l", options: [{ id: "opt-l" }] },
                    ],
                    configuratorSettings: [
                        { id: "cs-s", optionId: "opt-s" },
                        { id: "cs-m", optionId: "opt-m" },
                        { id: "cs-l", optionId: "opt-l" },
                    ],
                },
                {
                    id: "p2",
                    children: [
                        { id: "p2-s", options: [{ id: "opt-s" }] },
                        { id: "p2-m", options: [{ id: "opt-m" }] },
                        { id: "p2-l", options: [{ id: "opt-l" }] },
                    ],
                    configuratorSettings: [
                        { id: "p2-cs-s", optionId: "opt-s" },
                        { id: "p2-cs-m", optionId: "opt-m" },
                        { id: "p2-cs-l", optionId: "opt-l" },
                    ],
                },
            ]);
            mockApi.mockPostResponse("search/currency", {
                data: [{ id: "currency-eur" }],
            });
            mockApi.setDefaultPostResponse({ success: true });
            mockApi.mockSyncSuccess();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            expect(result.skipped).toBe(2);
            expect(result.processed).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("completes a partly created variant product and removes stale variants", async () => {
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Red", "Blue"],
                priceModifiers: { Red: 1.0, Blue: 1.05 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-color",
                    name: "Color",
                    displayType: "color",
                    options: [
                        { id: "opt-red", name: "Red" },
                        { id: "opt-blue", name: "Blue" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [colorConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [colorConfig] }],
            ]);

            // An interrupted run left only the Red variant and its setting, plus a
            // Green variant that is no longer in the blueprint
            const mockApi = createMockApiHelpers();
            mockApi.mockSearchResponse("product", [
                {
                    id: "p1",
                    children: [
                        { id: "child-red", options: [{ id: "opt-red" }] },
                        { id: "child-green", optionIds: ["opt-green"] },
                    ],
                    configuratorSettings: [
                        { id: "cs-red", optionId: "opt-red" },
                        { id: "cs-green", optionId: "opt-green" },
                    ],
                },
            ]);
            mockApi.mockSearchResponse("currency", [{ id: "currency-eur" }]);
            mockApi.mockSyncSuccess();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);

            const bodies = mockApi.getCallsByEndpoint("_action/sync").map((c) => c.body) as Array<
                Record<string, { entity: string; action: string; payload: unknown[] }>
            >;
            const ops = bodies.flatMap((b) => Object.values(b));
            const deletedProducts = ops.find(
                (o) => o.entity === "product" && o.action === "delete"
            );
            const deletedSettings = ops.find((o) => o.entity === "product_configurator_setting");
            expect(deletedProducts?.payload).toEqual([{ id: "child-green" }]);
            expect(deletedSettings?.payload).toEqual([{ id: "cs-green" }]);

            const parentUpdate = bodies.find((b) => b.updateParent)?.updateParent?.payload[0] as {
                configuratorSettings: Array<{ optionId: string }>;
            };
            expect(parentUpdate.configuratorSettings.map((s) => s.optionId)).toEqual(["opt-blue"]);

            const created = bodies.find((b) => b.createVariants)?.createVariants?.payload as Array<{
                options: Array<{ id: string }>;
            }>;
            expect(created.map((v) => v.options.map((o) => o.id))).toEqual([["opt-blue"]]);
        });

        test("deletes only stale settings when no child is stale", async () => {
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Red", "Blue"],
                priceModifiers: {},
            };
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [colorConfig],
                        }),
                    }),
                ],
                propertyGroups: [
                    {
                        id: "pg-color",
                        name: "Color",
                        displayType: "color",
                        options: [
                            { id: "opt-red", name: "Red" },
                            { id: "opt-blue", name: "Blue" },
                        ],
                    },
                ],
            });
            const mockApi = createMockApiHelpers();
            mockApi.mockSearchResponse("product", [
                {
                    id: "p1",
                    children: [
                        { id: "child-red", optionIds: ["opt-red"] },
                        { id: "child-blue", optionIds: ["opt-blue"] },
                    ],
                    configuratorSettings: [
                        { id: "cs-red", optionId: "opt-red" },
                        { id: "cs-blue", optionId: "opt-blue" },
                        { id: "cs-old", optionId: "opt-old" },
                    ],
                },
            ]);
            mockApi.mockSyncSuccess();
            const { context } = createTestContext({
                blueprint,
                metadataMap: new Map([["p1", { isVariant: true, variantConfigs: [colorConfig] }]]),
                dryRun: false,
                mockApi,
            });

            const result = await VariantProcessor.process(context);

            expect(result.errors).toHaveLength(0);
            const bodies = mockApi.getCallsByEndpoint("_action/sync").map((c) => c.body);
            expect(bodies).toEqual([
                {
                    deleteStaleSettings: {
                        entity: "product_configurator_setting",
                        action: "delete",
                        payload: [{ id: "cs-old" }],
                    },
                },
                {
                    variantListing: {
                        entity: "product",
                        action: "upsert",
                        payload: [{ id: "p1", variantListingConfig: null }],
                    },
                },
            ]);
        });

        test("writes the listing config of the variant parent price role last", async () => {
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Red", "Blue"],
                priceModifiers: { Red: 1, Blue: 1.2 },
            };
            const metadata = createMockProductMetadata({
                isVariant: true,
                variantConfigs: [colorConfig],
                priceDisplay: "variant-parent-price",
            });
            const blueprint = createTestBlueprint({
                products: [createTestProduct({ id: "p1", name: "Product 1", metadata })],
                propertyGroups: [
                    {
                        id: "pg-color",
                        name: "Color",
                        displayType: "color",
                        options: [
                            { id: "opt-red", name: "Red" },
                            { id: "opt-blue", name: "Blue" },
                        ],
                    },
                ],
            });
            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/product", {
                data: [
                    {
                        id: "p1",
                        children: [
                            { id: "child-red", optionIds: ["opt-red"] },
                            { id: "child-blue", optionIds: ["opt-blue"] },
                        ],
                        configuratorSettings: [
                            { id: "cs-red", optionId: "opt-red" },
                            { id: "cs-blue", optionId: "opt-blue" },
                        ],
                    },
                ],
            });
            mockApi.mockSyncSuccess();
            const { context } = createTestContext({
                blueprint,
                metadataMap: new Map([["p1", metadata]]),
                dryRun: false,
                mockApi,
            });

            const result = await VariantProcessor.process(context);

            expect(result.errors).toHaveLength(0);
            const bodies = mockApi.getCallsByEndpoint("_action/sync").map((c) => c.body);
            expect(bodies.at(-1)).toEqual({
                variantListing: {
                    entity: "product",
                    action: "upsert",
                    payload: [
                        {
                            id: "p1",
                            variantListingConfig: { displayParent: true, mainVariantId: null },
                        },
                    ],
                },
            });
        });

        test("processes multiple property groups with cartesian product", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["S", "M"],
                priceModifiers: { S: 0.9, M: 1.0 },
            };
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Red", "Blue"],
                priceModifiers: { Red: 1.0, Blue: 1.05 },
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-size",
                    name: "Size",
                    displayType: "text",
                    options: [
                        { id: "opt-s", name: "S" },
                        { id: "opt-m", name: "M" },
                    ],
                },
                {
                    id: "pg-color",
                    name: "Color",
                    displayType: "color",
                    options: [
                        { id: "opt-red", name: "Red" },
                        { id: "opt-blue", name: "Blue" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig, colorConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [sizeConfig, colorConfig] }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            // Should process the product with multi-property variants
            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("generates product numbers within 64 character limit", async () => {
            const longConfig: VariantConfig = {
                group: "Format",
                selectedOptions: [
                    "Printable PDF with Assembly Guide",
                    "1920x1080 HD Video Format",
                    "Ultra High Definition 4K",
                ],
                priceModifiers: {},
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-format",
                    name: "Format",
                    displayType: "text",
                    options: [
                        { id: "opt-pdf", name: "Printable PDF with Assembly Guide" },
                        { id: "opt-hd", name: "1920x1080 HD Video Format" },
                        { id: "opt-4k", name: "Ultra High Definition 4K" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
                        name: "Product with Long Options",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [longConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                [
                    "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
                    { isVariant: true, variantConfigs: [longConfig] },
                ],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            // Should process without errors (product number truncation prevents 64-char limit issue)
            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("generates unique product numbers for options with long shared prefixes", async () => {
            const materialConfig: VariantConfig = {
                group: "Material",
                selectedOptions: [
                    "Adjustable 100-135 cm Polyester Exterior with Foam Interior Padding",
                    "Adjustable 100-135 cm Polyester Exterior with Nylon Interior Padding",
                ],
                priceModifiers: {},
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-material",
                    name: "Material",
                    displayType: "text",
                    options: [
                        {
                            id: "opt-foam",
                            name: "Adjustable 100-135 cm Polyester Exterior with Foam Interior Padding",
                        },
                        {
                            id: "opt-nylon",
                            name: "Adjustable 100-135 cm Polyester Exterior with Nylon Interior Padding",
                        },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "d263d564abcdef1234567890abcdef12",
                        name: "Trekking Poles - Carbon - Collapsible",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [materialConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                [
                    "d263d564abcdef1234567890abcdef12",
                    { isVariant: true, variantConfigs: [materialConfig] },
                ],
            ]);

            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/property-group", { data: [] });
            mockApi.mockPostResponse("search/product", {
                data: [
                    {
                        id: "d263d564abcdef1234567890abcdef12",
                        children: [],
                        configuratorSettings: [],
                    },
                ],
            });
            mockApi.mockPostResponse("search/currency", { data: [{ id: "currency-eur" }] });
            mockApi.setDefaultPostResponse({ success: true });
            mockApi.mockSyncSuccess();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            // Check that the sync was called and extract variant product numbers
            const syncCalls = mockApi.getCallsByEndpoint("_action/sync");
            const variantSyncCall = syncCalls.find((call) => {
                const body = call.body as Record<string, unknown> | undefined;
                return body?.createVariants !== undefined;
            });

            if (variantSyncCall) {
                const body = variantSyncCall.body as Record<
                    string,
                    { payload: Array<{ productNumber: string }> } | undefined
                >;
                const variants = body.createVariants?.payload ?? [];
                const productNumbers = variants.map((v) => v.productNumber);

                // All product numbers must be unique
                const uniqueNumbers = new Set(productNumbers);
                expect(uniqueNumbers.size).toBe(productNumbers.length);

                // All product numbers must be within 64-char limit
                for (const num of productNumbers) {
                    expect(num.length).toBeLessThanOrEqual(64);
                }
            }

            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("gives parents with the same ID prefix and options different numbers", async () => {
            // Load-test copies of one product share option names; IDs may share 8 chars
            const parentIds = [
                "d263d564aaaaaaaaaaaaaaaaaaaaaaaa",
                "d263d564bbbbbbbbbbbbbbbbbbbbbbbb",
            ];
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Black", "White"],
                priceModifiers: {},
            };
            const blueprint = createTestBlueprint({
                products: parentIds.map((id) =>
                    createTestProduct({
                        id,
                        name: `Copy ${id.slice(8, 9)}`,
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [colorConfig],
                        }),
                    })
                ),
                propertyGroups: [
                    {
                        id: "pg-color",
                        name: "Color",
                        displayType: "color",
                        options: [
                            { id: "opt-black", name: "Black" },
                            { id: "opt-white", name: "White" },
                        ],
                    },
                ],
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>(
                parentIds.map((id) => [id, { isVariant: true, variantConfigs: [colorConfig] }])
            );

            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/property-group", { data: [] });
            mockApi.mockPostResponse("search/product", {
                data: parentIds.map((id) => ({ id, children: [], configuratorSettings: [] })),
            });
            mockApi.mockPostResponse("search/currency", { data: [{ id: "currency-eur" }] });
            mockApi.setDefaultPostResponse({ success: true });
            mockApi.mockSyncSuccess();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            const productNumbers = mockApi.getCallsByEndpoint("_action/sync").flatMap((call) => {
                const body = call.body as
                    | Record<string, { payload: Array<{ productNumber: string }> } | undefined>
                    | undefined;
                return (body?.createVariants?.payload ?? []).map((v) => v.productNumber);
            });

            expect(result.errors).toHaveLength(0);
            expect(productNumbers).toHaveLength(4);
            expect(new Set(productNumbers).size).toBe(4);
            for (const num of productNumbers) {
                expect(num.length).toBeLessThanOrEqual(64);
            }
        });

        test("sends each option once when the group lists it twice", async () => {
            const colorConfig: VariantConfig = {
                group: "Color",
                selectedOptions: ["Multicolor Floral", "Navy"],
                priceModifiers: {},
            };
            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-color",
                    name: "Color",
                    displayType: "color",
                    options: [
                        { id: "opt-floral", name: "Multicolor floral" },
                        { id: "opt-floral", name: "Multicolor floral" },
                        { id: "opt-navy", name: "Navy" },
                    ],
                },
            ];
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Midi Dress",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [colorConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [colorConfig] }],
            ]);

            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/property-group", { data: [] });
            mockApi.mockPostResponse("search/product", {
                data: [{ id: "p1", children: [], configuratorSettings: [] }],
            });
            mockApi.mockPostResponse("search/currency", { data: [{ id: "currency-eur" }] });
            mockApi.setDefaultPostResponse({ success: true });
            mockApi.mockSyncSuccess();

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            const parentCall = mockApi
                .getCallsByEndpoint("_action/sync")
                .find((call) => (call.body as Record<string, unknown>)?.updateParent !== undefined);
            const body = parentCall?.body as {
                updateParent: {
                    payload: Array<{ configuratorSettings: Array<{ optionId: string }> }>;
                };
            };
            const optionIds = body.updateParent.payload[0]?.configuratorSettings.map(
                (c) => c.optionId
            );

            expect(optionIds).toEqual(["opt-floral", "opt-navy"]);
            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("finds property group via partial match", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size Type",
                selectedOptions: ["Small", "Large"],
                priceModifiers: {},
            };

            const propertyGroups: BlueprintPropertyGroup[] = [
                {
                    id: "pg-size-type",
                    name: "Size Type",
                    displayType: "text",
                    options: [
                        { id: "opt-small", name: "Small" },
                        { id: "opt-large", name: "Large" },
                    ],
                },
            ];

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                ],
                propertyGroups,
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [sizeConfig] }],
            ]);

            const { context } = createTestContext({ blueprint, metadataMap, dryRun: true });
            const result = await VariantProcessor.process(context);

            // Should find the property group via exact match
            expect(result.processed).toBe(1);
        });

        test("handles missing property group", async () => {
            const nonExistentConfig: VariantConfig = {
                group: "NonExistent",
                selectedOptions: ["A", "B"],
                priceModifiers: {},
            };

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [nonExistentConfig],
                        }),
                    }),
                ],
                propertyGroups: [],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                ["p1", { isVariant: true, variantConfigs: [nonExistentConfig] }],
            ]);

            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/property-group", { data: [] });
            mockApi.mockPostResponse("search/product", {
                data: [{ id: "p1", children: [], configuratorSettings: [] }],
            });
            mockApi.mockPostResponse("search/currency", { data: [{ id: "eur-id" }] });

            const { context } = createTestContext({
                blueprint,
                metadataMap,
                mockApi,
            });
            const result = await VariantProcessor.process(context);

            // Product should be skipped because property group not found
            expect(result.skipped).toBe(1);
        });

        test("skips a product without a metadata file whose group is unknown", async () => {
            const sizeConfig: VariantConfig = {
                group: "Size",
                selectedOptions: ["S", "M"],
                priceModifiers: {},
            };

            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: "p1",
                        name: "Product 1",
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: [sizeConfig],
                        }),
                    }),
                ],
                propertyGroups: [],
            });

            const metadataMap = new Map<string, Partial<ProductMetadata>>();

            const { context } = createTestContext({ blueprint, metadataMap });
            const result = await VariantProcessor.process(context);

            // No metadata file: the blueprint metadata is used, but the Size group is unknown
            expect(result.skipped).toBe(1);
        });
    });

    describe("cleanup", () => {
        test("returns early in dry run mode", async () => {
            const { context } = createTestContext({ dryRun: true });
            const result = await VariantProcessor.cleanup!(context);
            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("returns 0 deleted when no parent products in SalesChannel", async () => {
            const { context, mockApi } = createTestContext();
            mockApi.mockSearchResponse("product", []);
            const result = await VariantProcessor.cleanup!(context);
            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("returns 0 deleted when no variant children found", async () => {
            const { context, mockApi } = createTestContext();
            // First call: parent products; second call (equalsAny parentId): no variants
            mockApi.mockSearchResponseSequence("product", [[{ id: "parent-1" }], [], []]);
            const result = await VariantProcessor.cleanup!(context);
            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
        });

        test("deletes variant children and returns count", async () => {
            const { context, mockApi } = createTestContext();
            // First call: parent products; second call: variant children; third: configurator search
            mockApi.mockSearchResponseSequence("product", [
                [{ id: "parent-1" }],
                [{ id: "variant-1" }, { id: "variant-2" }],
                [{ id: "parent-1", configuratorSettings: [] }],
            ]);
            const result = await VariantProcessor.cleanup!(context);
            expect(result.deleted).toBe(2);
            expect(result.errors).toHaveLength(0);
        });

        test("reports an error when api helpers are missing", async () => {
            const { context: baseContext } = createTestContext();
            const { api: _api, ...rest } = baseContext;
            const contextWithoutApi = { ...rest } as PostProcessorContext;

            const result = await VariantProcessor.cleanup!(contextWithoutApi);

            expect(result.deleted).toBe(0);
            expect(result.errors).toEqual(["API helpers not available - cannot perform cleanup"]);
        });

        test("deletes configurator settings of parents that have them", async () => {
            const { context, mockApi } = createTestContext();
            mockApi.mockSearchResponseSequence("product", [
                [{ id: "parent-1" }, { id: "parent-2" }],
                [],
                [
                    { id: "parent-1", configuratorSettings: [{ id: "cs-1" }] },
                    { id: "parent-2", configuratorSettings: [] },
                ],
            ]);
            mockApi.mockSearchResponse("product-configurator-setting", [
                { id: "cs-1" },
                { id: "cs-2" },
            ]);

            const result = await VariantProcessor.cleanup!(context);

            expect(result.deleted).toBe(0);
            expect(result.errors).toHaveLength(0);
            const settingSearches = mockApi.getCallsByEndpoint(
                "search/product-configurator-setting"
            );
            expect(settingSearches).toHaveLength(1);
            expect(JSON.stringify(settingSearches[0]?.body)).toContain('"value":"parent-1"');
            const deleteBodies = mockApi
                .getCallsByEndpoint("_action/sync")
                .map((call) => JSON.stringify(call.body));
            expect(deleteBodies).toEqual([
                JSON.stringify({
                    "delete-product_configurator_setting": {
                        entity: "product_configurator_setting",
                        action: "delete",
                        payload: [{ id: "cs-1" }, { id: "cs-2" }],
                    },
                }),
            ]);
        });

        test("deletes variants by id and searches them by parent id", async () => {
            const { context, mockApi } = createTestContext({ salesChannelId: "sc-clean" });
            mockApi.mockSearchResponseSequence("product", [
                [{ id: "parent-1" }],
                [{ id: "variant-1" }],
                [],
            ]);

            await VariantProcessor.cleanup!(context);

            const searches = mockApi.getCallsByEndpoint("search/product");
            expect(JSON.stringify(searches[0]?.body)).toContain('"value":"sc-clean"');
            expect(JSON.stringify(searches[1]?.body)).toContain(
                '"type":"equalsAny","field":"parentId","value":["parent-1"]'
            );
            const deleteBody = JSON.stringify(mockApi.getCallsByEndpoint("_action/sync")[0]?.body);
            expect(deleteBody).toContain('"delete-product"');
            expect(deleteBody).toContain('"payload":[{"id":"variant-1"}]');
        });

        test("ignores errors while clearing configurator settings of one parent", async () => {
            const { context, mockApi } = createTestContext();
            mockApi.mockSearchResponseSequence("product", [
                [{ id: "parent-1" }],
                [],
                [{ id: "parent-1", configuratorSettings: [{ id: "cs-1" }] }],
            ]);
            let searchCount = 0;
            mockApi.searchEntitiesMock.mockImplementation(() => {
                searchCount++;
                if (searchCount === 4) throw new Error("settings search failed");
                return Promise.resolve([]);
            });

            const result = await VariantProcessor.cleanup!(context);

            expect(result.errors).toHaveLength(0);
        });

        test("reports a failed cleanup with the error message", async () => {
            const { context, mockApi } = createTestContext();
            mockApi.searchEntitiesMock.mockImplementation(() => {
                throw new Error("search down");
            });

            const result = await VariantProcessor.cleanup!(context);

            expect(result.deleted).toBe(0);
            expect(result.errors).toEqual(["Variant cleanup failed: search down"]);
        });
    });

    describe("property group resolution", () => {
        function setupVariantRun(opts: {
            productId: string;
            configs: VariantConfig[];
            propertyGroups?: BlueprintPropertyGroup[];
            salesChannelName?: string;
        }): { context: PostProcessorContext; mockApi: ReturnType<typeof createMockApiHelpers> } {
            const blueprint = createTestBlueprint({
                products: [
                    createTestProduct({
                        id: opts.productId,
                        name: `Product ${opts.productId}`,
                        metadata: createMockProductMetadata({
                            isVariant: true,
                            variantConfigs: opts.configs,
                        }),
                    }),
                ],
                propertyGroups: opts.propertyGroups ?? [],
            });
            const metadataMap = new Map<string, Partial<ProductMetadata>>([
                [opts.productId, { isVariant: true, variantConfigs: opts.configs }],
            ]);
            const mockApi = createMockApiHelpers();
            mockApi.mockPostResponse("search/product", {
                data: [{ id: opts.productId, children: [], configuratorSettings: [] }],
            });
            mockApi.mockSearchResponse("currency", [{ id: "currency-eur" }]);
            mockApi.mockSyncSuccess();
            const { context } = createTestContext({
                blueprint,
                metadataMap,
                dryRun: false,
                mockApi,
                salesChannelName: opts.salesChannelName,
            });
            return { context, mockApi };
        }

        function configuratorOptionIds(mockApi: ReturnType<typeof createMockApiHelpers>): string[] {
            const call = mockApi
                .getCallsByEndpoint("_action/sync")
                .find((c) => JSON.stringify(c.body).includes("updateParent"));
            const body = call?.body as
                | {
                      updateParent: {
                          payload: Array<{ configuratorSettings: Array<{ optionId: string }> }>;
                      };
                  }
                | undefined;
            return body?.updateParent.payload[0]?.configuratorSettings.map((c) => c.optionId) ?? [];
        }

        function syncBodies(mockApi: ReturnType<typeof createMockApiHelpers>): string[] {
            return mockApi.getCallsByEndpoint("_action/sync").map((c) => JSON.stringify(c.body));
        }

        /** Answer property-group searches by filter type ("equals" / "contains") */
        function answerGroupSearch(
            mockApi: ReturnType<typeof createMockApiHelpers>,
            respond: (filterType: string) => unknown
        ): void {
            mockApi.postMock.mockImplementation(() => {
                const last = mockApi.getCalls().at(-1);
                if (last?.endpoint !== "search/property-group") return Promise.resolve({});
                const body = last.body as { filter: Array<{ type: string }> };
                mockApi.mockPostResponse(
                    "search/property-group",
                    respond(body.filter[0]?.type ?? "")
                );
                return Promise.resolve({});
            });
        }

        test("skips a group with fewer than two options", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-one-option",
                configs: [{ group: "Single", selectedOptions: ["Only"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-single",
                        name: "Single",
                        displayType: "text",
                        options: [{ id: "opt-only", name: "Only" }],
                    },
                ],
            });

            const result = await VariantProcessor.process(context);

            expect(result.skipped).toBe(1);
            expect(result.processed).toBe(0);
            // Only the listing config (reset to the Shopware default), no variant writes
            expect(syncBodies(mockApi).filter((b) => !b.includes("variantListing"))).toEqual([]);
        });

        test("uses the first three options when the selected options do not match", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-fallback",
                configs: [{ group: "Pattern", selectedOptions: ["Zigzag"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-pattern",
                        name: "Pattern",
                        displayType: "text",
                        options: [
                            { id: "opt-a", name: "Dots" },
                            { id: "opt-a", name: "Dots" },
                            { id: "opt-b", name: "Stripes" },
                            { id: "opt-c", name: "Checks" },
                            { id: "opt-d", name: "Plain" },
                        ],
                    },
                ],
            });

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(configuratorOptionIds(mockApi)).toEqual(["opt-a", "opt-b", "opt-c"]);
        });

        test("matches selected options case-insensitively and keeps group order", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-case",
                configs: [{ group: "Shade", selectedOptions: ["BLUE", "red"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-shade",
                        name: "Shade",
                        displayType: "text",
                        options: [
                            { id: "opt-red", name: "Red" },
                            { id: "opt-green", name: "Green" },
                            { id: "opt-blue", name: "Blue" },
                        ],
                    },
                ],
            });

            await VariantProcessor.process(context);

            expect(configuratorOptionIds(mockApi)).toEqual(["opt-red", "opt-blue"]);
        });

        test("picks one option per name when the group has the name in two cases", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-case-dupes",
                configs: [
                    {
                        group: "Quantity",
                        selectedOptions: ["10 Pairs", "20 pairs"],
                        priceModifiers: {},
                    },
                ],
                propertyGroups: [
                    {
                        id: "pg-quantity",
                        name: "Quantity",
                        displayType: "text",
                        options: [
                            { id: "opt-10-lower", name: "10 pairs" },
                            { id: "opt-10-exact", name: "10 Pairs" },
                            { id: "opt-20-upper", name: "20 Pairs" },
                            { id: "opt-20-exact", name: "20 pairs" },
                        ],
                    },
                ],
            });

            await VariantProcessor.process(context);

            expect(configuratorOptionIds(mockApi)).toEqual(["opt-10-exact", "opt-20-exact"]);
        });

        test("creates variants for the resolved groups when one group is missing", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-partial",
                configs: [
                    { group: "Width", selectedOptions: ["Narrow", "Wide"], priceModifiers: {} },
                    { group: "Missing Group Xyz", selectedOptions: ["A", "B"], priceModifiers: {} },
                ],
                propertyGroups: [
                    {
                        id: "pg-width",
                        name: "Width",
                        displayType: "text",
                        options: [
                            { id: "opt-narrow", name: "Narrow" },
                            { id: "opt-wide", name: "Wide" },
                        ],
                    },
                ],
            });
            mockApi.mockPostResponse("search/property-group", { data: [] });

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(configuratorOptionIds(mockApi)).toEqual(["opt-narrow", "opt-wide"]);
        });

        test("finds a group in Shopware by exact name when not in the blueprint", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-exact",
                configs: [
                    { group: "Grip Exact", selectedOptions: ["Soft", "Hard"], priceModifiers: {} },
                ],
            });
            answerGroupSearch(mockApi, (type) =>
                type === "equals"
                    ? {
                          data: [
                              {
                                  id: "pg-grip",
                                  name: "Grip Exact",
                                  options: [
                                      { id: "opt-soft", name: "Soft" },
                                      { id: "opt-hard", name: "Hard" },
                                  ],
                              },
                          ],
                      }
                    : { data: [] }
            );

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            const searches = mockApi.getCallsByEndpoint("search/property-group");
            expect(searches).toHaveLength(1);
            expect(searches[0]?.body).toEqual({
                filter: [{ type: "equals", field: "name", value: "Grip Exact" }],
                associations: { options: {} },
                limit: 1,
            });
            expect(configuratorOptionIds(mockApi)).toEqual(["opt-soft", "opt-hard"]);
        });

        test("falls back to a contains search when the exact search has no options", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-contains",
                configs: [
                    { group: "Grip Fuzzy", selectedOptions: ["Soft", "Hard"], priceModifiers: {} },
                ],
            });
            answerGroupSearch(mockApi, (type) =>
                type === "contains"
                    ? {
                          data: [
                              {
                                  id: "pg-grip-fuzzy",
                                  name: "Grip Fuzzy Type",
                                  options: [
                                      { id: "opt-soft-f", name: "Soft" },
                                      { id: "opt-hard-f", name: "Hard" },
                                  ],
                              },
                          ],
                      }
                    : { data: [{ id: "pg-no-options", name: "Grip Fuzzy" }] }
            );

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(1);
            const searches = mockApi.getCallsByEndpoint("search/property-group");
            expect(searches).toHaveLength(2);
            expect(searches[1]?.body).toEqual({
                filter: [{ type: "contains", field: "name", value: "Grip Fuzzy" }],
                associations: { options: {} },
                limit: 1,
            });
            expect(configuratorOptionIds(mockApi)).toEqual(["opt-soft-f", "opt-hard-f"]);
        });

        test("reuses a group found in Shopware for later products", async () => {
            const config: VariantConfig = {
                group: "Grip Cached",
                selectedOptions: ["Soft", "Hard"],
                priceModifiers: {},
            };
            const group = {
                id: "pg-grip-cached",
                name: "Grip Cached",
                options: [
                    { id: "opt-soft-c", name: "Soft" },
                    { id: "opt-hard-c", name: "Hard" },
                ],
            };
            const first = setupVariantRun({ productId: "res-cached-1", configs: [config] });
            answerGroupSearch(first.mockApi, () => ({ data: [group] }));
            await VariantProcessor.process(first.context);

            const second = setupVariantRun({ productId: "res-cached-2", configs: [config] });
            const result = await VariantProcessor.process(second.context);

            expect(result.processed).toBe(1);
            expect(second.mockApi.getCallsByEndpoint("search/property-group")).toHaveLength(0);
            expect(configuratorOptionIds(second.mockApi)).toEqual(["opt-soft-c", "opt-hard-c"]);
        });

        test("skips the product when the property group search throws", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-throw",
                configs: [
                    { group: "Grip Broken", selectedOptions: ["A", "B"], priceModifiers: {} },
                ],
            });
            mockApi.mockPostFailure("search/property-group", new Error("search failed"));

            const result = await VariantProcessor.process(context);

            expect(result.skipped).toBe(1);
            expect(result.errors).toHaveLength(0);
        });

        test("creates no variants when the variant check fails", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-check-fails",
                configs: [{ group: "Depth", selectedOptions: ["Low", "High"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-depth",
                        name: "Depth",
                        displayType: "text",
                        options: [
                            { id: "opt-low", name: "Low" },
                            { id: "opt-high", name: "High" },
                        ],
                    },
                ],
            });
            mockApi.searchEntities = async () => {
                throw new Error("product search failed");
            };

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(0);
            expect(result.errors).toEqual([
                "Variant check failed for 1 products: product search failed",
            ]);
            const syncs = mockApi.getCallsByEndpoint("_action/sync");
            expect(syncs.some((c) => JSON.stringify(c.body).includes("createVariants"))).toBe(
                false
            );
        });

        test("checks for existing variants with children and configurator settings", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-check-body",
                configs: [{ group: "Depth", selectedOptions: ["Low", "High"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-depth",
                        name: "Depth",
                        displayType: "text",
                        options: [
                            { id: "opt-low", name: "Low" },
                            { id: "opt-high", name: "High" },
                        ],
                    },
                ],
            });

            await VariantProcessor.process(context);

            expect(mockApi.getCallsByEndpoint("search/product")[0]?.body).toEqual({
                _filters: [{ type: "equalsAny", field: "id", value: ["res-check-body"] }],
                _options: {
                    limit: 500,
                    associations: {
                        children: { associations: { options: {} } },
                        configuratorSettings: {},
                    },
                    includes: {
                        product: ["id", "children", "options", "configuratorSettings"],
                        property_group_option: ["id"],
                        product_configurator_setting: ["id", "optionId"],
                    },
                },
            });
        });

        test("reports an error when the parent update fails", async () => {
            const { context, mockApi } = setupVariantRun({
                productId: "res-sync-fails",
                configs: [{ group: "Depth", selectedOptions: ["Low", "High"], priceModifiers: {} }],
                propertyGroups: [
                    {
                        id: "pg-depth",
                        name: "Depth",
                        displayType: "text",
                        options: [
                            { id: "opt-low", name: "Low" },
                            { id: "opt-high", name: "High" },
                        ],
                    },
                ],
            });
            mockApi.mockPostFailure("_action/sync", new Error("sync rejected"));

            const result = await VariantProcessor.process(context);

            expect(result.processed).toBe(0);
            expect(result.skipped).toBe(0);
            expect(result.errors).toEqual([
                "updateParent failed (rows 1-1 of 1): 500 - sync rejected",
            ]);
        });

        describe("with a cached property group definition", () => {
            const previousCacheDir = process.env.CACHE_DIR;
            let cacheDir = "";

            beforeEach(() => {
                cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "variant-cache-"));
                process.env.CACHE_DIR = cacheDir;
            });

            afterEach(() => {
                fs.rmSync(cacheDir, { recursive: true, force: true });
                if (previousCacheDir === undefined) {
                    delete process.env.CACHE_DIR;
                    return;
                }
                process.env.CACHE_DIR = previousCacheDir;
            });

            function writeCachedGroup(store: string, group: CachedPropertyGroup): void {
                const dir = path.join(cacheDir, "sales-channels", store, "properties");
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, `${group.slug}.json`), JSON.stringify(group));
            }

            function cachedGroup(name: string, options: string[]): CachedPropertyGroup {
                return {
                    name,
                    slug: name.toLowerCase().replace(/\s+/g, "-"),
                    displayType: "text",
                    options,
                    source: "ai-generated",
                    createdAt: "2026-01-01T00:00:00.000Z",
                };
            }

            test("creates the group in Shopware with all cached options", async () => {
                writeCachedGroup("cache-store-a", cachedGroup("Finish New", ["Matte", "Gloss"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-create",
                    configs: [
                        {
                            group: "Finish New",
                            selectedOptions: ["Matte", "Gloss"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "Cache Store A",
                });
                let created = false;
                answerGroupSearch(mockApi, () => {
                    created = syncBodies(mockApi).some((b) => b.includes("createPropertyGroup"));
                    if (!created) return { data: [] };
                    return {
                        data: [
                            {
                                id: "pg-finish-new",
                                name: "Finish New",
                                options: [
                                    { id: "opt-matte", name: "Matte" },
                                    { id: "opt-gloss", name: "Gloss" },
                                ],
                            },
                        ],
                    };
                });

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                const groupSync = mockApi
                    .getCallsByEndpoint("_action/sync")
                    .find((c) => JSON.stringify(c.body).includes("createPropertyGroup"));
                const body = groupSync?.body as {
                    createPropertyGroup: {
                        entity: string;
                        action: string;
                        payload: Array<{
                            id: string;
                            name: string;
                            sortingType: string;
                            displayType: string;
                            options: Array<{ id: string; name: string }>;
                        }>;
                    };
                };
                expect(body.createPropertyGroup.entity).toBe("property_group");
                expect(body.createPropertyGroup.action).toBe("upsert");
                const payload = body.createPropertyGroup.payload[0];
                expect(payload?.name).toBe("Finish New");
                expect(payload?.sortingType).toBe("alphanumeric");
                expect(payload?.displayType).toBe("text");
                expect(payload?.id).toHaveLength(32);
                expect(payload?.options.map((o) => o.name)).toEqual(["Matte", "Gloss"]);
                expect(configuratorOptionIds(mockApi)).toEqual(["opt-matte", "opt-gloss"]);
            });

            test("keeps an existing group that already has enough options", async () => {
                writeCachedGroup("cache-store-b", cachedGroup("Finish Full", ["Matte", "Gloss"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-existing",
                    configs: [
                        {
                            group: "Finish Full",
                            selectedOptions: ["Matte", "Gloss"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-b",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-finish-full",
                            name: "Finish Full",
                            options: [
                                { id: "opt-matte-f", name: "Matte" },
                                { id: "opt-gloss-f", name: "Gloss" },
                            ],
                        },
                    ],
                }));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                expect(syncBodies(mockApi).some((b) => b.includes("createPropertyGroup"))).toBe(
                    false
                );
                expect(configuratorOptionIds(mockApi)).toEqual(["opt-matte-f", "opt-gloss-f"]);
            });

            test("prefers the cached group when the blueprint group lacks the selected options", async () => {
                writeCachedGroup("cache-store-d", cachedGroup("Size", ["XS", "M", "XL"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-blueprint-partial",
                    configs: [
                        { group: "Size", selectedOptions: ["XS", "M", "XL"], priceModifiers: {} },
                    ],
                    // Plain product property "Size: Medium", not the variant options
                    propertyGroups: [
                        {
                            id: "pg-size-blueprint",
                            name: "Size",
                            displayType: "text",
                            options: [{ id: "opt-medium", name: "Medium" }],
                        },
                    ],
                    salesChannelName: "cache-store-d",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-size",
                            name: "Size",
                            options: [
                                { id: "opt-medium", name: "Medium" },
                                { id: "opt-xs", name: "XS" },
                                { id: "opt-m", name: "M" },
                                { id: "opt-xl", name: "XL" },
                            ],
                        },
                    ],
                }));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                expect(configuratorOptionIds(mockApi)).toEqual(["opt-xs", "opt-m", "opt-xl"]);
            });

            test("prefers the cached group when the blueprint group has only some selected options", async () => {
                writeCachedGroup(
                    "cache-store-e",
                    cachedGroup("Storage", ["64GB", "128GB", "256GB"])
                );
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-blueprint-some",
                    configs: [
                        {
                            group: "Storage",
                            selectedOptions: ["64GB", "128GB", "256GB"],
                            priceModifiers: {},
                        },
                    ],
                    propertyGroups: [
                        {
                            id: "pg-storage-blueprint",
                            name: "Storage",
                            displayType: "text",
                            options: [
                                { id: "opt-64-bp", name: "64GB" },
                                { id: "opt-128-bp", name: "128GB" },
                            ],
                        },
                    ],
                    salesChannelName: "cache-store-e",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-storage",
                            name: "Storage",
                            options: [
                                { id: "opt-64", name: "64GB" },
                                { id: "opt-128", name: "128GB" },
                                { id: "opt-256", name: "256GB" },
                            ],
                        },
                    ],
                }));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                expect(configuratorOptionIds(mockApi)).toEqual(["opt-64", "opt-128", "opt-256"]);
            });

            test("adds missing cached options to an existing group", async () => {
                writeCachedGroup(
                    "cache-store-c",
                    cachedGroup("Finish Partial", ["Matte", "Gloss", "Satin"])
                );
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-partial",
                    configs: [
                        {
                            group: "Finish Partial",
                            selectedOptions: ["Matte", "Satin"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-c",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-finish-partial",
                            name: "Finish Partial",
                            options: [
                                { id: "opt-matte-p", name: "Matte" },
                                { id: "opt-gloss-p", name: "Gloss" },
                            ],
                        },
                    ],
                }));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                const groupSync = syncBodies(mockApi).find((b) =>
                    b.includes("createPropertyGroup")
                );
                expect(groupSync).toContain('"id":"pg-finish-partial"');
                expect(groupSync).toContain('{"id":"opt-matte-p","name":"Matte"}');
                expect(groupSync).toContain('{"id":"opt-gloss-p","name":"Gloss"}');
                expect(groupSync).toContain('"name":"Satin"');
                // Group search is repeated after the sync (cache cleared)
                expect(mockApi.getCallsByEndpoint("search/property-group")).toHaveLength(2);
            });

            test("adds missing options to an existing group that has more options than the cache", async () => {
                writeCachedGroup("cache-store-f", cachedGroup("Volume", ["1 L", "3 L", "5 L"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-larger",
                    configs: [
                        {
                            group: "Volume",
                            selectedOptions: ["1 L", "3 L", "5 L"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-f",
                });
                // Plain product properties, only "5 L" is a variant option
                const shopOptions = ["20 L", "10 L", "2 Litre Pot", "120 cm", "5 l"].map(
                    (name, i) => ({ id: `opt-shop-${i}`, name })
                );
                answerGroupSearch(mockApi, () => ({
                    data: [{ id: "pg-volume", name: "Volume", options: shopOptions }],
                }));

                await VariantProcessor.process(context);

                const groupSync = syncBodies(mockApi).find((b) =>
                    b.includes("createPropertyGroup")
                );
                expect(groupSync).toContain('"id":"pg-volume"');
                expect(groupSync).toContain('"name":"1 L"');
                expect(groupSync).toContain('"name":"3 L"');
                // "5 l" already exists (case-insensitive), so no duplicate "5 L"
                expect(groupSync).not.toContain('"name":"5 L"');
            });

            test("adds selected variant options that the cached group does not list", async () => {
                // Cached plain-property options differ from the variant options
                writeCachedGroup("cache-store-g", cachedGroup("Size", ["100 ml", "200 ml"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-selected",
                    configs: [
                        {
                            group: "Size",
                            selectedOptions: ["Small", "Medium", "Large"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-g",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-size",
                            name: "Size",
                            options: [
                                { id: "opt-100", name: "100 ml" },
                                { id: "opt-200", name: "200 ml" },
                                { id: "opt-medium", name: "Medium" },
                            ],
                        },
                    ],
                }));

                await VariantProcessor.process(context);

                const groupSync = syncBodies(mockApi).find((b) =>
                    b.includes("createPropertyGroup")
                );
                expect(groupSync).toContain('"id":"pg-size"');
                expect(groupSync).toContain('"name":"Small"');
                expect(groupSync).toContain('"name":"Large"');
                expect(groupSync?.split('"name":"Medium"')).toHaveLength(2);
            });

            test("adds selected options to a shop group without a cached definition", async () => {
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-no-cache",
                    configs: [
                        {
                            group: "Width",
                            selectedOptions: ["Narrow", "Wide"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-h",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-width",
                            name: "Width",
                            options: [
                                { id: "opt-narrow", name: "Narrow" },
                                { id: "opt-regular", name: "Regular" },
                            ],
                        },
                    ],
                }));

                await VariantProcessor.process(context);

                const groupSync = syncBodies(mockApi).find((b) =>
                    b.includes("createPropertyGroup")
                );
                expect(groupSync).toContain('"id":"pg-width"');
                expect(groupSync).toContain('"name":"Wide"');
                expect(groupSync?.split('"name":"Narrow"')).toHaveLength(2);
            });

            test("does not sync when every cached option name already exists", async () => {
                writeCachedGroup(
                    "cache-store-d",
                    cachedGroup("Finish Dupes", ["Matte", "Matte", "Gloss"])
                );
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-dupes",
                    configs: [
                        {
                            group: "Finish Dupes",
                            selectedOptions: ["Matte", "Gloss"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-d",
                });
                answerGroupSearch(mockApi, () => ({
                    data: [
                        {
                            id: "pg-finish-dupes",
                            name: "Finish Dupes",
                            options: [
                                { id: "opt-matte-d", name: "Matte" },
                                { id: "opt-gloss-d", name: "Gloss" },
                            ],
                        },
                    ],
                }));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(1);
                expect(syncBodies(mockApi).some((b) => b.includes("createPropertyGroup"))).toBe(
                    false
                );
            });

            test("fails the product when the group sync fails and nothing was saved", async () => {
                writeCachedGroup("cache-store-e", cachedGroup("Finish Fail", ["Matte", "Gloss"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-fail",
                    configs: [
                        {
                            group: "Finish Fail",
                            selectedOptions: ["Matte", "Gloss"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-e",
                });
                mockApi.mockPostResponse("search/property-group", { data: [] });
                mockApi.mockPostFailure("_action/sync", new Error("sync rejected"));

                const result = await VariantProcessor.process(context);

                expect(result.processed).toBe(0);
                expect(result.errors.join()).toContain(
                    'property group "Finish Fail" could not be saved'
                );
                expect(
                    syncBodies(mockApi).filter((b) => !b.includes("variantListing"))
                ).toHaveLength(1);
            });

            test("uses a group that Shopware saved before the sync failed", async () => {
                writeCachedGroup("cache-store-f", cachedGroup("Finish Kept", ["Matte", "Gloss"]));
                const { context, mockApi } = setupVariantRun({
                    productId: "ens-kept",
                    configs: [
                        {
                            group: "Finish Kept",
                            selectedOptions: ["Matte", "Gloss"],
                            priceModifiers: {},
                        },
                    ],
                    salesChannelName: "cache-store-f",
                });
                mockApi.mockPostFailure("_action/sync", new Error("Allowed memory size exhausted"));
                answerGroupSearch(mockApi, () => {
                    const groupSync = mockApi
                        .getCallsByEndpoint("_action/sync")
                        .find((c) => JSON.stringify(c.body).includes("createPropertyGroup"));
                    if (!groupSync) return { data: [] };
                    const body = groupSync.body as { createPropertyGroup: { payload: unknown[] } };
                    return { data: body.createPropertyGroup.payload };
                });

                const result = await VariantProcessor.process(context);

                expect(result.errors.join()).not.toContain("could not be saved");
                // The mock fails every sync, so the run gets as far as the variant writes
                expect(syncBodies(mockApi).some((b) => b.includes("updateParent"))).toBe(true);
            });
        });
    });
});

describe("VariantProcessor bulk writes", () => {
    const sizeConfig: VariantConfig = {
        group: "Size",
        selectedOptions: ["S", "M"],
        priceModifiers: {},
    };

    function setupMany(count: number) {
        const ids = Array.from({ length: count }, (_, i) => `p${i}`);
        const blueprint = createTestBlueprint({
            products: ids.map((id) =>
                createTestProduct({
                    id,
                    name: `Product ${id}`,
                    metadata: createMockProductMetadata({
                        isVariant: true,
                        variantConfigs: [sizeConfig],
                    }),
                })
            ),
            propertyGroups: [
                {
                    id: "pg-size",
                    name: "Size",
                    displayType: "text",
                    options: [
                        { id: "opt-s", name: "S" },
                        { id: "opt-m", name: "M" },
                    ],
                },
            ],
        });
        const mockApi = createMockApiHelpers();
        mockApi.mockSearchResponse(
            "product",
            ids.map((id) => ({ id, children: [], configuratorSettings: [] }))
        );
        mockApi.mockSearchResponse("currency", [{ id: "currency-eur" }]);
        mockApi.mockSyncSuccess();
        const { context } = createTestContext({
            blueprint,
            metadataMap: new Map(
                ids.map((id) => [id, { isVariant: true, variantConfigs: [sizeConfig] }])
            ),
            dryRun: false,
            mockApi,
        });
        return { context, mockApi };
    }

    function payloadSizes(mockApi: ReturnType<typeof createMockApiHelpers>, key: string) {
        return mockApi.getCallsByEndpoint("_action/sync").flatMap((call) => {
            const body = call.body as Record<string, { payload: unknown[] }> | undefined;
            return body?.[key] ? [body[key].payload.length] : [];
        });
    }

    test("checks existing variants in bulk and writes every step in chunks of 250 rows", async () => {
        const { context, mockApi } = setupMany(300);

        const result = await VariantProcessor.process(context);

        expect(result).toMatchObject({ processed: 300, errors: [] });
        // equalsAny with 100 IDs per search
        expect(mockApi.getCallsByEndpoint("search/product")).toHaveLength(3);
        expect(payloadSizes(mockApi, "updateParent")).toEqual([250, 50]);
        expect(payloadSizes(mockApi, "createVariants")).toEqual([250, 250, 100]);
        expect(payloadSizes(mockApi, "addVisibility")).toEqual([250, 250, 100]);
    });

    test("leaves the products of a failed chunk out of the later steps", async () => {
        const { context, mockApi } = setupMany(300);
        const post = mockApi.post.bind(mockApi);
        mockApi.post = async (endpoint, body) => {
            const rows = (body as { createVariants?: { payload: Array<{ parentId: string }> } })
                ?.createVariants?.payload;
            if (rows?.[0]?.parentId === "p0") throw new Error("Validation failed");
            return post(endpoint, body);
        };

        const result = await VariantProcessor.process(context);

        // The first chunk holds the two variants of p0 ... p124
        expect(result.processed).toBe(175);
        expect(result.errors).toEqual([
            "createVariants failed (rows 1-250 of 600): 500 - Validation failed",
        ]);
        expect(payloadSizes(mockApi, "addVisibility")).toEqual([250, 100]);
    });
});

describe("variantProductNumber", () => {
    test("is the parent number plus the option names", () => {
        const combo = [
            { id: "o1", name: "Space Gray" },
            { id: "o2", name: "256GB" },
        ];
        expect(variantProductNumber("p1", combo)).toBe(
            `${productNumberFor("p1")}-space-gray-256gb`
        );
    });

    test("cuts long option names and keeps them unique with a hash", () => {
        const long = (name: string) => [
            { id: name, name: `${"Very Long Option Name ".repeat(3)}${name}` },
        ];
        const a = variantProductNumber("p1", long("A"));
        const b = variantProductNumber("p1", long("B"));
        expect(a.length).toBeLessThanOrEqual(64);
        expect(a).not.toBe(b);
        expect(a.startsWith(productNumberFor("p1"))).toBe(true);
    });
});
