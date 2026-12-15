import { describe, expect, test } from "bun:test";

import type { CostEstimateInput } from "../../../src/blueprint/cost-estimator.js";
import type { ModelSelection, TranslationSource } from "../../../src/types/index.js";

import {
    estimateHydrationCost,
    estimateTranslationCost,
    estimateTranslationSource,
    formatCostEstimate,
    formatTranslationEstimate,
    priceTokenUsage,
} from "../../../src/blueprint/cost-estimator.js";
import { PRICING_AS_OF } from "../../../src/fixtures/model-pricing.js";
import { createTestCategory, createTestProduct } from "../../helpers/blueprint-factory.js";

const OPENAI_SELECTION: ModelSelection = {
    textProvider: "openai",
    textModel: "gpt-6-luna",
    imageProvider: "openai",
    imageModel: "gpt-image-1-mini",
    imageQuality: "low",
};

function createProducts(count: number, branchId: string): ReturnType<typeof createTestProduct>[] {
    return Array.from({ length: count }, (_, i) =>
        createTestProduct({ id: `${branchId}-p${i}`, primaryCategoryId: branchId })
    );
}

function createInput(overrides: Partial<CostEstimateInput> = {}): CostEstimateInput {
    return {
        scope: "full",
        blueprint: {
            categories: [
                createTestCategory({
                    id: "a",
                    hasImage: true,
                    children: [createTestCategory({ id: "a1" })],
                }),
                createTestCategory({ id: "b" }),
            ],
            products: [...createProducts(25, "a"), ...createProducts(5, "b")],
        },
        selection: OPENAI_SELECTION,
        cms: { pages: 8, slots: 20 },
        pendingImages: { cms: 20, product: 60, category: 1, theme: 3, variantColor: 0 },
        hasInspirationColors: false,
        ...overrides,
    };
}

describe("estimateHydrationCost", () => {
    test("counts product batches per branch (ceil per branch, not overall)", () => {
        const estimate = estimateHydrationCost(createInput());
        const products = estimate.text.items.find((i) => i.label === "Products");

        // Branch a: 25 -> 3 batches, branch b: 5 -> 1 batch
        expect(products?.calls).toBe(4);
    });

    test("full scope includes categories, brand colors, products, properties, CMS, prices and brands", () => {
        const labels = estimateHydrationCost(createInput()).text.items.map((i) => i.label);

        expect(labels).toEqual([
            "Categories",
            "Brand colors",
            "Products",
            "Property options",
            "CMS pages",
            "Prices",
            "Packaging",
            "Manufacturers",
        ]);
    });

    test("skips the brand colors call when inspiration provides colors", () => {
        const estimate = estimateHydrationCost(createInput({ hasInspirationColors: true }));

        expect(estimate.text.items.map((i) => i.label)).not.toContain("Brand colors");
    });

    test("categories scope only estimates the category call and no images", () => {
        const estimate = estimateHydrationCost(createInput({ scope: "categories" }));

        expect(estimate.text.items.map((i) => i.label)).toEqual(["Categories"]);
        expect(estimate.text.calls).toBe(1);
        expect(estimate.images.count).toBe(0);
    });

    test("cms scope only counts CMS text and CMS images", () => {
        const estimate = estimateHydrationCost(createInput({ scope: "cms" }));

        expect(estimate.text.items.map((i) => i.label)).toEqual(["CMS pages"]);
        expect(estimate.images.count).toBe(20);
    });

    test("properties scope uses property batches instead of product content", () => {
        const labels = estimateHydrationCost(createInput({ scope: "properties" })).text.items.map(
            (i) => i.label
        );

        expect(labels).toEqual(["Product properties", "Property options"]);
    });

    test("prices images with the per-image list price for model and quality", () => {
        const estimate = estimateHydrationCost(createInput());

        expect(estimate.images.count).toBe(84);
        expect(estimate.images.unitUsd).toBe(0.006);
        expect(estimate.images.usd).toBeCloseTo(84 * 0.006, 6);
    });

    test("uses the higher price for medium quality", () => {
        const estimate = estimateHydrationCost(
            createInput({ selection: { ...OPENAI_SELECTION, imageQuality: "medium" } })
        );

        expect(estimate.images.unitUsd).toBe(0.015);
    });

    test("prices gpt-image-2.6 above 2.5 at medium quality (more output tokens)", () => {
        const priceFor = (imageModel: string): number | null =>
            estimateHydrationCost(
                createInput({
                    selection: { ...OPENAI_SELECTION, imageModel, imageQuality: "medium" },
                })
            ).images.unitUsd;

        expect(priceFor("gpt-image-2.5-flare")).toBe(0.0103);
        expect(priceFor("gpt-image-2.6-flare")).toBe(0.034);
        expect(priceFor("gpt-image-2.6-sunburst")).toBe(0.034);
    });

    test("has no price for the shut down gpt-image-1", () => {
        const estimate = estimateHydrationCost(
            createInput({ selection: { ...OPENAI_SELECTION, imageModel: "gpt-image-1" } })
        );

        expect(estimate.images.unitUsd).toBeNull();
    });

    test("total is the sum of text and image cost", () => {
        const estimate = estimateHydrationCost(createInput());

        expect(estimate.text.usd).not.toBeNull();
        expect(estimate.totalUsd).toBeCloseTo(
            (estimate.text.usd ?? 0) + (estimate.images.usd ?? 0),
            10
        );
    });

    test("scales the category call with the number of categories", () => {
        const small = estimateHydrationCost(createInput({ scope: "categories" }));
        const large = estimateHydrationCost(
            createInput({
                scope: "categories",
                blueprint: {
                    categories: Array.from({ length: 20 }, (_, i) =>
                        createTestCategory({ id: `c${i}` })
                    ),
                    products: [],
                },
            })
        );

        expect(large.text.inputTokens).toBeGreaterThan(small.text.inputTokens);
        expect(large.text.outputTokens).toBeGreaterThan(small.text.outputTokens);
    });

    test("prices dated snapshots like their base model", () => {
        const dated = estimateHydrationCost(
            createInput({
                selection: { ...OPENAI_SELECTION, textModel: "gpt-4.1-2025-04-14" },
            })
        );
        const base = estimateHydrationCost(
            createInput({ selection: { ...OPENAI_SELECTION, textModel: "gpt-4.1" } })
        );

        expect(dated.text.usd).toBe(base.text.usd);
    });

    test("reports unknown cost instead of guessing for models without price data", () => {
        const estimate = estimateHydrationCost(
            createInput({ selection: { ...OPENAI_SELECTION, textModel: "some-future-model" } })
        );

        expect(estimate.text.usd).toBeNull();
        expect(estimate.totalUsd).toBeNull();
        expect(estimate.notes.join(" ")).toContain("some-future-model");
    });

    test("Pollinations text and images are billed in pollen (unknown USD)", () => {
        const estimate = estimateHydrationCost(
            createInput({
                selection: {
                    textProvider: "pollinations",
                    textModel: "openai",
                    imageProvider: "pollinations",
                    imageModel: "flux",
                },
            })
        );

        expect(estimate.images.usd).toBeNull();
        expect(estimate.text.usd).toBeNull();
    });

    test("disabled images produce no image items", () => {
        const estimate = estimateHydrationCost(
            createInput({
                selection: { ...OPENAI_SELECTION, imageProvider: "none", imageModel: undefined },
            })
        );

        expect(estimate.images.count).toBe(0);
        expect(estimate.images.usd).toBe(0);
    });
});

describe("estimateHydrationCost - image unit price", () => {
    const unitPrice = (selection: Partial<ModelSelection>): number | null =>
        estimateHydrationCost(createInput({ selection: { ...OPENAI_SELECTION, ...selection } }))
            .images.unitUsd;

    test("uses the quality tier, defaulting to low", () => {
        expect(unitPrice({ imageQuality: "high" })).toBe(0.052);
        expect(unitPrice({ imageQuality: undefined })).toBe(0.006);
    });

    test("forecasts auto quality as medium", () => {
        expect(unitPrice({ imageQuality: "auto" })).toBe(0.015);
    });

    test("ignores the snapshot date of the model", () => {
        expect(unitPrice({ imageModel: "gpt-image-1-mini-2025-10-06" })).toBe(0.006);
    });

    test("is free without images", () => {
        expect(unitPrice({ imageProvider: "none" })).toBe(0);
    });

    test("is unknown for Pollinations and without an image model", () => {
        expect(unitPrice({ imageProvider: "pollinations" })).toBeNull();
        expect(unitPrice({ imageModel: undefined })).toBeNull();
    });
});

describe("estimateHydrationCost - notes", () => {
    const PRICE_NOTE = `List prices as of ${PRICING_AS_OF}. Actual cost may differ.`;
    const notesFor = (overrides: Partial<CostEstimateInput>): string[] =>
        estimateHydrationCost(createInput(overrides)).notes;
    const pollinations: ModelSelection = {
        ...OPENAI_SELECTION,
        textProvider: "pollinations",
        imageProvider: "pollinations",
    };

    test("lists the full scope notes for OpenAI with known prices", () => {
        expect(notesFor({})).toEqual([
            "Product and category images are counted in full; renamed products regenerate.",
            "Property options calls only happen for properties missing from the cache.",
            PRICE_NOTE,
        ]);
    });

    test("only adds the price date for the categories scope", () => {
        expect(notesFor({ scope: "categories" })).toEqual([PRICE_NOTE]);
    });

    test("adds the property options note in the properties scope", () => {
        expect(notesFor({ scope: "properties" })).toContain(
            "Property options calls only happen for properties missing from the cache."
        );
    });

    test("skips the product image note when no product images are pending", () => {
        const pendingImages = { cms: 0, product: 0, category: 0, theme: 0, variantColor: 0 };
        expect(notesFor({ pendingImages }).join(" ")).not.toContain("counted in full");
    });

    test("notes pollen billing for Pollinations text and images", () => {
        const notes = notesFor({ selection: pollinations });
        expect(notes).toContain(
            "Pollinations text is billed in pollen; check enter.pollinations.ai."
        );
        expect(notes).toContain("Pollinations images are billed in pollen.");
    });

    test("notes an OpenAI image model without price data", () => {
        expect(
            notesFor({ selection: { ...OPENAI_SELECTION, imageModel: "gpt-image-9" } })
        ).toContain('No price data for image model "gpt-image-9".');
    });
});

describe("estimateHydrationCost - text items per scope", () => {
    const labelsFor = (overrides: Partial<CostEstimateInput>): string[] =>
        estimateHydrationCost(createInput(overrides)).text.items.map((i) => i.label);

    test("full scope runs every text step except variant colours", () => {
        expect(labelsFor({})).toEqual([
            "Categories",
            "Brand colors",
            "Products",
            "Property options",
            "CMS pages",
            "Prices",
            "Packaging",
            "Manufacturers",
        ]);
    });

    test("packaging scope makes one call with the simple products as candidates", () => {
        const products = [
            createTestProduct({ id: "s1" }),
            createTestProduct({ id: "s2" }),
            createTestProduct({ id: "v1", metadata: { isVariant: true } }),
        ];
        const estimate = estimateHydrationCost(
            createInput({ scope: "packaging", blueprint: { categories: [], products } })
        );

        expect(estimate.text.items).toEqual([
            { label: "Packaging", calls: 1, inputTokens: 350 + 2 * 15, outputTokens: 60 },
        ]);
        expect(estimate.images.count).toBe(0);
    });

    test("packaging scope caps the candidates at the AI call limit", () => {
        const products = Array.from({ length: 130 }, (_, i) => createTestProduct({ id: `p-${i}` }));
        const estimate = estimateHydrationCost(
            createInput({ scope: "packaging", blueprint: { categories: [], products } })
        );

        expect(estimate.text.items[0]?.inputTokens).toBe(350 + 100 * 15);
    });

    test("packaging scope has no call when the store has enough packed products", () => {
        const packaging = {
            unitShortCode: "pc",
            unitName: "Piece",
            purchaseUnit: 6,
            referenceUnit: 1,
            packUnit: "Pack",
            packUnitPlural: "Packs",
        };
        const products = [
            createTestProduct({ id: "a", metadata: { packaging } }),
            createTestProduct({ id: "b", metadata: { packaging } }),
            createTestProduct({ id: "c" }),
        ];

        expect(labelsFor({ scope: "packaging", blueprint: { categories: [], products } })).toEqual(
            []
        );
        // A full run counts the call anyway: the price pass before it may drop the packs
        expect(labelsFor({ blueprint: { categories: [], products } })).toContain("Packaging");
    });

    test("packaging scope has no item without simple products", () => {
        const products = [createTestProduct({ id: "v", metadata: { isVariant: true } })];
        const estimate = estimateHydrationCost(
            createInput({ scope: "packaging", blueprint: { categories: [], products } })
        );

        expect(estimate.text.items).toEqual([]);
    });

    test("names scope makes one call per 25 duplicate names", () => {
        const products = [
            createTestProduct({ id: "a", name: "Cleaner - 750 ml" }),
            createTestProduct({ id: "b", name: "Cleaner - 750ml" }),
            createTestProduct({ id: "c", name: "Sponge" }),
        ];
        const estimate = estimateHydrationCost(
            createInput({ scope: "names", blueprint: { categories: [], products } })
        );

        expect(estimate.text.items).toEqual([
            { label: "Product names", calls: 1, inputTokens: 1800 + 90, outputTokens: 25 },
        ]);
        expect(estimate.images.count).toBe(0);
    });

    test("manufacturers scope makes one call for the whole store", () => {
        const categories = [createTestCategory({ id: "a" }), createTestCategory({ id: "b" })];
        const estimate = estimateHydrationCost(
            createInput({ scope: "manufacturers", blueprint: { categories, products: [] } })
        );

        expect(estimate.text.items).toEqual([
            { label: "Manufacturers", calls: 1, inputTokens: 300 + 2 * 60, outputTokens: 2 * 30 },
        ]);
        expect(estimate.images.count).toBe(0);
    });

    test("prices scope makes one call per 100 products and no images", () => {
        const products = Array.from({ length: 101 }, (_, i) => createTestProduct({ id: `p-${i}` }));
        const estimate = estimateHydrationCost(
            createInput({ scope: "prices", blueprint: { categories: [], products } })
        );

        expect(estimate.text.items).toEqual([
            {
                label: "Prices",
                calls: 2,
                inputTokens: 250 + 101 * 25,
                outputTokens: 101 * 20,
            },
        ]);
        expect(estimate.images.count).toBe(0);
        expect(estimate.notes.some((n) => n.startsWith("Variants:"))).toBe(false);
    });

    test("variant-images scope has no text calls", () => {
        expect(labelsFor({ scope: "variant-images" })).toEqual([]);
    });

    test("variants scope without variant settings has no text calls", () => {
        expect(labelsFor({ scope: "variants", variants: undefined })).toEqual([]);
    });
});

describe("estimateHydrationCost - variants", () => {
    const settings = { colors: 4, options: 3, maxVariants: 24, share: 0.5 };

    function variantProduct(id: string, colors: string[]): ReturnType<typeof createTestProduct> {
        return createTestProduct({
            id,
            metadata: {
                isVariant: true,
                properties: [],
                variantConfigs: [{ group: "Color", selectedOptions: colors, priceModifiers: {} }],
            },
        });
    }

    test("variants scope counts one call per 25 products missing colours", () => {
        const products = [
            ...Array.from({ length: 30 }, (_, i) => variantProduct(`v${i}`, ["Red"])),
            variantProduct("full", ["Red", "Navy", "Olive", "Sand"]),
        ];
        const estimate = estimateHydrationCost(
            createInput({
                scope: "variants",
                variants: settings,
                blueprint: { categories: [], products },
            })
        );

        expect(estimate.text.items.map((i) => i.label)).toEqual(["Variant colours"]);
        expect(estimate.text.items[0]?.calls).toBe(2);
        expect(estimate.images.count).toBe(0);
    });

    test("variants scope has no AI calls when every product has enough colours", () => {
        const estimate = estimateHydrationCost(
            createInput({
                scope: "variants",
                variants: { ...settings, colors: 2 },
                blueprint: { categories: [], products: [variantProduct("a", ["Red", "Navy"])] },
            })
        );

        expect(estimate.text.items).toHaveLength(0);
    });

    test("full scope notes the variant product count from the share", () => {
        const estimate = estimateHydrationCost(createInput({ variants: settings }));

        expect(estimate.notes).toContain(
            "Variants: 15 variant products (50% variant products, 4 colours, 3 options per other group, max 24 variants)."
        );
    });

    test("categories scope has no variant note", () => {
        const estimate = estimateHydrationCost(
            createInput({ scope: "categories", variants: settings })
        );

        expect(estimate.notes.some((n) => n.startsWith("Variants:"))).toBe(false);
    });
});

describe("estimateHydrationCost - variant colour images", () => {
    const withColors = (overrides: Partial<CostEstimateInput> = {}): CostEstimateInput =>
        createInput({
            pendingImages: { cms: 0, product: 0, category: 0, theme: 0, variantColor: 12 },
            ...overrides,
        });
    const variantItem = (input: CostEstimateInput) =>
        estimateHydrationCost(input).images.items.find((i) => i.label === "Variant colour images");

    test("counts colour images as edits in the full and variant-images scopes", () => {
        expect(variantItem(withColors())).toEqual({
            label: "Variant colour images",
            count: 12,
            edit: true,
        });
        expect(variantItem(withColors({ scope: "variant-images" }))?.count).toBe(12);
        expect(variantItem(withColors({ scope: "variants" }))?.count).toBe(0);
        expect(variantItem(withColors({ scope: "cms" }))?.count).toBe(0);
    });

    test("prices colour images with the edit price", () => {
        const estimate = estimateHydrationCost(withColors({ scope: "variant-images" }));

        expect(estimate.images.count).toBe(12);
        expect(estimate.images.editUnitUsd).not.toBeNull();
        expect(estimate.images.usd).toBeCloseTo(12 * (estimate.images.editUnitUsd ?? NaN), 6);
        expect(estimate.notes).toContain(
            "Variant colour images are priced like new images; edits also pay for the input image."
        );
    });

    test("shows the edit price per image in the formatted estimate", () => {
        const output = formatCostEstimate(
            estimateHydrationCost(withColors({ scope: "variant-images" }))
        ).join("\n");

        expect(output).toContain("Variant colour images");
        expect(output).toContain("(edits x $");
    });

    test("notes the upper bound in the full scope", () => {
        expect(estimateHydrationCost(withColors()).notes).toContain(
            "Variant colour images are an upper bound: not every variant product has colours."
        );
        expect(
            estimateHydrationCost(withColors({ scope: "variant-images" })).notes.some((n) =>
                n.includes("upper bound")
            )
        ).toBe(false);
    });

    test("notes that Pollinations skips colour images", () => {
        const estimate = estimateHydrationCost(
            withColors({
                pendingImages: { cms: 0, product: 0, category: 0, theme: 0, variantColor: 0 },
                selection: {
                    ...OPENAI_SELECTION,
                    imageProvider: "pollinations",
                    imageModel: "flux",
                },
            })
        );

        expect(estimate.notes).toContain(
            "Variant colour images need image editing (OpenAI or local); skipped with Pollinations."
        );
    });
});

describe("priceTokenUsage", () => {
    test("prices actual usage with the model list price", () => {
        const usd = priceTokenUsage(OPENAI_SELECTION, {
            calls: 1,
            inputTokens: 1_000_000,
            outputTokens: 1_000_000,
            reasoningTokens: 0,
        });

        expect(usd).toBeCloseTo(0.1 + 0.5, 10);
    });

    test("local Ollama text costs nothing", () => {
        const usd = priceTokenUsage(
            { textProvider: "ollama", textModel: "gemma4:26b", imageProvider: "none" },
            { calls: 3, inputTokens: 50_000, outputTokens: 9_000, reasoningTokens: 0 }
        );

        expect(usd).toBe(0);
    });

    test("returns null for providers without price data", () => {
        const usd = priceTokenUsage(
            { ...OPENAI_SELECTION, textProvider: "pollinations", textModel: "openai" },
            { calls: 1, inputTokens: 10, outputTokens: 10, reasoningTokens: 0 }
        );

        expect(usd).toBeNull();
    });
});

describe("formatCostEstimate", () => {
    test("renders models, totals and the pricing date", () => {
        const output = formatCostEstimate(estimateHydrationCost(createInput())).join("\n");

        expect(output).toContain("gpt-6-luna");
        expect(output).toContain("gpt-image-1-mini (low quality)");
        expect(output).toContain("Estimated total: $");
        expect(output).toContain("List prices as of");
    });

    test("shows unknown instead of a dollar amount when prices are missing", () => {
        const estimate = estimateHydrationCost(
            createInput({ selection: { ...OPENAI_SELECTION, textModel: "mystery" } })
        );

        expect(formatCostEstimate(estimate).join("\n")).toContain("unknown (no price data)");
    });

    test("Ollama text is $0 with a local note", () => {
        const estimate = estimateHydrationCost(
            createInput({
                selection: {
                    textProvider: "ollama",
                    textModel: "gemma4:26b",
                    imageProvider: "none",
                },
            })
        );

        expect(estimate.text.usd).toBe(0);
        expect(estimate.totalUsd).toBe(0);
        expect(estimate.notes).toContain(
            "Ollama runs locally: text costs $0, time depends on your machine."
        );
    });

    test("local images are $0 with a time note, variant edits included", () => {
        const estimate = estimateHydrationCost(
            createInput({
                selection: {
                    textProvider: "ollama",
                    textModel: "qwen3.6:35b-a3b",
                    imageProvider: "local",
                    imageModel: "flux2-klein-4b",
                },
            })
        );

        expect(estimate.images.usd).toBe(0);
        expect(estimate.totalUsd).toBe(0);
        expect(estimate.notes).toContain(
            "Local images cost $0 and take 15-70 s each on Apple Silicon (one at a time)."
        );
        expect(estimate.notes.join("\n")).not.toContain("priced like new images");
        expect(formatCostEstimate(estimate).join("\n")).toContain("local / flux2-klein-4b");
    });
});

describe("estimateTranslationCost", () => {
    const source: TranslationSource = {
        categories: { A: { name: "A", description: "Category A" } },
        products: Object.fromEntries(
            Array.from({ length: 25 }, (_, i) => [
                `p${i}`,
                { name: `Product ${i}`, description: "x".repeat(400) },
            ])
        ),
        propertyGroups: { Color: { name: "Color", options: ["Red"] } },
        reviews: { p0: [{ title: "Nice", content: "Works well" }] },
        cms: { Page: { "0.0.content": "<p>Hi</p>" } },
        fixtures: { "manufacturer.description": "{name} makes things." },
    };

    test("counts calls per content type and repeats them per locale", () => {
        const estimate = estimateTranslationCost(source, ["de-DE", "fr-FR"], OPENAI_SELECTION);

        // formality + terms + categories + 3 product batches + reviews + 1 CMS page + fixtures
        expect(estimate.locales.map((l) => l.calls)).toEqual([9, 9]);
        expect(estimate.inputTokens).toBe(2 * (estimate.locales[0]?.inputTokens ?? 0));
        expect(estimate.outputTokens).toBeGreaterThan(0);
        expect(estimate.usd).toBeGreaterThan(0);
    });

    test("unpriced models report unknown cost", () => {
        const estimate = estimateTranslationCost(source, ["de-DE"], {
            ...OPENAI_SELECTION,
            textModel: "some-future-model",
        });
        expect(estimate.usd).toBeNull();
    });

    test("formatTranslationEstimate prints one line per locale plus a total", () => {
        const lines = formatTranslationEstimate(
            estimateTranslationCost(source, ["de-DE"], OPENAI_SELECTION)
        );
        expect(lines[0]).toContain("Translation forecast");
        expect(lines.some((l) => l.includes("de-DE"))).toBe(true);
        expect(lines.at(-1)).toContain("Total");
        expect(
            formatTranslationEstimate(estimateTranslationCost(source, [], OPENAI_SELECTION))
        ).toEqual([]);
    });
});

describe("estimateTranslationSource", () => {
    test("builds typical texts for an unhydrated blueprint", () => {
        const products = createProducts(10, "cat-1");
        const source = estimateTranslationSource(
            {
                categories: [createTestCategory({ children: [createTestCategory({ id: "c2" })] })],
                products,
            },
            { cms: {}, fixtures: {}, reviews: {} }
        );

        expect(Object.keys(source.products)).toHaveLength(10);
        expect(Object.keys(source.categories)).toHaveLength(2);
        expect(source.products["cat-1-p0"]?.description.length).toBe(800);
        expect(source.propertyGroups.terms?.options).toHaveLength(7);
    });
});
