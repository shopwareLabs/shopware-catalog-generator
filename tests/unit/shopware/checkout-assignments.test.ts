import { describe, expect, test } from "bun:test";

import {
    isGeneratedSalesChannel,
    missingAssignments,
    rootCategoryName,
    withDefaults,
    worksWithoutSetup,
} from "../../../src/shopware/checkout-assignments.js";

const CORE = "Shopware\\Core\\Checkout\\Payment\\Cart\\PaymentHandler\\";
const DEFAULTS = { paymentMethodId: "pay", shippingMethodId: "ship", countryId: "us" };

describe("worksWithoutSetup", () => {
    test.each(["InvoicePayment", "PrePayment", "CashPayment", "DefaultPayment"])(
        "accepts the core handler %s",
        (handler) => {
            expect(worksWithoutSetup(`${CORE}${handler}`)).toBe(true);
        }
    );

    test.each([
        ["direct debit", `${CORE}DebitPayment`],
        ["a plugin", "Swag\\PayPal\\Checkout\\Payment\\PayPalPaymentHandler"],
        ["an app", "app\\DemoPayments_card"],
        ["an empty handler", ""],
        ["no handler", undefined],
    ])("rejects %s", (_label, handler) => {
        expect(worksWithoutSetup(handler)).toBe(false);
    });
});

describe("isGeneratedSalesChannel", () => {
    test("recognises the root category the generator creates", () => {
        expect(rootCategoryName("beauty")).toBe("Beauty Demo-Store");
        expect(isGeneratedSalesChannel("Beauty", "Beauty Demo-Store")).toBe(true);
    });

    test("rejects another or a missing root category or name", () => {
        expect(isGeneratedSalesChannel("Beauty", "Home")).toBe(false);
        expect(isGeneratedSalesChannel("Beauty", "Music Demo-Store")).toBe(false);
        expect(isGeneratedSalesChannel("Beauty", undefined)).toBe(false);
        expect(isGeneratedSalesChannel(undefined, " Demo-Store")).toBe(false);
    });
});

describe("withDefaults", () => {
    test("puts the defaults first without duplicates", () => {
        const available = {
            paymentMethods: ["invoice", "pay"],
            shippingMethods: ["express"],
            countries: [],
        };
        expect(withDefaults(DEFAULTS, available)).toEqual({
            paymentMethods: ["pay", "invoice"],
            shippingMethods: ["ship", "express"],
            countries: ["us"],
        });
    });
});

describe("missingAssignments", () => {
    const available = {
        paymentMethods: ["pay", "invoice"],
        shippingMethods: ["ship", "express"],
        countries: ["us", "de"],
    };

    test("returns only what is not assigned yet", () => {
        const salesChannel = {
            ...DEFAULTS,
            paymentMethods: [{ id: "pay" }, { id: "paypal" }],
            shippingMethods: [{ id: "ship" }, { id: "express" }],
            countries: [{ id: "us" }],
        };
        expect(missingAssignments(salesChannel, available)).toEqual({
            paymentMethods: ["invoice"],
            shippingMethods: [],
            countries: ["de"],
        });
    });

    test("treats unloaded associations as empty", () => {
        expect(missingAssignments(DEFAULTS, available)).toEqual(available);
    });
});
