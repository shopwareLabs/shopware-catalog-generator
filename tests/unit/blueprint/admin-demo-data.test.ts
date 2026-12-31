import { describe, expect, test } from "bun:test";

import type { HydratedBlueprint } from "../../../src/types/index.js";

import {
    applyAdminDemoData,
    DEFAULT_DEMO_CUSTOMERS,
    DEFAULT_DEMO_ORDERS,
    formatAdminDemoData,
} from "../../../src/blueprint/admin-demo-data.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";

const SCALE = { seed: "music", products: 100, sliceSize: 40, seedProductIds: {} };

function storeBlueprint(overrides: Partial<HydratedBlueprint> = {}): HydratedBlueprint {
    const products = Array.from({ length: 40 }, (_, index) =>
        createTestProduct({ id: `product-${index}`, stock: 100 })
    );
    return createTestBlueprint({ products, ...overrides });
}

describe("applyAdminDemoData", () => {
    test("fills an older blueprint without the fields", () => {
        const blueprint = storeBlueprint();
        expect(applyAdminDemoData(blueprint)).toEqual({
            customers: DEFAULT_DEMO_CUSTOMERS,
            orders: DEFAULT_DEMO_ORDERS,
            requestedOrders: DEFAULT_DEMO_ORDERS,
            changed: true,
        });
        expect(blueprint.customers).toHaveLength(DEFAULT_DEMO_CUSTOMERS);
        expect(blueprint.orders).toHaveLength(DEFAULT_DEMO_ORDERS);
    });

    test("keeps existing data, also edited data, and other amounts than the default", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint, { customers: 5, orders: 20 });
        const [first] = blueprint.customers ?? [];
        if (first) first.firstName = "Edited";
        const before = structuredClone(blueprint);

        expect(applyAdminDemoData(blueprint).changed).toBe(false);
        expect(applyAdminDemoData(blueprint, { customers: 5, orders: 20 }).changed).toBe(false);
        expect(blueprint).toEqual(before);
    });

    test("plans again for other amounts, with the same result as a fresh plan", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint);
        applyAdminDemoData(blueprint, { customers: 10, orders: 60 });
        const fresh = storeBlueprint();
        applyAdminDemoData(fresh, { customers: 10, orders: 60 });
        expect(blueprint.customers).toEqual(fresh.customers);
        expect(blueprint.orders).toEqual(fresh.orders);
    });

    test("0 turns the data off, and it stays off", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint, { customers: 0, orders: 0 });
        applyAdminDemoData(blueprint);
        expect(blueprint.customers).toEqual([]);
        expect(blueprint.orders).toEqual([]);
    });

    test("plans again when a product of an order is gone", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint);
        const gone = blueprint.orders?.[0]?.items[0]?.productId;
        blueprint.products = blueprint.products.filter((product) => product.id !== gone);

        expect(applyAdminDemoData(blueprint).changed).toBe(true);
        const ordered = blueprint.orders?.flatMap((order) => order.items) ?? [];
        expect(ordered.some((item) => item.productId === gone)).toBe(false);
        expect(applyAdminDemoData(blueprint).changed).toBe(false);
    });

    test("plans again when a product gets variants", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint);
        for (const product of blueprint.products) {
            product.metadata.isVariant = true;
            product.metadata.variantConfigs = [
                { group: "Size", selectedOptions: ["S", "M"], priceModifiers: {} },
            ];
        }
        expect(applyAdminDemoData(blueprint).changed).toBe(true);
        const items = blueprint.orders?.flatMap((order) => order.items) ?? [];
        expect(items.every((item) => item.variantIndex !== undefined)).toBe(true);
    });

    test("guests without an order become normal accounts", () => {
        const blueprint = storeBlueprint();
        applyAdminDemoData(blueprint, { customers: 200, orders: 0 });
        expect(blueprint.customers?.some((customer) => customer.guest)).toBe(false);
    });

    test("scaled catalogs only get data for explicit amounts", () => {
        const blueprint = storeBlueprint({ scale: SCALE });
        expect(applyAdminDemoData(blueprint).changed).toBe(false);
        expect(blueprint.customers).toBeUndefined();
        expect(blueprint.orders).toBeUndefined();

        applyAdminDemoData(blueprint, { orders: 10 });
        expect(blueprint.customers).toEqual([]);
        expect(blueprint.orders).toHaveLength(10);
    });
});

describe("formatAdminDemoData", () => {
    const result = { customers: 5, orders: 20, requestedOrders: 20, changed: true };

    test("is empty when nothing changed", () => {
        expect(formatAdminDemoData({ ...result, changed: false })).toEqual([]);
    });

    test("names the amounts and the orders left out", () => {
        expect(formatAdminDemoData(result)).toEqual(["  Demo data: 5 customers, 20 orders"]);
        expect(formatAdminDemoData({ ...result, requestedOrders: 30 })[1]).toContain(
            "10 orders left out"
        );
    });
});
