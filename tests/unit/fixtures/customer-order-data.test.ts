import { describe, expect, test } from "bun:test";

import {
    CUSTOMER_COUNTRIES,
    ORDER_HOUR_WEIGHTS,
    ORDER_STATE_COMBINATIONS,
} from "../../../src/fixtures/index.js";

const ZIPCODE_PATTERNS: Record<string, RegExp> = {
    DE: /^\d{5}$/,
    US: /^\d{5}$/,
    AT: /^\d{4}$/,
    CH: /^\d{4}$/,
    NL: /^\d{4} [A-Z]{2}$/,
    FR: /^\d{5}$/,
    GB: /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/,
};

describe("CUSTOMER_COUNTRIES", () => {
    test("have valid postcodes, street patterns and names", () => {
        for (const country of CUSTOMER_COUNTRIES) {
            const pattern = ZIPCODE_PATTERNS[country.countryIso] ?? /^$/;
            for (const { zipcode } of country.cities) expect(zipcode).toMatch(pattern);
            expect(country.streets.every((street) => street.includes("{n}"))).toBe(true);
            expect(country.firstNames.mr.length).toBeGreaterThan(0);
            expect(country.firstNames.mrs.length).toBeGreaterThan(0);
            expect(country.lastNames.length).toBeGreaterThan(0);
        }
    });
});

describe("order fixtures", () => {
    test("state combinations are unique", () => {
        const keys = ORDER_STATE_COMBINATIONS.map((combination) =>
            [combination.state, combination.paymentState, combination.deliveryState].join("/")
        );
        expect(new Set(keys).size).toBe(keys.length);
    });

    test("states fit together", () => {
        for (const { state, paymentState, deliveryState } of ORDER_STATE_COMBINATIONS) {
            if (state === "open") expect(deliveryState).toBe("open");
            if (state === "cancelled") expect(deliveryState).toBe("cancelled");
            if (state !== "completed") continue;
            expect(["paid", "refunded"]).toContain(paymentState);
            expect(["shipped", "returned"]).toContain(deliveryState);
        }
    });

    test("one weight per hour", () => {
        expect(ORDER_HOUR_WEIGHTS).toHaveLength(24);
    });
});
