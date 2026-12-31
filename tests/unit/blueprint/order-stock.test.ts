import { describe, expect, test } from "bun:test";

import {
    createItemPicker,
    MAX_ORDERED_UNITS_PER_VARIANT,
    uploadedVariantCount,
    variantOptionsAt,
} from "../../../src/blueprint/order-stock.js";
import { createSeededRandom } from "../../../src/utils/index.js";
import { createTestProduct } from "../../helpers/blueprint-factory.js";

const shirt = createTestProduct({
    id: "shirt",
    stock: 1000,
    metadata: {
        isVariant: true,
        variantConfigs: [
            { group: "Color", selectedOptions: ["Red", "Blue"], priceModifiers: {} },
            { group: "Size", selectedOptions: ["S", "M", "L"], priceModifiers: {} },
        ],
    },
});

describe("variantOptionsAt", () => {
    test("the last group changes fastest", () => {
        const names = Array.from({ length: 6 }, (_, index) =>
            variantOptionsAt(shirt, index, 24)
                ?.map(({ option }) => option)
                .join("/")
        );
        expect(names).toEqual(["Red/S", "Red/M", "Red/L", "Blue/S", "Blue/M", "Blue/L"]);
        expect(variantOptionsAt(shirt, 4, 24)?.map(({ group }) => group)).toEqual([
            "Color",
            "Size",
        ]);
    });

    test("is undefined outside the variants and for products without variants", () => {
        expect(variantOptionsAt(shirt, 6, 24)).toBeUndefined();
        expect(variantOptionsAt(shirt, -1, 24)).toBeUndefined();
        expect(variantOptionsAt(createTestProduct(), 0, 24)).toBeUndefined();
    });

    test("respects the variant limit of the upload", () => {
        expect(uploadedVariantCount(shirt, 24)).toBe(6);
        expect(uploadedVariantCount(shirt, 4)).toBe(4);
        expect(variantOptionsAt(shirt, 4, 4)).toBeUndefined();
    });
});

describe("createItemPicker", () => {
    const random = (): (() => number) => createSeededRandom("test");

    test("respects minimum, steps and maximum of the purchase quantity", () => {
        const product = createTestProduct({
            stock: 10_000,
            metadata: { minPurchase: 4, purchaseSteps: 3, maxPurchase: 9 },
        });
        const pick = createItemPicker([product], 24, random());
        const quantities = Array.from(
            { length: 100 },
            () => pick({ items: 1, maxExtraSteps: 9, reserve: true })[0]?.quantity ?? 0
        );
        expect([...new Set(quantities)].sort()).toEqual([4, 7]);
    });

    test("stops at half of the stock", () => {
        const pick = createItemPicker([createTestProduct({ stock: 11 })], 24, random());
        const items = Array.from({ length: 20 }, () =>
            pick({ items: 3, maxExtraSteps: 2, reserve: true })
        ).flat();
        expect(items.reduce((sum, item) => sum + item.quantity, 0)).toBe(5);
    });

    test("limits the units per variant", () => {
        const pick = createItemPicker([shirt], 24, random());
        const units = new Map<number, number>();
        for (let order = 0; order < 100; order++) {
            for (const item of pick({ items: 1, maxExtraSteps: 2, reserve: true })) {
                const variant = item.variantIndex ?? -1;
                units.set(variant, (units.get(variant) ?? 0) + item.quantity);
            }
        }
        expect([...units.keys()].sort()).toEqual([0, 1, 2, 3, 4, 5]);
        expect(new Set(units.values())).toEqual(new Set([MAX_ORDERED_UNITS_PER_VARIANT]));
    });

    test("orders without reservation keep the stock", () => {
        const pick = createItemPicker([createTestProduct({ stock: 2 })], 24, random());
        const request = { items: 1, maxExtraSteps: 5, reserve: false };
        for (let order = 0; order < 10; order++) {
            expect(pick(request)).toEqual([{ productId: "prod-1", quantity: 1 }]);
        }
    });

    test("returns nothing without products or stock", () => {
        const request = { items: 2, maxExtraSteps: 2, reserve: true };
        expect(createItemPicker([], 24, random())(request)).toEqual([]);
        const soldOut = createTestProduct({ stock: 0 });
        expect(createItemPicker([soldOut], 24, random())(request)).toEqual([]);
    });
});
