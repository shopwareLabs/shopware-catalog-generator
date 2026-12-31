import { describe, expect, test } from "bun:test";

import {
    deterministicUUID,
    generateAccessKey,
    generateUUID,
    orderNumberFor,
    productNumberFor,
} from "../../../src/utils/uuid.js";

describe("UUID Utilities", () => {
    describe("generateUUID", () => {
        test("generates 32-character string", () => {
            const uuid = generateUUID();
            expect(uuid.length).toBe(32);
        });

        test("generates only hexadecimal characters", () => {
            const uuid = generateUUID();
            expect(uuid).toMatch(/^[0-9a-f]+$/);
        });

        test("does not contain dashes", () => {
            const uuid = generateUUID();
            expect(uuid).not.toContain("-");
        });

        test("generates unique UUIDs", () => {
            const uuids = new Set<string>();
            for (let i = 0; i < 100; i++) {
                uuids.add(generateUUID());
            }
            expect(uuids.size).toBe(100);
        });
    });

    describe("generateAccessKey", () => {
        test("matches the Shopware sales channel key format", () => {
            // AccessKeyHelper::getOrigin() routes by the first 4 characters and rejects unknown prefixes
            expect(generateAccessKey()).toMatch(/^SWSC[A-Z0-9]{22}$/);
        });

        test("generates unique access keys", () => {
            const keys = new Set<string>();
            for (let i = 0; i < 100; i++) {
                keys.add(generateAccessKey());
            }
            expect(keys.size).toBe(100);
        });
    });
});

describe("productNumberFor", () => {
    test("is a short, stable SKU per product ID", () => {
        const id = "6983876ffa958570074dbbb3f42df4da";
        expect(productNumberFor(id)).toMatch(/^AI-[0-9A-Z]{10}$/);
        expect(productNumberFor(id)).toBe(productNumberFor(id));
        expect(productNumberFor(id)).not.toBe(productNumberFor("c3d0f9983a2422ff7165803e7bdd7213"));
    });

    test("has no collisions across 100k product IDs", () => {
        const numbers = new Set(
            Array.from({ length: 100_000 }, (_, i) => productNumberFor(deterministicUUID(`p${i}`)))
        );
        expect(numbers.size).toBe(100_000);
    });
});

describe("orderNumberFor", () => {
    test("is stable per order ID and has its own prefix", () => {
        const id = "6983876ffa958570074dbbb3f42df4da";
        expect(orderNumberFor(id)).toMatch(/^DEMO-[0-9A-Z]{10}$/);
        expect(orderNumberFor(id)).toBe(orderNumberFor(id));
        expect(orderNumberFor(id)).not.toBe(orderNumberFor("c3d0f9983a2422ff7165803e7bdd7213"));
    });
});
