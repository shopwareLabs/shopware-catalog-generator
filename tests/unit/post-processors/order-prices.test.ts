import { describe, expect, test } from "bun:test";

import type { OrderPriceInput } from "../../../src/post-processors/order-prices.js";

import { calculateOrderPrices, roundMoney } from "../../../src/post-processors/order-prices.js";

function gross(overrides: Partial<OrderPriceInput>): OrderPriceInput {
    return {
        taxState: "gross",
        items: [{ unitPrice: 119, quantity: 1, taxRate: 19 }],
        shippingPrice: 0,
        ...overrides,
    };
}

/** All amounts are worked out by hand, see the comments */
describe("calculateOrderPrices", () => {
    test("gross customer, two tax rates, 10% discount and shipping", () => {
        const prices = calculateOrderPrices({
            taxState: "gross",
            items: [
                { unitPrice: 119, quantity: 2, taxRate: 19 },
                { unitPrice: 53.5, quantity: 1, taxRate: 7 },
                { unitPrice: 59.5, quantity: 1, taxRate: 19 },
            ],
            shippingPrice: 7.02,
            discount: { scope: "cart", type: "percentage", value: 10 },
        });

        expect(prices.items.map((item) => item.totalPrice)).toEqual([238, 53.5, 59.5]);
        expect(prices.items[0]?.calculatedTaxes).toEqual([{ taxRate: 19, tax: 38, price: 238 }]);
        // 10% of 351.00, split 297.50 : 53.50 over the tax rates
        expect(prices.promotion?.totalPrice).toBe(-35.1);
        expect(prices.promotion?.calculatedTaxes).toEqual([
            { taxRate: 19, tax: -4.75, price: -29.75 },
            { taxRate: 7, tax: -0.35, price: -5.35 },
        ]);
        expect(prices.shipping.calculatedTaxes).toEqual([
            { taxRate: 19, tax: 0.95, price: 5.95 },
            { taxRate: 7, tax: 0.07, price: 1.07 },
        ]);
        expect(prices.shippingTotal).toEqual(prices.shipping);
        expect(prices.total).toMatchObject({
            taxStatus: "gross",
            positionPrice: 315.9,
            totalPrice: 322.92,
            rawTotal: 322.92,
            netPrice: 276,
            calculatedTaxes: [
                { taxRate: 19, tax: 43.7, price: 273.7 },
                { taxRate: 7, tax: 3.22, price: 49.22 },
            ],
        });
    });

    test("net customer: the same order without tax in the prices has the same total", () => {
        const prices = calculateOrderPrices({
            taxState: "net",
            items: [
                { unitPrice: 100, quantity: 2, taxRate: 19 },
                { unitPrice: 50, quantity: 1, taxRate: 7 },
                { unitPrice: 50, quantity: 1, taxRate: 19 },
            ],
            shippingPrice: 6,
            discount: { scope: "cart", type: "percentage", value: 10 },
        });

        expect(prices.promotion?.calculatedTaxes).toEqual([
            { taxRate: 19, tax: -4.75, price: -25 },
            { taxRate: 7, tax: -0.35, price: -5 },
        ]);
        expect(prices.total).toMatchObject({
            taxStatus: "net",
            positionPrice: 270,
            netPrice: 276,
            totalPrice: 322.92,
            rawTotal: 322.92,
            calculatedTaxes: [
                { taxRate: 19, tax: 43.7, price: 230 },
                { taxRate: 7, tax: 3.22, price: 46 },
            ],
        });
    });

    test("a percentage discount stops at its maximum", () => {
        const { promotion, total } = calculateOrderPrices(
            gross({
                items: [{ unitPrice: 400, quantity: 1, taxRate: 19 }],
                discount: { scope: "cart", type: "percentage", value: 20, maxValue: 50 },
            })
        );
        // Tax: 50 * 19/119 = 7.983, 400 * 19/119 = 63.866
        expect(promotion).toMatchObject({
            totalPrice: -50,
            calculatedTaxes: [{ taxRate: 19, tax: -7.98, price: -50 }],
        });
        expect(total).toMatchObject({ totalPrice: 350, netPrice: 294.11 });
    });

    test("a percentage discount below its maximum is not limited", () => {
        const { total } = calculateOrderPrices(
            gross({ discount: { scope: "cart", type: "percentage", value: 20, maxValue: 50 } })
        );
        // 119 - 23.80
        expect(total.totalPrice).toBe(95.2);
    });

    test("an absolute discount is never more than the products cost", () => {
        const discount = { scope: "cart", type: "absolute", value: 15 } as const;
        expect(calculateOrderPrices(gross({ discount })).total.totalPrice).toBe(104);

        const cheap = calculateOrderPrices(
            gross({ discount, items: [{ unitPrice: 10, quantity: 1, taxRate: 19 }] })
        );
        expect(cheap.promotion?.totalPrice).toBe(-10);
        expect(cheap.total).toMatchObject({ totalPrice: 0, netPrice: 0 });
    });

    test("free shipping is a negative shipping price and a promotion line of 0", () => {
        const prices = calculateOrderPrices(
            gross({
                shippingPrice: 5.95,
                discount: { scope: "delivery", type: "percentage", value: 100 },
            })
        );
        expect(prices.shipping.totalPrice).toBe(5.95);
        expect(prices.shippingDiscount).toMatchObject({
            totalPrice: -5.95,
            calculatedTaxes: [{ taxRate: 19, tax: -0.95, price: -5.95 }],
        });
        expect(prices.promotion).toEqual({
            unitPrice: 0,
            totalPrice: 0,
            quantity: 1,
            calculatedTaxes: [],
            taxRules: [],
        });
        expect(prices.shippingTotal.totalPrice).toBe(0);
        expect(prices.total).toMatchObject({ positionPrice: 119, totalPrice: 119, netPrice: 100 });
    });

    test("free shipping changes nothing when shipping is free anyway", () => {
        const prices = calculateOrderPrices(
            gross({ discount: { scope: "delivery", type: "percentage", value: 100 } })
        );
        expect(prices.promotion).toBeUndefined();
        expect(prices.shippingDiscount).toBeUndefined();
    });

    test("rounds the unit price, but not the tax per unit", () => {
        const { items } = calculateOrderPrices(
            gross({
                items: [
                    { unitPrice: 9.99, quantity: 3, taxRate: 19 },
                    { unitPrice: 0.333, quantity: 3, taxRate: 19 },
                ],
            })
        );
        // 1.59504 per unit: 4.785 for three, a rounded 1.60 would give 4.80
        expect(items[0]?.calculatedTaxes[0]?.tax).toBe(4.79);
        expect(items[1]).toMatchObject({ unitPrice: 0.33, totalPrice: 0.99 });
    });
});

describe("roundMoney", () => {
    test("rounds half away from zero, never to -0", () => {
        expect(roundMoney(1.005)).toBe(1.01);
        expect(roundMoney(-1.005)).toBe(-1.01);
        expect(roundMoney(1.004)).toBe(1);
        expect(roundMoney(-0.001)).toBe(0);
    });
});
