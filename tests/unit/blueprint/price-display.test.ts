import { describe, expect, test } from "bun:test";

import type {
    BlueprintProduct,
    PriceDisplayRole,
    ProductPackaging,
    VariantConfig,
} from "../../../src/types/index.js";

import {
    applyPriceDisplay,
    defaultSalePriceStyle,
    formatPriceDisplay,
    hasVariantPriceSpread,
} from "../../../src/blueprint/index.js";
import { PRICE_DISPLAY_ROLES } from "../../../src/types/index.js";
import { cloneDeep } from "../../../src/utils/index.js";
import { createTestProduct } from "../../helpers/blueprint-factory.js";

const PACK: ProductPackaging = {
    unitShortCode: "pc",
    unitName: "Piece",
    purchaseUnit: 6,
    referenceUnit: 1,
    packUnit: "Pack",
    packUnitPlural: "Packs",
};

const SPREAD: VariantConfig = {
    group: "Size",
    selectedOptions: ["S", "M", "L"],
    priceModifiers: { S: 0.9, M: 1, L: 1.2 },
};

const FLAT: VariantConfig = {
    group: "Color",
    selectedOptions: ["Red", "Blue"],
    priceModifiers: {},
};

function simple(
    id: string,
    metadata: Parameters<typeof createTestProduct>[0] = {}
): BlueprintProduct {
    return createTestProduct({ id, name: `Product ${id}`, ...metadata });
}

function packedProduct(id: string): BlueprintProduct {
    return createTestProduct({ id, name: `Packed ${id}`, metadata: { packaging: { ...PACK } } });
}

function variantParent(id: string, configs: VariantConfig[]): BlueprintProduct {
    return createTestProduct({
        id,
        name: `Variant ${id}`,
        metadata: { isVariant: true, variantConfigs: configs },
    });
}

/** Store with a candidate for every role */
function fullStore(): BlueprintProduct[] {
    return [
        packedProduct("ref"),
        variantParent("v1", [SPREAD]),
        variantParent("v2", [FLAT, SPREAD]),
        variantParent("v0", [FLAT]),
        ...["s1", "s2", "s3", "s4", "s5"].map((id) => simple(id)),
    ];
}

function holders(products: BlueprintProduct[]): Partial<Record<PriceDisplayRole, string>> {
    return Object.fromEntries(
        products.flatMap((p) => (p.metadata.priceDisplay ? [[p.metadata.priceDisplay, p.id]] : []))
    );
}

function holderOf(products: BlueprintProduct[], role: PriceDisplayRole): BlueprintProduct {
    const holder = products.find((p) => p.metadata.priceDisplay === role);
    if (!holder) throw new Error(`No holder for ${role}`);
    return holder;
}

describe("hasVariantPriceSpread", () => {
    test("is true for a variant parent with differently priced options", () => {
        expect(hasVariantPriceSpread(variantParent("v", [FLAT, SPREAD]))).toBe(true);
    });

    test("is false when all options cost the same (missing modifiers count as 1)", () => {
        const sameModifiers: VariantConfig = {
            group: "Size",
            selectedOptions: ["S", "M"],
            priceModifiers: { S: 1 },
        };
        expect(hasVariantPriceSpread(variantParent("v", [FLAT, sameModifiers]))).toBe(false);
        expect(hasVariantPriceSpread(variantParent("v", []))).toBe(false);
    });

    test("is false for simple products", () => {
        expect(hasVariantPriceSpread(simple("s", { metadata: { variantConfigs: [SPREAD] } }))).toBe(
            false
        );
    });
});

describe("defaultSalePriceStyle", () => {
    test("is deterministic per product and splits the products", () => {
        const ids = Array.from({ length: 100 }, (_, i) => `product-${i}`);
        const styles = ids.map(defaultSalePriceStyle);

        expect(ids.map(defaultSalePriceStyle)).toEqual(styles);
        expect(new Set(styles)).toEqual(new Set(["list-price", "regulation-price"]));
    });
});

describe("applyPriceDisplay", () => {
    test("gives every role a product when candidates exist", () => {
        const products = fullStore();

        const result = applyPriceDisplay({ products });

        expect(result.missing).toEqual([]);
        expect(Object.keys(result.assigned).sort()).toEqual([...PRICE_DISPLAY_ROLES].sort());
        expect(result.assigned["reference-price"]).toBe("Packed ref");
    });

    test("gives each role its own product", () => {
        const products = fullStore();

        applyPriceDisplay({ products });

        const ids = Object.values(holders(products));
        expect(ids).toHaveLength(PRICE_DISPLAY_ROLES.length);
        expect(new Set(ids).size).toBe(PRICE_DISPLAY_ROLES.length);
    });

    test("gives the variant roles only to parents whose variants differ in price", () => {
        const products = fullStore();

        applyPriceDisplay({ products });

        const variantHolders = [
            holderOf(products, "variant-parent-price").id,
            holderOf(products, "variant-cheapest-price").id,
        ].sort();
        expect(variantHolders).toEqual(["v1", "v2"]);
        expect(products.find((p) => p.id === "v0")?.metadata.priceDisplay).toBeUndefined();
    });

    test("reports variant roles as missing without a parent with price spread", () => {
        const products = [variantParent("v0", [FLAT]), simple("s1"), simple("s2")];

        const result = applyPriceDisplay({ products });

        expect(result.missing).toContain("variant-parent-price");
        expect(result.missing).toContain("variant-cheapest-price");
        expect(products[0]?.metadata.priceDisplay).toBeUndefined();
    });

    test("sets up list price and regulation price holders as simple products without tiers", () => {
        const products = fullStore();

        applyPriceDisplay({ products });

        for (const role of ["list-price", "regulation-price"] as const) {
            const holder = holderOf(products, role);
            expect(holder.metadata.isVariant).toBe(false);
            expect(holder.metadata.hasTieredPricing).toBe(false);
            expect(holder.metadata.hasSalesPrice).toBe(true);
            expect(holder.metadata.salePercentage).toBe(0.2);
            expect(holder.metadata.salePriceStyle).toBe(role);
        }
    });

    test("keeps the sale percentage of a product that is already on sale", () => {
        const products = [
            simple("tiered", { metadata: { hasTieredPricing: true } }),
            simple("sale", {
                metadata: {
                    hasSalesPrice: true,
                    salePercentage: 0.35,
                    salePriceStyle: "list-price",
                },
            }),
        ];

        applyPriceDisplay({ products });

        expect(products[1]?.metadata.priceDisplay).toBe("list-price");
        expect(products[1]?.metadata.salePercentage).toBe(0.35);
    });

    test("sets up the tiered price holder with stock for the tiers and no max purchase", () => {
        const products = [simple("t", { stock: 12, metadata: { maxPurchase: 3 } })];

        applyPriceDisplay({ products });

        const holder = holderOf(products, "tiered-price");
        expect(holder.metadata.hasTieredPricing).toBe(true);
        expect(holder.metadata.maxPurchase).toBeUndefined();
        expect(holder.stock).toBe(500);
    });

    test("keeps a higher stock of the tiered price holder", () => {
        const products = [simple("t", { stock: 900 })];

        applyPriceDisplay({ products });

        expect(products[0]?.stock).toBe(900);
    });

    test("prefers products that already show the line", () => {
        const products = [
            ...["a", "b", "c", "d"].map((id) => simple(id)),
            simple("tiered", { metadata: { hasTieredPricing: true } }),
            simple("listed", { metadata: { hasSalesPrice: true, salePriceStyle: "list-price" } }),
            simple("regulated", {
                metadata: { hasSalesPrice: true, salePriceStyle: "regulation-price" },
            }),
        ];

        applyPriceDisplay({ products });

        expect(holders(products)).toMatchObject({
            "tiered-price": "tiered",
            "list-price": "listed",
            "regulation-price": "regulated",
        });
    });

    test("never gives a sale role to a product with tiers", () => {
        const products = [
            simple("tiered-1", { metadata: { hasTieredPricing: true } }),
            simple("tiered-2", { metadata: { hasTieredPricing: true } }),
            simple("plain"),
        ];

        const result = applyPriceDisplay({ products });

        expect(holders(products)["tiered-price"]).toMatch(/^tiered-/);
        expect(products.filter((p) => p.metadata.hasSalesPrice).map((p) => p.id)).toEqual([
            "plain",
        ]);
        // Only one product left for two sale roles
        expect(result.missing).toContain("regulation-price");
    });

    test("is idempotent: a re-run keeps every holder and changes nothing", () => {
        const products = fullStore();
        const first = applyPriceDisplay({ products });
        const afterFirst = cloneDeep(products);

        const second = applyPriceDisplay({ products });

        expect(second).toEqual(first);
        expect(products).toEqual(afterFirst);
    });

    test("is deterministic for the same blueprint", () => {
        const a = fullStore();
        const b = fullStore();

        applyPriceDisplay({ products: a });
        applyPriceDisplay({ products: b });

        expect(holders(a)).toEqual(holders(b));
    });

    test("keeps an existing holder even when another candidate would rank first", () => {
        const products = fullStore();
        applyPriceDisplay({ products });
        const listHolder = holderOf(products, "list-price").id;
        products.push(
            simple("new", { metadata: { hasSalesPrice: true, salePriceStyle: "list-price" } })
        );

        applyPriceDisplay({ products });

        expect(holderOf(products, "list-price").id).toBe(listHolder);
    });

    test("drops the reference price role when the product lost its pack", () => {
        const products = fullStore();
        applyPriceDisplay({ products });
        const ref = products.find((p) => p.id === "ref");
        if (!ref) throw new Error("missing ref");
        ref.metadata.packaging = undefined;

        const result = applyPriceDisplay({ products });

        expect(result.missing).toContain("reference-price");
        expect(result.assigned["reference-price"]).toBeUndefined();
        // "ref" is a plain simple product now, so it may take another free role
        expect(ref.metadata.priceDisplay).not.toBe("reference-price");
    });

    test("never gives a variant role to a parent with tiers (the variants inherit them)", () => {
        const tiered = variantParent("tiered", [SPREAD]);
        tiered.metadata.hasTieredPricing = true;
        const products = [tiered, variantParent("v1", [SPREAD]), variantParent("v2", [SPREAD])];

        applyPriceDisplay({ products });

        expect(tiered.metadata.priceDisplay).toBeUndefined();
        expect(holderOf(products, "variant-parent-price").id).not.toBe("tiered");
        expect(holderOf(products, "variant-cheapest-price").id).not.toBe("tiered");
    });

    test("drops a variant role when the parent got tiers", () => {
        const products = [variantParent("v1", [SPREAD]), variantParent("v2", [SPREAD])];
        applyPriceDisplay({ products });
        const holder = holderOf(products, "variant-cheapest-price");
        holder.metadata.hasTieredPricing = true;

        const result = applyPriceDisplay({ products });

        expect(holder.metadata.priceDisplay).not.toBe("variant-cheapest-price");
        expect(result.missing).toContain("variant-cheapest-price");
    });

    test("takes a packed product from a later role when no free one is left", () => {
        const products = [packedProduct("a"), packedProduct("b"), simple("c"), simple("d")];
        const holder = products.find((p) => p.id === "a");
        const other = products.find((p) => p.id === "b");
        if (!holder || !other) throw new Error("missing products");
        holder.metadata.priceDisplay = "reference-price";
        other.metadata.priceDisplay = "list-price";
        holder.metadata.packaging = undefined;

        const result = applyPriceDisplay({ products });

        expect(holderOf(products, "reference-price").id).toBe("b");
        expect(result.missing).not.toContain("reference-price");
        expect(result.assigned["list-price"]).toBeDefined();
    });

    test("does not use a list price sale product for the tiered price", () => {
        for (let seed = 0; seed < 50; seed++) {
            const sale = simple(`sale-${seed}`, {
                metadata: {
                    hasSalesPrice: true,
                    salePercentage: 0.2,
                    salePriceStyle: "list-price",
                },
            });
            const products = [sale, ...["a", "b", "c", "d"].map((id) => simple(`${id}-${seed}`))];

            applyPriceDisplay({ products });

            expect(sale.metadata.priceDisplay).toBe("list-price");
        }
    });

    test("moves the reference price role to a free packed product", () => {
        const products = fullStore();
        applyPriceDisplay({ products });
        holderOf(products, "reference-price").metadata.packaging = undefined;
        products.push(packedProduct("other"));

        applyPriceDisplay({ products });

        expect(holderOf(products, "reference-price").id).toBe("other");
    });

    test("does not use packs without a reference price or variant parents with packs", () => {
        const products = [
            simple("same-units", {
                metadata: { packaging: { ...PACK, purchaseUnit: 1, referenceUnit: 1 } },
            }),
            createTestProduct({
                id: "variant-pack",
                metadata: { isVariant: true, variantConfigs: [SPREAD], packaging: { ...PACK } },
            }),
        ];

        const result = applyPriceDisplay({ products });

        expect(result.missing).toContain("reference-price");
    });

    test("reports the reference price as missing without a packed product", () => {
        const products = [simple("a"), simple("b")];

        const result = applyPriceDisplay({ products });

        expect(result.missing).toContain("reference-price");
    });

    test("gives every sale product a seeded style and products without sale none", () => {
        const products = Array.from({ length: 20 }, (_, i) =>
            simple(`sale-${i}`, { metadata: { hasSalesPrice: true, salePercentage: 0.1 } })
        );
        products.push(simple("full-price"));

        applyPriceDisplay({ products });

        const sale = products.filter((p) => p.id.startsWith("sale-"));
        for (const product of sale) {
            const role = product.metadata.priceDisplay;
            // Role holders get their role's style; all others the seeded default
            const expected =
                role === "list-price" || role === "regulation-price"
                    ? role
                    : defaultSalePriceStyle(product.id);
            expect(product.metadata.salePriceStyle).toBe(expected);
        }
        const fullPrice = products.find((p) => p.id === "full-price");
        if (fullPrice?.metadata.priceDisplay !== "list-price") {
            expect(fullPrice?.metadata.salePriceStyle).toBeUndefined();
        }
    });

    test("keeps an existing sale style", () => {
        const products = [
            ...["a", "b", "c", "d"].map((id) => simple(id)),
            simple("styled", {
                metadata: { hasSalesPrice: true, salePriceStyle: "regulation-price" },
            }),
        ];

        applyPriceDisplay({ products });

        expect(products.find((p) => p.id === "styled")?.metadata.salePriceStyle).toBe(
            "regulation-price"
        );
    });
});

describe("formatPriceDisplay", () => {
    test("counts the assigned lines", () => {
        expect(
            formatPriceDisplay({
                assigned: { "list-price": "A", "tiered-price": "B" },
                missing: [],
            })
        ).toEqual([`  Price display: 2/${PRICE_DISPLAY_ROLES.length} product box lines`]);
    });

    test("points to the packaging pass when the reference price is missing", () => {
        const lines = formatPriceDisplay({
            assigned: {},
            missing: ["reference-price", "variant-parent-price", "variant-cheapest-price"],
        });

        expect(lines).toHaveLength(3);
        expect(lines[1]).toContain("blueprint hydrate --only=packaging");
        expect(lines[2]).toBe("  ⚠ No product fits: variant-parent-price, variant-cheapest-price");
    });
});
