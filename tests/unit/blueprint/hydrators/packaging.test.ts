import { describe, expect, test } from "bun:test";

import type { BlueprintProduct, ProductPackaging } from "../../../../src/types/index.js";

import {
    applyPackAnswer,
    countPackedProducts,
    hydratePackaging,
    MIN_PACKED_PRODUCTS,
    PACKAGING_CANDIDATE_LIMIT,
    rollPrice,
} from "../../../../src/blueprint/hydrators/index.js";
import { packagingFromLabel, stripJsonFence } from "../../../../src/blueprint/hydrators/prices.js";
import { createTestCategory, createTestProduct } from "../../../helpers/blueprint-factory.js";
import { MockTextProvider } from "../../../mocks/index.js";

const STORE = { name: "test-store", description: "Test store" };

const PACK: ProductPackaging = {
    unitShortCode: "pc",
    unitName: "Piece",
    purchaseUnit: 6,
    referenceUnit: 1,
    packUnit: "Pack",
    packUnitPlural: "Packs",
};

function packed(id: string): BlueprintProduct {
    return createTestProduct({ id, name: `Packed ${id}`, metadata: { packaging: { ...PACK } } });
}

function promptOf(provider: MockTextProvider): string {
    return (
        provider
            .getCalls()[0]
            ?.messages.map((m) => m.content)
            .join("\n") ?? ""
    );
}

describe("packagingFromLabel", () => {
    test("maps a pack label to its packaging option with the unit name", () => {
        expect(packagingFromLabel("Pair (2 Piece)")).toEqual({
            unitShortCode: "pc",
            unitName: "Piece",
            purchaseUnit: 2,
            referenceUnit: 1,
            packUnit: "Pair",
            packUnitPlural: "Pairs",
        });
    });

    test("ignores case and surrounding spaces", () => {
        expect(packagingFromLabel("  box ")?.purchaseUnit).toBe(12);
    });

    test("returns undefined for unknown and empty labels", () => {
        expect(packagingFromLabel("Crate")).toBeUndefined();
        expect(packagingFromLabel("   ")).toBeUndefined();
    });
});

describe("stripJsonFence", () => {
    test("removes a json code fence", () => {
        expect(stripJsonFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    });

    test("removes a plain code fence and keeps unfenced text", () => {
        expect(stripJsonFence('```\n{"a":1}```')).toBe('{"a":1}');
        expect(stripJsonFence('  {"a":1}  ')).toBe('{"a":1}');
    });
});

describe("countPackedProducts", () => {
    test("counts simple products with a pack, not variant parents", () => {
        const products = [
            packed("a"),
            createTestProduct({ id: "b" }),
            createTestProduct({ id: "c", metadata: { isVariant: true, packaging: { ...PACK } } }),
        ];

        expect(countPackedProducts(products)).toBe(1);
    });
});

describe("applyPackAnswer", () => {
    test("sets the pack and rolls a price for the whole pack", () => {
        const product = createTestProduct({ id: "a", price: 3 });

        const result = applyPackAnswer(product, { pack: "Set (3 Piece)", min: 12, max: 20 });

        expect(result?.metadata.packaging?.packUnit).toBe("Set");
        expect(result?.price).toBe(rollPrice("a", { min: 12, max: 20 }));
        // The input product is not mutated
        expect(product.metadata.packaging).toBeUndefined();
        expect(product.price).toBe(3);
    });

    test("returns null for an unknown pack or an invalid range", () => {
        const product = createTestProduct({ id: "a" });

        expect(applyPackAnswer(product, { pack: "Crate", min: 12, max: 20 })).toBeNull();
        expect(applyPackAnswer(product, { pack: "Pack", min: 0, max: 20 })).toBeNull();
    });
});

describe("hydratePackaging", () => {
    const leaf = createTestCategory({ id: "leaf", name: "Socks", level: 2 });
    const top = createTestCategory({ id: "top", name: "Clothing", children: [leaf] });

    test("makes no AI call when the store has enough packed products", async () => {
        const provider = new MockTextProvider();
        const products = [
            ...Array.from({ length: MIN_PACKED_PRODUCTS }, (_, i) => packed(`p${i}`)),
            createTestProduct({ id: "x" }),
        ];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(provider.callCount).toBe(0);
        expect(result).toEqual({ products, packed: 0, asked: false });
    });

    test("makes no AI call when no simple product is left without a pack", async () => {
        const provider = new MockTextProvider();
        const products = [createTestProduct({ id: "v", metadata: { isVariant: true } })];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(provider.callCount).toBe(0);
        expect(result.asked).toBe(false);
    });

    test("gives the chosen products a pack and a pack price", async () => {
        const provider = new MockTextProvider();
        provider.setResponse("ProductPacks", {
            packs: [{ index: 2, pack: "Pair (2 Piece)", min: 12, max: 20 }],
        });
        const variant = createTestProduct({
            id: "v",
            name: "Jacket",
            metadata: { isVariant: true },
        });
        const shirt = createTestProduct({ id: "a", name: "Shirt", price: 30 });
        const socks = createTestProduct({
            id: "b",
            name: "Wool Socks",
            price: 5,
            categoryIds: ["top", "leaf"],
        });

        const result = await hydratePackaging(
            provider,
            { categories: [top], products: [variant, shirt, socks] },
            STORE
        );

        expect(result.asked).toBe(true);
        expect(result.packed).toBe(1);
        expect(result.products.map((p) => p.id)).toEqual(["v", "a", "b"]);
        expect(result.products[1]).toBe(shirt);
        expect(result.products[2]?.metadata.packaging?.packUnit).toBe("Pair");
        expect(result.products[2]?.price).toBe(rollPrice("b", { min: 12, max: 20 }));

        const prompt = promptOf(provider);
        expect(prompt).toContain('Store: "test-store"');
        expect(prompt).toContain(`Pick up to ${MIN_PACKED_PRODUCTS} products`);
        // Variant parents are not offered; indexes count the candidates only
        expect(prompt).not.toContain("Jacket");
        expect(prompt).toContain("1. Shirt");
        expect(prompt).toContain("2. Wool Socks | category: Socks");
        expect(prompt).toContain("Pair (2 Piece), Set (3 Piece)");
    });

    test("asks only for the packs still missing", async () => {
        const provider = new MockTextProvider();
        provider.setResponse("ProductPacks", { packs: [] });
        const products = [packed("p"), createTestProduct({ id: "a" })];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(promptOf(provider)).toContain(`Pick up to ${MIN_PACKED_PRODUCTS - 1} products`);
        expect(result).toEqual({ products, packed: 0, asked: true });
    });

    test("ignores unknown labels, out-of-range indexes and repeated products", async () => {
        const provider = new MockTextProvider();
        provider.setResponse("ProductPacks", {
            packs: [
                { index: 1, pack: "Crate", min: 10, max: 20 },
                { index: 0, pack: "Pack", min: 10, max: 20 },
                { index: 9, pack: "Pack", min: 10, max: 20 },
                { index: 2, pack: "Box", min: 30, max: 40 },
                { index: 2, pack: "Pair", min: 5, max: 8 },
                { index: 3, pack: "Set", min: 0, max: 8 },
            ],
        });
        const products = [
            createTestProduct({ id: "a", price: 1 }),
            createTestProduct({ id: "b", price: 2 }),
            createTestProduct({ id: "c", price: 3 }),
        ];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(result.packed).toBe(1);
        expect(result.products.map((p) => p.metadata.packaging?.packUnit)).toEqual([
            undefined,
            "Box",
            undefined,
        ]);
        expect(result.products.map((p) => p.price)).toEqual([
            1,
            rollPrice("b", { min: 30, max: 40 }),
            3,
        ]);
    });

    test("keeps the products when the AI answer is not usable", async () => {
        const provider = new MockTextProvider();
        provider.setRawResponse("ProductPacks", "not json");
        const products = [createTestProduct({ id: "a", price: 7 })];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(provider.callCount).toBe(1);
        expect(result).toEqual({ products, packed: 0, asked: true });
    });

    test("accepts an answer in a code fence", async () => {
        const provider = new MockTextProvider();
        provider.setRawResponse(
            "ProductPacks",
            '```json\n{"packs":[{"index":1,"pack":"Pack","min":10,"max":15}]}\n```'
        );
        const products = [createTestProduct({ id: "a" })];

        const result = await hydratePackaging(provider, { categories: [], products }, STORE);

        expect(result.products[0]?.metadata.packaging?.packUnit).toBe("Pack");
    });

    test(`offers at most ${PACKAGING_CANDIDATE_LIMIT} candidates`, async () => {
        const provider = new MockTextProvider();
        provider.setResponse("ProductPacks", { packs: [] });
        const products = Array.from({ length: PACKAGING_CANDIDATE_LIMIT + 5 }, (_, i) =>
            createTestProduct({ id: `p${i}`, name: `Item ${i}` })
        );

        await hydratePackaging(provider, { categories: [], products }, STORE);

        const prompt = promptOf(provider);
        expect(prompt).toContain(
            `${PACKAGING_CANDIDATE_LIMIT}. Item ${PACKAGING_CANDIDATE_LIMIT - 1}`
        );
        expect(prompt).not.toContain(`${PACKAGING_CANDIDATE_LIMIT + 1}. Item`);
    });
});
