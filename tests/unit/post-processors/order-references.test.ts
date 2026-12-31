import { describe, expect, test } from "bun:test";

import type { LoadedOrderReferences } from "../../../src/post-processors/order-references.js";
import type { BlueprintOrder } from "../../../src/types/index.js";

import {
    hasAllReferences,
    loadOrderReferences,
    referencesForOrder,
} from "../../../src/post-processors/order-references.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import { MockApiHelpers } from "../../mocks/index.js";

const PAYMENT_HANDLERS = "Shopware\\Core\\Checkout\\Payment\\Cart\\PaymentHandler\\";
const price = [{ currencyId: "eur", net: 10, gross: 11.9 }];

const ENTIRE_COUNTRY = { technicalName: "entire_country" };

const parent = {
    id: "prod-1",
    productNumber: "AI-1",
    name: null,
    price,
    taxId: "standard",
};

function variantRow(id: string, options: Array<[string, string]>, own: object = {}): object {
    return {
        id,
        parentId: "prod-1",
        productNumber: `AI-1.${id}`,
        name: null,
        price: null,
        taxId: null,
        options: options.map(([group, name]) => ({ name, group: { name: group } })),
        ...own,
    };
}

function order(overrides: Partial<BlueprintOrder> = {}): BlueprintOrder {
    return {
        id: "order-1",
        customer: { type: "customer", customerId: "customer-1" },
        daysAgo: 1,
        minuteOfDay: 0,
        state: "open",
        paymentState: "open",
        deliveryState: "open",
        items: [{ productId: "prod-1", variantIndex: 1, quantity: 1 }],
        ...overrides,
    };
}

const STATE_NAMES = {
    "order.state": "open in_progress completed cancelled",
    "order_transaction.state":
        "open authorized paid paid_partially refunded reminded failed cancelled",
    "order_delivery.state": "open shipped shipped_partially returned cancelled",
};

interface Shop {
    products?: object[];
    variants?: object[];
    customers?: object[];
    promotions?: object[];
    salesChannel?: object;
}

async function load(shop: Shop, orders = [order()]): Promise<LoadedOrderReferences> {
    const mockApi = new MockApiHelpers();
    mockApi.getDefaultCurrencyId = async () => "eur";
    mockApi.mockSearchResponse("sales-channel", [
        {
            languageId: "language",
            currencyId: "eur",
            paymentMethodId: "default-payment",
            shippingMethodId: "default-shipping",
            ...shop.salesChannel,
        },
    ]);
    mockApi.mockSearchResponse(
        "state-machine-state",
        Object.entries(STATE_NAMES).flatMap(([machine, names]) =>
            names.split(" ").map((technicalName) => ({
                id: `${machine}:${technicalName}`,
                technicalName,
                stateMachine: { technicalName: machine },
            }))
        )
    );
    mockApi.mockSearchResponse("tax", [
        {
            id: "standard",
            taxRate: 19,
            rules: [
                { taxRate: 20, countryId: "at", activeFrom: "2020-01-01", type: ENTIRE_COUNTRY },
                { taxRate: 18, countryId: "at", activeFrom: null, type: ENTIRE_COUNTRY },
                { taxRate: 25, countryId: "at", activeFrom: "2999-01-01", type: ENTIRE_COUNTRY },
                { taxRate: 1, countryId: "us", type: { technicalName: "zip_code" } },
            ],
        },
    ]);
    mockApi.mockSearchResponse("customer", shop.customers ?? []);
    mockApi.mockSearchResponse("promotion", shop.promotions ?? []);
    mockApi.mockSearchResponseSequence("product", [shop.products ?? [parent], shop.variants ?? []]);

    const product = createTestProduct({
        name: "Planned name",
        metadata: {
            isVariant: true,
            variantConfigs: [
                { group: "Color", selectedOptions: ["Black", "White"], priceModifiers: {} },
            ],
        },
    });
    const { context } = createTestContext({
        mockApi,
        blueprint: { ...createTestBlueprint(), products: [product] },
    });
    return loadOrderReferences(context, orders);
}

describe("findProduct", () => {
    const white = { productId: "prod-1", variantIndex: 1, quantity: 1 };

    test("finds a variant by its options and inherits name, price and tax", async () => {
        const { shared } = await load({
            variants: [
                variantRow("black", [["Color", "Black"]]),
                variantRow("white", [["Color", "white"]]),
            ],
        });
        expect(shared.findProduct(white)).toEqual({
            id: "white",
            productNumber: "AI-1.white",
            name: "Planned name",
            price: { net: 10, gross: 11.9 },
            taxRate: 19,
            countryTaxRates: new Map([["at", 20]]),
            parentId: "prod-1",
            options: [{ group: "Color", option: "white" }],
        });
    });

    test("uses the variant's own price", async () => {
        const own = { price: [{ currencyId: "eur", net: 20, gross: 23.8 }] };
        const { shared } = await load({
            variants: [variantRow("white", [["Color", "White"]], own)],
        });
        expect(shared.findProduct(white)?.price).toEqual({ net: 20, gross: 23.8 });
    });

    test("accepts another group name only for a single match", async () => {
        const renamed = variantRow("a", [["Colour", "White"]]);
        const single = await load({ variants: [renamed] });
        expect(single.shared.findProduct(white)?.id).toBe("a");

        const ambiguous = await load({
            variants: [renamed, variantRow("b", [["Shade", "White"]])],
        });
        expect(ambiguous.shared.findProduct(white)).toBeUndefined();
    });

    test("never returns the parent of variants", async () => {
        const { shared } = await load({ variants: [variantRow("white", [["Color", "White"]])] });
        expect(shared.findProduct({ productId: "prod-1", quantity: 1 })).toBeUndefined();
    });

    test("returns nothing for a missing variant, product or price", async () => {
        expect((await load({})).shared.findProduct(white)).toBeUndefined();
        expect((await load({ products: [] })).shared.findProduct(white)).toBeUndefined();
        const free = await load({ products: [{ ...parent, price: [] }] });
        expect(free.shared.findProduct({ productId: "prod-1", quantity: 1 })).toBeUndefined();
    });
});

describe("findBuyer", () => {
    const address = {
        id: "address",
        firstName: "Ada",
        lastName: "Example",
        street: "Street 1",
        zipcode: "1",
        city: "Town",
        countryId: "country",
        company: null,
        phoneNumber: null,
    };
    const row = {
        id: "customer-1",
        salesChannelId: "sc-123",
        customerNumber: "DEMO-1",
        email: "Ada@test.example",
        firstName: "Ada",
        lastName: "Example",
        salutationId: null,
        company: "Example Ltd",
        password: "secret",
        group: { displayGross: false },
        defaultBillingAddress: address,
        defaultShippingAddress: { ...address, street: "Street 2" },
    };

    test("maps only the fields of an order and the tax state of the group", async () => {
        const { shared } = await load({ customers: [row] });
        const { id: _id, company: _company, phoneNumber: _phone, ...expected } = address;
        expect(shared.findBuyer({ type: "customer", customerId: "customer-1" })).toEqual({
            id: "customer-1",
            customerNumber: "DEMO-1",
            email: "Ada@test.example",
            firstName: "Ada",
            lastName: "Example",
            company: "Example Ltd",
            taxState: "net",
            billingAddress: expected,
            shippingAddress: { ...expected, street: "Street 2" },
        });
    });

    test("finds a demo login by email", async () => {
        const ref = { type: "demo-login" as const, email: "ada@test.example" };
        const { shared } = await load({ customers: [row] }, [order({ customer: ref })]);
        expect(shared.findBuyer(ref)?.id).toBe("customer-1");
    });

    test("ignores customers without a billing address", async () => {
        const loaded = await load({ customers: [{ ...row, defaultBillingAddress: null }] });
        expect(hasAllReferences(order(), loaded)).toBe(false);
    });
});

describe("findPromotion", () => {
    test("returns the promotion with its discount", async () => {
        const { shared } = await load(
            {
                promotions: [
                    { id: "promotion", code: "CODE", discounts: [{ id: "discount" }] },
                    { id: "empty", code: "EMPTY", discounts: [] },
                ],
            },
            [order({ promotionCode: "CODE" })]
        );
        expect(shared.findPromotion("CODE")).toEqual({
            promotionId: "promotion",
            discountId: "discount",
        });
        expect(shared.findPromotion("EMPTY")).toBeUndefined();
    });
});

describe("referencesForOrder", () => {
    test("picks the same usable method for the same order", async () => {
        const loaded = await load({
            salesChannel: {
                paymentMethods: ["InvoicePayment", "PrePayment", "DebitPayment"].map((name) => ({
                    id: name,
                    active: true,
                    handlerIdentifier: `${PAYMENT_HANDLERS}${name}`,
                })),
            },
        });
        expect(loaded.paymentMethodIds).toEqual(["InvoicePayment", "PrePayment"]);

        const picks = Array.from(
            { length: 40 },
            (_, i) => referencesForOrder(order({ id: `order-${i}` }), loaded).paymentMethodId
        );
        expect(new Set(picks).size).toBe(2);
        expect(referencesForOrder(order({ id: "order-0" }), loaded).paymentMethodId).toBe(
            picks[0] ?? ""
        );
    });

    test("falls back to the defaults of the SalesChannel", async () => {
        const references = referencesForOrder(order(), await load({}));
        expect(references.paymentMethodId).toBe("default-payment");
        expect(references.shippingMethod).toEqual({
            id: "default-shipping",
            price: { net: 0, gross: 0 },
        });
    });
});
