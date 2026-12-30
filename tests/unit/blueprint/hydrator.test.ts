/**
 * Unit tests for BlueprintHydrator
 *
 * Uses mock providers to test hydration logic without real AI calls.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";

import type {
    Blueprint,
    BlueprintCategory,
    BlueprintProduct,
    ChatMessage,
    HydratedBlueprint,
    TextProvider,
} from "../../../src/types/index.js";

import { BlueprintHydrator } from "../../../src/blueprint/hydrator.js";
import { createTestProduct } from "../../helpers/blueprint-factory.js";
import { MockTextProvider as SchemaTextProvider } from "../../mocks/index.js";

// Test cache directory
const TEST_CACHE_DIR = "./test-generated-hydrator";

// =============================================================================
// Mock Text Provider
// =============================================================================

/**
 * Mock TextProvider that returns predefined responses based on prompt content
 */
class MockTextProvider implements TextProvider {
    readonly name = "mock";
    readonly isSequential = false;
    readonly maxConcurrency = 10;
    readonly tokenLimit = 100000;

    private callCount = 0;

    async generateCompletion(messages: ChatMessage[]): Promise<string> {
        this.callCount++;
        const userMessage = messages.find((m) => m.role === "user")?.content || "";

        // Category hydration response - matches both "Generate creative, SEO-friendly" and general category prompts
        if (
            userMessage.includes("categories") &&
            (userMessage.includes("SEO-friendly") || userMessage.includes("Generate names"))
        ) {
            return JSON.stringify({
                salesChannelDescription: "Your one-stop shop for quality furniture",
                categories: [
                    {
                        id: "cat1",
                        name: "Living Room Furniture",
                        description: "Comfortable furniture for your living space",
                        imageDescription: "Modern living room with elegant furniture",
                    },
                    {
                        id: "cat2",
                        name: "Bedroom Furniture",
                        description: "Cozy furniture for restful nights",
                        imageDescription: "Peaceful bedroom setting",
                    },
                    {
                        id: "cat1-1",
                        name: "Sofas",
                        description: "Comfortable sofas for lounging",
                        imageDescription: null,
                    },
                    {
                        id: "cat2-1",
                        name: "Beds",
                        description: "Quality beds for better sleep",
                        imageDescription: null,
                    },
                ],
            });
        }

        // Product hydration response
        if (
            userMessage.includes("Generate product content") ||
            userMessage.includes("Products to fill")
        ) {
            return JSON.stringify({
                products: [
                    {
                        id: "prod1",
                        name: "Oak Coffee Table - Natural Finish",
                        description: "<p>Beautiful oak coffee table with natural finish.</p>",
                        properties: [
                            { group: "Material", value: "Oak" },
                            { group: "Color", value: "Natural" },
                        ],
                        manufacturerName: "Nordic Furniture Co",
                        imageDescriptions: [
                            { view: "front", prompt: "Oak coffee table front view" },
                        ],
                        suggestedVariantGroups: null,
                        variantColors: null,
                        assignedCategories: ["Sofas"],
                    },
                    {
                        id: "prod2",
                        name: "Velvet Sofa - Gray - 3 Seater",
                        description: "<p>Luxurious velvet sofa in elegant gray.</p>",
                        properties: [
                            { group: "Material", value: "Velvet" },
                            { group: "Color", value: "Gray" },
                            { group: "Size", value: "3 Seater" },
                        ],
                        manufacturerName: "Nordic Furniture Co",
                        imageDescriptions: [
                            { view: "front", prompt: "Gray velvet sofa front view" },
                            { view: "lifestyle", prompt: "Gray velvet sofa in living room" },
                        ],
                        suggestedVariantGroups: null,
                        variantColors: null,
                        assignedCategories: ["Sofas"],
                    },
                ],
            });
        }

        // Brand colors hydration response
        if (userMessage.includes("Generate brand colors")) {
            return JSON.stringify({
                primary: "#4A90D9",
                secondary: "#7AB8F5",
            });
        }

        // Properties-only hydration response
        if (userMessage.includes("Generate properties for existing products")) {
            return JSON.stringify({
                products: [
                    {
                        id: "prod1",
                        properties: [
                            { group: "Material", value: "Oak" },
                            { group: "Style", value: "Modern" },
                        ],
                        suggestedVariantGroups: null,
                        variantColors: null,
                    },
                    {
                        id: "prod2",
                        properties: [
                            { group: "Material", value: "Velvet" },
                            { group: "Color", value: "Gray" },
                        ],
                        suggestedVariantGroups: ["Color"],
                        variantColors: null,
                    },
                ],
            });
        }

        // Default response for unknown prompts - log for debugging
        console.log("[MockTextProvider] Unknown prompt:", userMessage.slice(0, 200));
        return JSON.stringify({ error: "Unknown prompt type" });
    }

    getCallCount(): number {
        return this.callCount;
    }

    resetCallCount(): void {
        this.callCount = 0;
    }
}

/**
 * TextProvider that succeeds for categories/brand colors but throws for products.
 * Used to test the total product hydration failure path.
 */
class FailingProductProvider implements TextProvider {
    readonly name = "failing-products";
    readonly isSequential = false;
    readonly maxConcurrency = 10;
    readonly tokenLimit = 100000;

    async generateCompletion(messages: ChatMessage[]): Promise<string> {
        const userMessage = messages.find((m) => m.role === "user")?.content || "";

        if (
            userMessage.includes("categories") &&
            (userMessage.includes("SEO-friendly") || userMessage.includes("Generate names"))
        ) {
            return JSON.stringify({
                salesChannelDescription: "Your one-stop shop for quality furniture",
                categories: [
                    {
                        id: "cat1",
                        name: "Living Room Furniture",
                        description: "Comfortable furniture for your living space",
                        imageDescription: "Modern living room with elegant furniture",
                    },
                    {
                        id: "cat2",
                        name: "Bedroom Furniture",
                        description: "Cozy furniture for restful nights",
                        imageDescription: "Peaceful bedroom setting",
                    },
                    {
                        id: "cat1-1",
                        name: "Sofas",
                        description: "Comfortable sofas for lounging",
                        imageDescription: null,
                    },
                    {
                        id: "cat2-1",
                        name: "Beds",
                        description: "Quality beds for better sleep",
                        imageDescription: null,
                    },
                ],
            });
        }

        if (userMessage.includes("Generate brand colors")) {
            return JSON.stringify({ primary: "#4A90D9", secondary: "#7AB8F5" });
        }

        throw new Error("Simulated API credit exhaustion");
    }
}

// =============================================================================
// Test Fixtures
// =============================================================================

function createTestBlueprint(): Blueprint {
    return {
        version: "1.0",
        salesChannel: {
            name: "test-furniture",
            description: "A test furniture store",
        },
        categories: [
            {
                id: "cat1",
                name: "Category 1",
                description: "",
                level: 1,
                hasImage: true,
                children: [
                    {
                        id: "cat1-1",
                        name: "Category 1.1",
                        description: "",
                        level: 2,
                        hasImage: false,
                        parentId: "cat1",
                        children: [],
                    },
                ],
            },
            {
                id: "cat2",
                name: "Category 2",
                description: "",
                level: 1,
                hasImage: true,
                children: [
                    {
                        id: "cat2-1",
                        name: "Category 2.1",
                        description: "",
                        level: 2,
                        hasImage: false,
                        parentId: "cat2",
                        children: [],
                    },
                ],
            },
        ],
        products: [
            {
                id: "prod1",
                name: "Product 1",
                description: "",
                price: 99.99,
                stock: 50,
                primaryCategoryId: "cat1",
                categoryIds: ["cat1", "cat1-1"],
                metadata: {
                    imageCount: 1,
                    imageDescriptions: [{ view: "front", prompt: "" }],
                    isVariant: false,
                    properties: [],
                    reviewCount: 3,
                    hasSalesPrice: false,
                    hasTieredPricing: false,
                    isTopseller: false,
                    isNew: false,
                    isShippingFree: false,
                    weight: 1.0,
                    width: 100,
                    height: 100,
                    length: 100,
                    ean: "1234567890128",
                    manufacturerNumber: "MPN-TEST0001",
                },
            },
            {
                id: "prod2",
                name: "Product 2",
                description: "",
                price: 199.99,
                stock: 25,
                primaryCategoryId: "cat1",
                categoryIds: ["cat1", "cat1-1"],
                metadata: {
                    imageCount: 2,
                    imageDescriptions: [
                        { view: "front", prompt: "" },
                        { view: "lifestyle", prompt: "" },
                    ],
                    isVariant: true,
                    properties: [],
                    reviewCount: 5,
                    hasSalesPrice: false,
                    hasTieredPricing: false,
                    isTopseller: false,
                    isNew: false,
                    isShippingFree: false,
                    weight: 1.0,
                    width: 100,
                    height: 100,
                    length: 100,
                    ean: "1234567890128",
                    manufacturerNumber: "MPN-TEST0001",
                },
            },
        ],
        createdAt: new Date().toISOString(),
    };
}

function createTestHydratedBlueprint(): HydratedBlueprint {
    return {
        version: "1.0",
        salesChannel: {
            name: "test-furniture",
            description: "A hydrated furniture store",
        },
        categories: [
            {
                id: "cat1",
                name: "Living Room",
                description: "Living room furniture",
                level: 1,
                hasImage: true,
                imageDescription: "Living room banner",
                children: [
                    {
                        id: "cat1-1",
                        name: "Sofas",
                        description: "Comfortable sofas",
                        level: 2,
                        hasImage: false,
                        parentId: "cat1",
                        children: [],
                    },
                ],
            },
            {
                id: "cat2",
                name: "Bedroom",
                description: "Bedroom furniture",
                level: 1,
                hasImage: true,
                imageDescription: "Bedroom banner",
                children: [
                    {
                        id: "cat2-1",
                        name: "Beds",
                        description: "Quality beds",
                        level: 2,
                        hasImage: false,
                        parentId: "cat2",
                        children: [],
                    },
                ],
            },
        ],
        products: [
            {
                id: "prod1",
                name: "Oak Coffee Table - Natural",
                description: "<p>A beautiful oak coffee table</p>",
                price: 99.99,
                stock: 50,
                primaryCategoryId: "cat1",
                categoryIds: ["cat1", "cat1-1"],
                metadata: {
                    imageCount: 1,
                    imageDescriptions: [{ view: "front", prompt: "Oak coffee table front view" }],
                    isVariant: false,
                    properties: [
                        { group: "Material", value: "Oak" },
                        { group: "Color", value: "Natural" },
                    ],
                    manufacturerName: "Nordic Furniture Co",
                    reviewCount: 3,
                    hasSalesPrice: false,
                    hasTieredPricing: false,
                    baseImagePrompt: "Oak Coffee Table - Natural, Oak construction",
                    isTopseller: false,
                    isNew: false,
                    isShippingFree: false,
                    weight: 1.0,
                    width: 100,
                    height: 100,
                    length: 100,
                    ean: "1234567890128",
                    manufacturerNumber: "MPN-TEST0001",
                },
            },
            {
                id: "prod2",
                name: "Velvet Sofa - Gray",
                description: "<p>Luxurious velvet sofa</p>",
                price: 199.99,
                stock: 25,
                primaryCategoryId: "cat1",
                categoryIds: ["cat1", "cat1-1"],
                metadata: {
                    imageCount: 2,
                    imageDescriptions: [
                        { view: "front", prompt: "Gray velvet sofa front" },
                        { view: "lifestyle", prompt: "Gray velvet sofa in room" },
                    ],
                    isVariant: true,
                    properties: [
                        { group: "Material", value: "Velvet" },
                        { group: "Color", value: "Gray" },
                    ],
                    manufacturerName: "Nordic Furniture Co",
                    reviewCount: 5,
                    hasSalesPrice: false,
                    hasTieredPricing: false,
                    baseImagePrompt: "Velvet Sofa - Gray, Velvet construction",
                    isTopseller: false,
                    isNew: false,
                    isShippingFree: false,
                    weight: 1.0,
                    width: 100,
                    height: 100,
                    length: 100,
                    ean: "1234567890128",
                    manufacturerNumber: "MPN-TEST0001",
                },
            },
        ],
        propertyGroups: [
            {
                id: "prop-group-material",
                name: "Material",
                displayType: "text",
                options: [
                    { id: "prop-option-oak", name: "Oak" },
                    { id: "prop-option-velvet", name: "Velvet" },
                ],
            },
            {
                id: "prop-group-color",
                name: "Color",
                displayType: "color",
                options: [
                    { id: "prop-option-natural", name: "Natural", colorHexCode: "#D2B48C" },
                    { id: "prop-option-gray", name: "Gray", colorHexCode: "#808080" },
                ],
            },
        ],
        createdAt: new Date().toISOString(),
        hydratedAt: new Date().toISOString(),
    };
}

// =============================================================================
// Tests
// =============================================================================

describe("BlueprintHydrator", () => {
    let mockProvider: MockTextProvider;
    let hydrator: BlueprintHydrator;

    beforeEach(() => {
        mockProvider = new MockTextProvider();
        hydrator = new BlueprintHydrator(mockProvider, TEST_CACHE_DIR);

        // Clean up test cache
        if (fs.existsSync(TEST_CACHE_DIR)) {
            fs.rmSync(TEST_CACHE_DIR, { recursive: true });
        }
    });

    afterEach(() => {
        // Clean up test cache
        if (fs.existsSync(TEST_CACHE_DIR)) {
            fs.rmSync(TEST_CACHE_DIR, { recursive: true });
        }
    });

    describe("hydrate", () => {
        test("hydrates blueprint with AI-generated content", async () => {
            const blueprint = createTestBlueprint();
            const result = await hydrator.hydrate(blueprint);

            // Should have hydrated categories
            expect(result.categories.length).toBe(2);
            expect(result.categories[0]?.name).toBe("Living Room Furniture");
            expect(result.categories[0]?.description).toContain("living");

            // Should have hydrated products
            expect(result.products.length).toBe(2);
            expect(result.products[0]?.name).toBe("Oak Coffee Table - Natural Finish");
            expect(result.products[0]?.metadata.properties.length).toBeGreaterThan(0);

            // Should have hydratedAt timestamp
            expect(result.hydratedAt).toBeDefined();

            // Should have brand colors
            expect(result.brandColors).toBeDefined();
            expect(result.brandColors?.primary).toBe("#4A90D9");
            expect(result.brandColors?.secondary).toBe("#7AB8F5");
        });

        test("throws when all product hydration branches fail", async () => {
            const failingProvider = new FailingProductProvider();
            const failingHydrator = new BlueprintHydrator(failingProvider, TEST_CACHE_DIR);
            const blueprint = createTestBlueprint();

            await expect(failingHydrator.hydrate(blueprint)).rejects.toThrow(
                /all.*branches failed/i
            );
        });

        test("makes AI calls for categories, products, and brand colors", async () => {
            const blueprint = createTestBlueprint();
            mockProvider.resetCallCount();

            await hydrator.hydrate(blueprint);

            // Should have made at least 3 calls: categories + products + brand colors
            expect(mockProvider.getCallCount()).toBeGreaterThanOrEqual(3);
        });
    });

    describe("hydrateCategoriesOnly", () => {
        test("updates only categories, preserves products", async () => {
            const existingBlueprint = createTestHydratedBlueprint();
            const originalProducts = JSON.parse(JSON.stringify(existingBlueprint.products));

            const result = await hydrator.hydrateCategoriesOnly(existingBlueprint);

            // Categories should be updated
            expect(result.categories[0]?.name).toBe("Living Room Furniture");
            expect(result.categories[0]?.description).toContain("living");

            // Products should be preserved exactly
            expect(result.products).toEqual(originalProducts);

            // Property groups should be preserved
            expect(result.propertyGroups).toEqual(existingBlueprint.propertyGroups);

            // Should have hydratedAt timestamp (may be same if test runs fast)
            expect(result.hydratedAt).toBeDefined();
        });

        test("preserves product names for image stability", async () => {
            const existingBlueprint = createTestHydratedBlueprint();

            const result = await hydrator.hydrateCategoriesOnly(existingBlueprint);

            // Product names should be identical
            for (let i = 0; i < existingBlueprint.products.length; i++) {
                expect(result.products[i]?.name).toBe(existingBlueprint.products[i]?.name);
                expect(result.products[i]?.metadata.baseImagePrompt).toBe(
                    existingBlueprint.products[i]?.metadata.baseImagePrompt
                );
            }
        });

        test("only makes category AI call, not product calls", async () => {
            const existingBlueprint = createTestHydratedBlueprint();
            mockProvider.resetCallCount();

            await hydrator.hydrateCategoriesOnly(existingBlueprint);

            // Should only make 1 call for categories
            expect(mockProvider.getCallCount()).toBe(1);
        });
    });

    describe("hydratePropertiesOnly", () => {
        test("updates only properties, preserves product names", async () => {
            const existingBlueprint = createTestHydratedBlueprint();
            const originalNames = existingBlueprint.products.map((p) => p.name);
            const originalDescriptions = existingBlueprint.products.map((p) => p.description);
            const originalImagePrompts = existingBlueprint.products.map(
                (p) => p.metadata.baseImagePrompt
            );

            const result = await hydrator.hydratePropertiesOnly(existingBlueprint);

            // Product names should be preserved
            for (let i = 0; i < result.products.length; i++) {
                expect(result.products[i]?.name).toBe(originalNames[i]);
            }

            // Product descriptions should be preserved
            for (let i = 0; i < result.products.length; i++) {
                expect(result.products[i]?.description).toBe(originalDescriptions[i]);
            }

            // Base image prompts should be preserved
            for (let i = 0; i < result.products.length; i++) {
                expect(result.products[i]?.metadata.baseImagePrompt).toBe(originalImagePrompts[i]);
            }

            // Properties should be updated
            expect(result.products[0]?.metadata.properties).toBeDefined();
            expect(result.products[0]?.metadata.properties.length).toBeGreaterThan(0);
        });

        test("applies the AI properties and resolves variants of variant products", async () => {
            const result = await hydrator.hydratePropertiesOnly(createTestHydratedBlueprint());
            const [prod1, prod2] = result.products;

            expect(prod1?.metadata.properties).toEqual([
                { group: "Material", value: "Oak" },
                { group: "Style", value: "Modern" },
            ]);
            expect(prod1?.metadata.variantConfigs).toBeUndefined();
            expect(prod2?.metadata.properties).toEqual([
                { group: "Material", value: "Velvet" },
                { group: "Color", value: "Gray" },
            ]);
            expect(prod2?.metadata.variantConfigs?.map((c) => c.group)).toEqual(["Color"]);
            expect(prod2?.metadata.variantConfigs?.[0]?.selectedOptions[0]).toBe("Gray");
        });

        test("keeps existing variant configs without new suggestions", async () => {
            const blueprint = createTestHydratedBlueprint();
            const sizes = [{ group: "Size", selectedOptions: ["S", "M"], priceModifiers: {} }];
            const [prod1, prod2] = blueprint.products;
            if (!prod1 || !prod2) throw new Error("test blueprint has no products");
            prod1.metadata.variantConfigs = sizes;
            prod2.metadata.isVariant = false;
            prod2.metadata.variantConfigs = [];

            const result = await hydrator.hydratePropertiesOnly(blueprint);

            expect(result.products[0]?.metadata.variantConfigs).toEqual(sizes);
            expect(result.products[1]?.metadata.variantConfigs).toBeUndefined();
        });

        test("groups products by branch and keeps products the AI left out", async () => {
            const blueprint = createTestHydratedBlueprint();
            const [prod1, prod2] = blueprint.products;
            if (!prod1 || !prod2) throw new Error("test blueprint has no products");
            const prod3 = { ...prod1, id: "prod3", primaryCategoryId: "cat2" };
            blueprint.products = [prod1, prod3, prod2];

            const result = await hydrator.hydratePropertiesOnly(blueprint);

            expect(result.products.map((p) => p.id)).toEqual(["prod1", "prod2", "prod3"]);
            expect(result.products[2]).toEqual(prod3);
        });

        test("preserves categories unchanged", async () => {
            const existingBlueprint = createTestHydratedBlueprint();
            const originalCategories = JSON.parse(JSON.stringify(existingBlueprint.categories));

            const result = await hydrator.hydratePropertiesOnly(existingBlueprint);

            // Categories should be identical
            expect(result.categories).toEqual(originalCategories);
        });

        test("sets hydratedAt timestamp", async () => {
            const existingBlueprint = createTestHydratedBlueprint();

            const result = await hydrator.hydratePropertiesOnly(existingBlueprint);

            // Should have hydratedAt timestamp
            expect(result.hydratedAt).toBeDefined();
            expect(new Date(result.hydratedAt).getTime()).toBeGreaterThan(0);
        });
    });

    describe("findPlaceholderCategories", () => {
        test("finds categories with placeholder names", () => {
            // Use actual placeholder patterns: "Top Category 1", "Category L1-1", etc.
            const categories: BlueprintCategory[] = [
                {
                    id: "1",
                    name: "Top Category 1", // Placeholder pattern
                    description: "Real description",
                    level: 1,
                    hasImage: false,
                    children: [
                        {
                            id: "1-1",
                            name: "Category L1-1", // Placeholder pattern
                            description: "",
                            level: 2,
                            hasImage: false,
                            parentId: "1",
                            children: [],
                        },
                    ],
                },
                {
                    id: "2",
                    name: "Living Room Furniture", // Real name
                    description: "Another description",
                    level: 1,
                    hasImage: false,
                    children: [],
                },
            ];

            const placeholders = hydrator.findPlaceholderCategories(categories);

            expect(placeholders.length).toBe(2);
            expect(placeholders.map((p) => p.id)).toContain("1");
            expect(placeholders.map((p) => p.id)).toContain("1-1");
        });

        test("returns empty array when no placeholders", () => {
            const categories: BlueprintCategory[] = [
                {
                    id: "1",
                    name: "Living Room",
                    description: "Real description",
                    level: 1,
                    hasImage: false,
                    children: [],
                },
            ];

            const placeholders = hydrator.findPlaceholderCategories(categories);
            expect(placeholders.length).toBe(0);
        });
    });

    describe("findPlaceholderProducts", () => {
        test("finds products with placeholder names", () => {
            // Use actual placeholder pattern: "Product 1", "Product 2", etc.
            const products: BlueprintProduct[] = [
                {
                    id: "1",
                    name: "Product 1", // Placeholder pattern
                    description: "",
                    price: 10,
                    stock: 10,
                    primaryCategoryId: "",
                    categoryIds: [],
                    metadata: {
                        imageCount: 1,
                        imageDescriptions: [],
                        isVariant: false,
                        properties: [],
                        reviewCount: 0,
                        hasSalesPrice: false,
                        hasTieredPricing: false,
                        isTopseller: false,
                        isNew: false,
                        isShippingFree: false,
                        weight: 1.0,
                        width: 100,
                        height: 100,
                        length: 100,
                        ean: "1234567890128",
                        manufacturerNumber: "MPN-TEST0001",
                    },
                },
                {
                    id: "2",
                    name: "Oak Table - Natural", // Real name
                    description: "",
                    price: 20,
                    stock: 20,
                    primaryCategoryId: "",
                    categoryIds: [],
                    metadata: {
                        imageCount: 1,
                        imageDescriptions: [],
                        isVariant: false,
                        properties: [],
                        reviewCount: 0,
                        hasSalesPrice: false,
                        hasTieredPricing: false,
                        isTopseller: false,
                        isNew: false,
                        isShippingFree: false,
                        weight: 1.0,
                        width: 100,
                        height: 100,
                        length: 100,
                        ean: "1234567890128",
                        manufacturerNumber: "MPN-TEST0001",
                    },
                },
            ];

            const placeholders = hydrator.findPlaceholderProducts(products);

            expect(placeholders.length).toBe(1);
            expect(placeholders[0]?.id).toBe("1");
        });

        test("returns empty array when no placeholders", () => {
            const products: BlueprintProduct[] = [
                {
                    id: "1",
                    name: "Oak Chair - Walnut Finish",
                    description: "",
                    price: 10,
                    stock: 10,
                    primaryCategoryId: "",
                    categoryIds: [],
                    metadata: {
                        imageCount: 1,
                        imageDescriptions: [],
                        isVariant: false,
                        properties: [],
                        reviewCount: 0,
                        hasSalesPrice: false,
                        hasTieredPricing: false,
                        isTopseller: false,
                        isNew: false,
                        isShippingFree: false,
                        weight: 1.0,
                        width: 100,
                        height: 100,
                        length: 100,
                        ean: "1234567890128",
                        manufacturerNumber: "MPN-TEST0001",
                    },
                },
            ];

            const placeholders = hydrator.findPlaceholderProducts(products);
            expect(placeholders.length).toBe(0);
        });
    });
});

describe("BlueprintHydrator.hydrateVariantsOnly", () => {
    const settings = { colors: 4, options: 2, maxVariants: 24, share: 0.3 };

    class VariantColorProvider implements TextProvider {
        readonly name = "variant-colors";
        readonly isSequential = false;
        readonly maxConcurrency = 1;
        readonly tokenLimit = 100000;
        calls = 0;

        constructor(private readonly fail = false) {}

        async generateCompletion(): Promise<string> {
            this.calls++;
            if (this.fail) throw new Error("no credits");
            return JSON.stringify({
                products: [{ id: "v1", variantColors: ["Red", "Teal", "Plum", "Sand"] }],
            });
        }
    }

    function blueprintWithVariant(colors: string[] = ["Red"]): HydratedBlueprint {
        const base = createTestHydratedBlueprint();
        const [first, ...rest] = base.products;
        if (!first) throw new Error("test blueprint has no products");
        const variant: BlueprintProduct = {
            ...first,
            id: "v1",
            metadata: {
                ...first.metadata,
                isVariant: true,
                defaultColor: "Red",
                variantConfigs: [
                    {
                        group: "Color",
                        selectedOptions: colors,
                        priceModifiers: Object.fromEntries(colors.map((c) => [c, 1])),
                    },
                    {
                        group: "Size",
                        selectedOptions: ["S", "M", "L"],
                        priceModifiers: { S: 1, M: 1, L: 1.1 },
                    },
                ],
            },
        };
        return { ...base, products: [variant, ...rest] };
    }

    afterEach(() => {
        fs.rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
    });

    test("adds the AI colours after the default colour and shrinks the other groups", async () => {
        const provider = new VariantColorProvider();
        const result = await new BlueprintHydrator(provider, TEST_CACHE_DIR).hydrateVariantsOnly(
            blueprintWithVariant(),
            settings
        );
        const configs = result.products.find((p) => p.id === "v1")?.metadata.variantConfigs;

        expect(provider.calls).toBe(1);
        expect(configs?.[0]?.selectedOptions).toEqual(["Red", "Teal", "Plum", "Sand"]);
        expect(configs?.[1]?.selectedOptions).toEqual(["S", "M"]);
    });

    test("tops up from known colours when the AI call fails", async () => {
        const result = await new BlueprintHydrator(
            new VariantColorProvider(true),
            TEST_CACHE_DIR
        ).hydrateVariantsOnly(blueprintWithVariant(), settings);
        const colors = result.products.find((p) => p.id === "v1")?.metadata.variantConfigs?.[0];

        expect(colors?.selectedOptions[0]).toBe("Red");
        expect(colors?.selectedOptions).toHaveLength(4);
    });

    test("makes no AI call when every product already has enough colours", async () => {
        const provider = new VariantColorProvider();
        const result = await new BlueprintHydrator(provider, TEST_CACHE_DIR).hydrateVariantsOnly(
            blueprintWithVariant(["Red", "Navy"]),
            { ...settings, colors: 2, options: 3 }
        );
        const configs = result.products.find((p) => p.id === "v1")?.metadata.variantConfigs;

        expect(provider.calls).toBe(0);
        expect(configs?.[0]?.selectedOptions).toEqual(["Red", "Navy"]);
        expect(configs?.[1]?.selectedOptions).toEqual(["S", "M", "L"]);
    });
});

describe("BlueprintHydrator.hydratePackagingOnly", () => {
    afterEach(() => {
        fs.rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
    });

    test("packs the products the AI picks and keeps everything else", async () => {
        const provider = new SchemaTextProvider();
        provider.setResponse("ProductPacks", {
            packs: [{ index: 2, pack: "Box (12 Piece)", min: 20, max: 30 }],
        });
        const existing: HydratedBlueprint = {
            ...createTestHydratedBlueprint(),
            hydratedAt: "2020-01-01T00:00:00.000Z",
            products: [
                createTestProduct({ id: "a", name: "Lamp" }),
                createTestProduct({ id: "b", name: "Candles" }),
            ],
        };

        const result = await new BlueprintHydrator(provider, TEST_CACHE_DIR).hydratePackagingOnly(
            existing
        );

        expect(provider.getCalls().map((c) => c.schemaName)).toEqual(["ProductPacks"]);
        expect(provider.getCalls()[0]?.messages[1]?.content).toContain('Store: "test-furniture"');
        expect(result.products.map((p) => p.metadata.packaging?.packUnit)).toEqual([
            undefined,
            "Box",
        ]);
        expect(result.products.map((p) => p.name)).toEqual(["Lamp", "Candles"]);
        expect(result.categories).toEqual(existing.categories);
        expect(result.hydratedAt).not.toBe(existing.hydratedAt);
    });
});
