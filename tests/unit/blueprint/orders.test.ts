import { describe, expect, test } from "bun:test";

import type { OrderPlanInput } from "../../../src/blueprint/orders.js";
import type { BlueprintOrder } from "../../../src/types/index.js";

import {
    planCustomers,
    resolveSignUpDate,
    startOfDayUtc,
} from "../../../src/blueprint/customers.js";
import {
    ORDER_PERIOD_DAYS,
    orderAge,
    planOrders,
    resolveOrderDate,
} from "../../../src/blueprint/orders.js";
import {
    DEMO_CUSTOMERS,
    ORDER_STATE_COMBINATIONS,
    PROMOTIONS,
} from "../../../src/fixtures/index.js";
import { createTestProduct } from "../../helpers/blueprint-factory.js";

const NOW = new Date("2026-12-23T09:30:00Z");

const products = Array.from({ length: 60 }, (_, index) =>
    createTestProduct({ id: `product-${index}`, stock: 100 })
);
const customers = planCustomers("music", 50);
const customersById = new Map(customers.map((customer) => [customer.id, customer]));

function plan(overrides: Partial<OrderPlanInput> = {}): BlueprintOrder[] {
    return planOrders({
        storeName: "music",
        products,
        customers,
        maxVariants: 24,
        count: 300,
        ...overrides,
    });
}

function buyerKey({ customer }: BlueprintOrder): string {
    return customer.type === "customer" ? customer.customerId : customer.email;
}

function countBy(values: string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
}

describe("planOrders", () => {
    const orders = plan();

    test("returns the requested number, the same for the same input", () => {
        expect(orders).toHaveLength(300);
        expect(plan()).toEqual(orders);
    });

    test("IDs are unique, also across stores", () => {
        const ids = [...orders, ...plan({ storeName: "garden" })].map((order) => order.id);
        expect(new Set(ids).size).toBe(600);
    });

    test("an ID belongs to the content of the order, not to its position", () => {
        const known = new Map(orders.map((order) => [order.id, order]));
        const replanned = [plan({ count: 299 }), plan({ products: products.slice(1) })].flat();
        for (const order of replanned) {
            expect(known.get(order.id) ?? order).toEqual(order);
        }
        expect(replanned.some((order) => !known.has(order.id))).toBe(true);
    });

    test("another option at the same variant index gives another ID", () => {
        const withColor = (color: string) => {
            const product = createTestProduct({ id: "variant-product", stock: 100 });
            product.metadata.isVariant = true;
            product.metadata.variantConfigs = [
                { group: "Color", selectedOptions: [color], priceModifiers: { [color]: 1 } },
            ];
            return plan({ products: [product], count: 5 });
        };
        const black = withColor("Black");
        const red = withColor("Red");
        expect(red.map(({ items }) => items)).toEqual(black.map(({ items }) => items));
        const ids = new Set([...black, ...red].map(({ id }) => id));
        expect(ids.size).toBe(black.length + red.length);
    });

    test("cancelled orders have no promotion code, it would count as redeemed", () => {
        const cancelled = orders.filter((order) => order.state === "cancelled");
        expect(cancelled.length).toBeGreaterThan(5);
        expect(cancelled.filter((order) => order.promotionCode)).toEqual([]);
    });

    test("covers the last 12 months, oldest first, with more recent orders and some today", () => {
        const days = orders.map((order) => order.daysAgo);
        expect(days).toEqual([...days].sort((a, b) => b - a));
        expect(Math.max(...days)).toBeLessThan(ORDER_PERIOD_DAYS);
        expect(days.filter((day) => day === 0).length).toBeGreaterThanOrEqual(6);
        const recentHalf = days.filter((day) => day < ORDER_PERIOD_DAYS / 2).length;
        expect(recentHalf).toBeGreaterThan(160);
    });

    test("only uses state combinations that are possible at that age", () => {
        for (const order of orders) {
            const combination = ORDER_STATE_COMBINATIONS.find(
                ({ state, paymentState, deliveryState }) =>
                    state === order.state &&
                    paymentState === order.paymentState &&
                    deliveryState === order.deliveryState
            );
            expect(combination?.weights[orderAge(order.daysAgo)]).toBeGreaterThan(0);
        }
    });

    test("recent orders are mostly in work, old ones mostly completed", () => {
        const many = plan({ count: 3000, products: products.map((p) => ({ ...p, stock: 9999 })) });
        const share = (age: string, states: string[]): number => {
            const ofAge = many.filter((order) => orderAge(order.daysAgo) === age);
            return ofAge.filter((order) => states.includes(order.state)).length / ofAge.length;
        };
        expect(share("recent", ["open", "in_progress"])).toBeGreaterThan(0.7);
        expect(share("old", ["completed"])).toBeGreaterThan(0.7);
    });

    test("a few regulars order often, every demo login has orders", () => {
        const counts = countBy(orders.map(buyerKey));
        expect(Math.max(...counts.values())).toBeGreaterThan(15);
        for (const login of DEMO_CUSTOMERS) {
            expect(counts.get(login.email)).toBeGreaterThanOrEqual(3);
        }
    });

    test("every guest has exactly one order", () => {
        const guests = customers.filter((customer) => customer.guest);
        const counts = countBy(orders.map(buyerKey));
        expect(guests.length).toBeGreaterThan(0);
        expect(guests.map((guest) => counts.get(guest.id))).toEqual(guests.map(() => 1));
    });

    test("no order is older than its customer", () => {
        for (const order of orders) {
            if (order.customer.type !== "customer") continue;
            const customer = customersById.get(order.customer.customerId);
            if (!customer) throw new Error("Order of an unknown customer");
            expect(resolveOrderDate(order, NOW).getTime()).toBeGreaterThanOrEqual(
                resolveSignUpDate(customer, NOW).getTime()
            );
        }
    });

    test("orders at most half of each product's stock, without the cancelled orders", () => {
        const scarce = products.map((product) => ({ ...product, stock: 12 }));
        const units = new Map<string, number>();
        for (const order of plan({ products: scarce })) {
            expect(order.items.length).toBeGreaterThan(0);
            if (order.state === "cancelled") continue;
            for (const { productId, quantity } of order.items) {
                units.set(productId, (units.get(productId) ?? 0) + quantity);
            }
        }
        expect(Math.max(...units.values())).toBeLessThanOrEqual(6);
    });

    test("a product appears once per order", () => {
        for (const { items } of orders) {
            expect(new Set(items.map((item) => item.productId)).size).toBe(items.length);
        }
    });

    test("some orders have a known promotion code, comments and tags", () => {
        const codes = orders.flatMap((order) => order.promotionCode ?? []);
        const known = new Set(PROMOTIONS.map((promotion) => promotion.code));
        expect(codes.length).toBeGreaterThan(10);
        expect(codes.every((code) => known.has(code))).toBe(true);
        expect(orders.some((order) => order.customerComment)).toBe(true);
        expect(orders.some((order) => order.internalComment)).toBe(true);
        expect(orders.some((order) => order.tags)).toBe(true);
    });

    test("cheap orders get no fixed discount, they would be free", () => {
        const cheap = products.map((product) => ({ ...product, price: 1 }));
        const codes = plan({ products: cheap }).flatMap((order) => order.promotionCode ?? []);
        expect(codes.length).toBeGreaterThan(10);
        expect(codes).not.toContain("SAVE15");
    });

    test("without customers the demo logins order", () => {
        const loginOrders = plan({ customers: [], count: 40 });
        expect(loginOrders).toHaveLength(40);
        expect(loginOrders.every((order) => order.customer.type === "demo-login")).toBe(true);
    });

    test("one product: fewer orders than requested once its stock is used", () => {
        const few = plan({ products: [createTestProduct({ stock: 20 })] });
        expect(few.length).toBeGreaterThan(0);
        expect(few.length).toBeLessThan(300);
    });

    test("no orders for 0, without products or without stock", () => {
        expect(plan({ count: 0 })).toEqual([]);
        expect(plan({ products: [] })).toEqual([]);
        expect(plan({ products: [createTestProduct({ stock: 0 })] })).toEqual([]);
    });

    test.each([1, 2, 3, 5])("plans exactly %i orders", (count) => {
        expect(plan({ count })).toHaveLength(count);
    });
});

describe("resolveOrderDate", () => {
    const orders = plan();

    test("is never in the future, not even right after midnight", () => {
        for (const now of [NOW, new Date("2026-12-23T00:00:05Z")]) {
            for (const order of orders) {
                expect(resolveOrderDate(order, now).getTime()).toBeLessThanOrEqual(now.getTime());
            }
        }
    });

    test("keeps the planned day, except weekend orders that move to Monday", () => {
        for (const order of orders.filter(({ daysAgo }) => daysAgo > 0)) {
            const planned = startOfDayUtc(NOW, order.daysAgo);
            const day = startOfDayUtc(resolveOrderDate(order, NOW), 0);
            if (day.getTime() === planned.getTime()) continue;
            expect([0, 6]).toContain(planned.getUTCDay());
            expect(day.getUTCDay()).toBe(1);
        }
    });

    test("Monday has more orders than Sunday", () => {
        const weekdays = countBy(
            orders.map((order) => String(resolveOrderDate(order, NOW).getUTCDay()))
        );
        expect(weekdays.get("1")).toBeGreaterThan(weekdays.get("0") ?? 0);
    });

    test("does not move a weekend order to today", () => {
        const monday = new Date("2026-12-21T12:00:00Z");
        for (let index = 0; index < 50; index++) {
            const date = resolveOrderDate(
                { id: `o-${index}`, daysAgo: 1, minuteOfDay: 60 },
                monday
            );
            expect(date).toEqual(new Date("2026-12-20T01:00:00Z"));
        }
    });
});
