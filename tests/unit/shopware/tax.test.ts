import { describe, expect, test } from "bun:test";

import { loadStandardTax, netFromGross } from "../../../src/shopware/tax.js";

const TAXES = [
    { id: "zero", taxRate: 0, position: 3 },
    { id: "standard", taxRate: 19, position: 1 },
    { id: "reduced", taxRate: 7, position: 2 },
];

describe("loadStandardTax", () => {
    const load = (config: unknown, taxes = TAXES): ReturnType<typeof loadStandardTax> =>
        loadStandardTax({ searchTaxes: async () => taxes, readConfig: async () => config });

    test("uses the default tax of the shop settings", async () => {
        const config = { "core.tax.defaultTaxRate": "reduced" };
        expect(await load(config)).toEqual({ id: "reduced", taxRate: 7 });
    });

    test("falls back to the first position without a (valid) setting", async () => {
        const standard = { id: "standard", taxRate: 19 };
        expect(await load([])).toEqual(standard);
        expect(await load({ "core.tax.defaultTaxRate": "deleted" })).toEqual(standard);
    });

    test("falls back when the settings cannot be read", async () => {
        const tax = await loadStandardTax({
            searchTaxes: async () => TAXES,
            readConfig: () => Promise.reject(new Error("403")),
        });
        expect(tax.id).toBe("standard");
    });

    test("throws without any tax", () => {
        expect(load({}, [])).rejects.toThrow("No tax rate found");
    });
});

test("netFromGross removes the tax and rounds to cents", () => {
    expect(netFromGross(119, 19)).toBe(100);
    expect(netFromGross(9.99, 19)).toBe(8.39);
    expect(netFromGross(10, 0)).toBe(10);
});
