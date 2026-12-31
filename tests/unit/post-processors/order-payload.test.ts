import { describe, expect, test } from "bun:test";

import type {
    OrderBuyer,
    OrderPayloadOptions,
    OrderProduct,
    OrderReferences,
} from "../../../src/post-processors/order-payload.js";
import type { BlueprintOrder } from "../../../src/types/index.js";

import {
    buildOrderPayload,
    findVariantByOptions,
} from "../../../src/post-processors/order-payload.js";
import { ShopwareCapabilities } from "../../../src/shopware/index.js";

/** A Wednesday, so the order a week before is not moved to a Monday */
const NOW = new Date("2026-03-18T12:00:00Z");

const address = {
    firstName: "Ada",
    lastName: "Example",
    street: "Main Street 1",
    zipcode: "12345",
    city: "Sampletown",
    countryId: "country",
};

const buyer: OrderBuyer = {
    id: "customer",
    customerNumber: "C-1",
    email: "ada@music.example",
    firstName: "Ada",
    lastName: "Example",
    taxState: "gross",
    billingAddress: address,
    shippingAddress: { ...address, street: "Side Street 2" },
};

const simple: OrderProduct = {
    id: "simple",
    productNumber: "AI-1",
    name: "Simple product",
    price: { net: 100, gross: 119 },
    taxRate: 19,
};
const variant: OrderProduct = {
    id: "variant",
    productNumber: "AI-2.1",
    name: "Variant product",
    price: { net: 50, gross: 53.5 },
    taxRate: 7,
    parentId: "parent",
    options: [{ group: "Color", option: "Black" }],
};

const references: OrderReferences = {
    salesChannelId: "sales-channel",
    languageId: "language",
    currency: { id: "currency", factor: 1 },
    states: {
        order: {
            open: "o-open",
            in_progress: "o-progress",
            completed: "o-completed",
            cancelled: "o-cancelled",
        },
        payment: {
            open: "p-open",
            authorized: "p-authorized",
            paid: "p-paid",
            paid_partially: "p-partially",
            refunded: "p-refunded",
            reminded: "p-reminded",
            failed: "p-failed",
            cancelled: "p-cancelled",
        },
        delivery: {
            open: "d-open",
            shipped: "d-shipped",
            shipped_partially: "d-partially",
            returned: "d-returned",
            cancelled: "d-cancelled",
        },
    },
    shippingMethod: { id: "shipping", price: { net: 5, gross: 5.95 } },
    paymentMethodId: "payment",
    findBuyer: () => buyer,
    findProduct: ({ productId }) => [simple, variant].find(({ id }) => id === productId),
    findPromotion: (code) => ({ promotionId: `promotion-${code}`, discountId: `discount-${code}` }),
    findTagId: (name) => (name === "Gift" ? "tag-gift" : undefined),
};

const order: BlueprintOrder = {
    id: "0123456789abcdef0123456789abcdef",
    customer: { type: "customer", customerId: "customer" },
    daysAgo: 7,
    minuteOfDay: 600,
    state: "completed",
    paymentState: "paid",
    deliveryState: "shipped",
    items: [{ productId: "simple", quantity: 2 }],
};

function build(
    overrides: Partial<BlueprintOrder> = {},
    options: Partial<OrderPayloadOptions> = {}
): Record<string, unknown> {
    return buildOrderPayload(
        { ...order, ...overrides },
        { references, shopware: ShopwareCapabilities.fromVersion("6.7.1.0"), now: NOW, ...options }
    );
}

/** IDs of all rows, also of nested ones */
function rowIds(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(rowIds);
    if (typeof value !== "object" || value === null) return [];
    return Object.entries(value).flatMap(([key, child]) =>
        key === "id" && typeof child === "string" ? [child] : rowIds(child)
    );
}

describe("buildOrderPayload", () => {
    test("order with number, date, buyer and states", () => {
        const row = build();
        expect(row).toMatchObject({
            id: order.id,
            orderNumber: expect.stringMatching(/^DEMO-[0-9A-Z]{10}$/),
            orderDateTime: "2026-03-11T10:00:00.000Z",
            salesChannelId: "sales-channel",
            languageId: "language",
            currencyId: "currency",
            currencyFactor: 1,
            stateId: "o-completed",
            orderCustomer: { customerId: "customer", customerNumber: "C-1", firstName: "Ada" },
            addresses: [{ street: "Main Street 1" }, { street: "Side Street 2" }],
            // 2 * 119 + 5.95
            price: { totalPrice: 243.95, positionPrice: 238, netPrice: 205, taxStatus: "gross" },
            shippingCosts: { totalPrice: 5.95 },
            deliveries: [
                {
                    stateId: "d-shipped",
                    shippingMethodId: "shipping",
                    shippingDateEarliest: "2026-03-13",
                    shippingDateLatest: "2026-03-15",
                    shippingCosts: { totalPrice: 5.95 },
                },
            ],
            transactions: [
                {
                    stateId: "p-paid",
                    paymentMethodId: "payment",
                    amount: { unitPrice: 243.95, totalPrice: 243.95, quantity: 1 },
                },
            ],
        });
        expect(row.orderCustomer).not.toHaveProperty("taxState");
    });

    test("is the same for the same order, with unique IDs that belong to it", () => {
        const items = [
            { productId: "simple", quantity: 1 },
            { productId: "variant", variantIndex: 0, quantity: 1 },
        ];
        const row = build({ items, promotionCode: "FREESHIP" });
        expect(build({ items, promotionCode: "FREESHIP" })).toEqual(row);

        const ids = rowIds(row);
        // Order, customer, 2 addresses, 3 lines, 2 deliveries, 2 positions, transaction
        expect(ids).toHaveLength(12);
        expect(new Set(ids).size).toBe(12);

        const other = rowIds(build({ items, promotionCode: "FREESHIP", id: "f".repeat(32) }));
        expect(other.filter((id) => ids.includes(id))).toEqual([]);
    });

    test("references between the rows match", () => {
        const { lineItems, deliveries, addresses, billingAddressId } = build();
        const [lineId] = rowIds(lineItems);
        const [billingId, shippingId] = rowIds(addresses);
        expect(billingAddressId).toBe(billingId);
        expect(deliveries).toMatchObject([
            { shippingOrderAddressId: shippingId, positions: [{ orderLineItemId: lineId }] },
        ]);
    });

    test("variants carry their parent and options", () => {
        const { lineItems } = build({
            items: [{ productId: "variant", variantIndex: 0, quantity: 1 }],
        });
        expect(lineItems).toMatchObject([
            {
                productId: "variant",
                label: "Variant product",
                payload: {
                    productNumber: "AI-2.1",
                    parentId: "parent",
                    options: [{ group: "Color", option: "Black" }],
                },
                priceDefinition: { type: "quantity", price: 53.5, quantity: 1 },
            },
        ]);
    });

    test("net customers get net prices", () => {
        const net = { ...references, findBuyer: () => ({ ...buyer, taxState: "net" as const }) };
        // 200 + 5 net, plus 38.95 tax
        expect(build({}, { references: net }).price).toMatchObject({
            taxStatus: "net",
            positionPrice: 200,
            netPrice: 205,
            totalPrice: 243.95,
        });
    });

    test("uses the tax rate of the country the order is shipped to", () => {
        const countryTaxRates = new Map([["country", 0]]);
        const findProduct = (): OrderProduct => ({ ...simple, countryTaxRates });
        const items = [{ productId: "simple", quantity: 1 }];
        expect(
            build({ items }, { references: { ...references, findProduct } }).price
        ).toMatchObject({ positionPrice: 119, calculatedTaxes: [{ taxRate: 0, tax: 0 }] });
    });

    test("percentage promotion as the last line", () => {
        const { lineItems, price } = build({ promotionCode: "WELCOME10" });
        expect(lineItems).toMatchObject([
            { type: "product", position: 1 },
            {
                type: "promotion",
                position: 2,
                promotionId: "promotion-WELCOME10",
                identifier: "discount-WELCOME10",
                referencedId: "WELCOME10",
                payload: { code: "WELCOME10", discountType: "percentage", value: "10" },
                price: { totalPrice: -23.8 },
                priceDefinition: { type: "percentage", percentage: -10 },
            },
        ]);
        // 238 - 23.80 + 5.95
        expect(price).toMatchObject({ totalPrice: 220.15 });
    });

    test("prices, shipping and absolute discounts are converted, percentages are not", () => {
        const dollar = { ...references, currency: { id: "usd", factor: 2 } };
        const absolute = build({ promotionCode: "SAVE15" }, { references: dollar });
        // 2 * 238 - 30 + 11.90
        expect(absolute.price).toMatchObject({ totalPrice: 457.9 });
        expect(absolute.lineItems).toMatchObject([
            {},
            { payload: { value: "30" }, priceDefinition: { type: "absolute", price: -30 } },
        ]);

        const percentage = build({ promotionCode: "SUMMER20" }, { references: dollar });
        // 20% of 476 is 95.20, below the maximum of 2 * 50
        expect(percentage.lineItems).toMatchObject([
            {},
            { payload: { value: "20", maxValue: "100" }, price: { totalPrice: -95.2 } },
        ]);
    });

    test("free shipping is a second delivery without positions", () => {
        const { deliveries, lineItems, price, shippingCosts, primaryOrderDeliveryId } = build({
            promotionCode: "FREESHIP",
        });
        expect(deliveries).toMatchObject([
            { id: primaryOrderDeliveryId, shippingCosts: { totalPrice: 5.95 } },
            { stateId: "d-shipped", shippingCosts: { totalPrice: -5.95 } },
        ]);
        expect(lineItems).toMatchObject([
            {},
            { price: { totalPrice: 0 }, priceDefinition: { type: "quantity", price: 0 } },
        ]);
        expect(shippingCosts).toMatchObject({ totalPrice: 0 });
        expect(price).toMatchObject({ totalPrice: 238 });
    });

    test("a cancelled order never carries a promotion", () => {
        const { lineItems } = build({ state: "cancelled", promotionCode: "WELCOME10" });
        expect(lineItems).toHaveLength(1);
    });

    test("a completed order can be inserted as in progress, other states stay", () => {
        const options = { completeByTransition: true };
        expect(build({}, options).stateId).toBe("o-progress");
        expect(build({ state: "open" }, options).stateId).toBe("o-open");
    });

    test("fields newer than 6.6 only when the shop has them", () => {
        const comment = { internalComment: "Call back", customerComment: "Ring twice" };
        const on = (version: string): Record<string, unknown> =>
            build(comment, { shopware: ShopwareCapabilities.fromVersion(version) });

        const old = on("6.6.10.0");
        expect(old).toHaveProperty("customerComment", "Ring twice");
        expect(old).not.toHaveProperty("internalComment");
        expect(old).not.toHaveProperty("primaryOrderDeliveryId");

        expect(on("6.7.0.0")).toHaveProperty("internalComment", "Call back");
        expect(on("6.7.0.0")).not.toHaveProperty("primaryOrderDeliveryId");

        const current = on("6.7.1.0");
        const [transactionId] = rowIds(current.transactions);
        expect(current.primaryOrderTransactionId).toBe(transactionId);
    });

    test("leaves out unknown tags and promotions", () => {
        expect(build({ tags: ["Gift", "Unknown"] }).tags).toEqual([{ id: "tag-gift" }]);
        expect(build({ tags: ["Unknown"] })).not.toHaveProperty("tags");

        const without = { ...references, findPromotion: () => undefined };
        const row = build({ promotionCode: "WELCOME10" }, { references: without });
        expect(row.lineItems).toHaveLength(1);
    });

    test("fails when the customer or a product is missing", () => {
        const without = { ...references, findBuyer: () => undefined };
        expect(() => build({}, { references: without })).toThrow("customer not found");
        expect(() => build({ items: [{ productId: "gone", quantity: 1 }] })).toThrow(
            "product gone not found"
        );
    });
});

describe("findVariantByOptions", () => {
    const small = {
        id: "small",
        options: [
            { group: "Color", option: "Black" },
            { group: "Size", option: "S" },
        ],
    };
    const variants = [{ id: "plain", options: [] }, small];

    test("ignores order, case and outer spaces", () => {
        const options = [
            { group: "size", option: "s " },
            { group: "Color", option: "black" },
        ];
        expect(findVariantByOptions(variants, options)).toBe(small);
    });

    test("needs all options", () => {
        expect(
            findVariantByOptions(variants, [{ group: "Color", option: "Black" }])
        ).toBeUndefined();
    });
});
