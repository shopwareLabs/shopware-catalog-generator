import { describe, expect, test } from "bun:test";

import {
    planCustomers,
    resolveSignUpDate,
    startOfDayUtc,
} from "../../../src/blueprint/customers.js";
import { DEMO_CUSTOMERS } from "../../../src/fixtures/index.js";

const NOW = new Date("2026-12-23T09:30:00Z");

describe("planCustomers", () => {
    const customers = planCustomers("music", 500);

    test("returns the same customers for the same store", () => {
        expect(planCustomers("music", 500)).toEqual(customers);
    });

    test("a larger count keeps the customers of the smaller one", () => {
        expect(customers.slice(0, 50)).toEqual(planCustomers("music", 50));
    });

    test("IDs and emails are unique, also across stores", () => {
        const all = [...customers, ...planCustomers("garden", 500)];
        expect(new Set(all.map((customer) => customer.id)).size).toBe(1000);
        expect(new Set(all.map((customer) => customer.email)).size).toBe(1000);
    });

    test("emails are plain ASCII on a reserved domain and never a demo login", () => {
        const logins = new Set(DEMO_CUSTOMERS.map((login) => login.email));
        for (const { email } of planCustomers("Möbel & Straße", 200)) {
            expect(email).toMatch(/^[a-z0-9-]+\.[a-z0-9-]+@mobel-strasse\.example$/);
            expect(logins.has(email)).toBe(false);
        }
    });

    test("mixes business and private customers, guests and inactive accounts", () => {
        const count = (matches: (customer: (typeof customers)[number]) => boolean): number =>
            customers.filter(matches).length;
        expect(count((customer) => customer.group === "b2b")).toBeGreaterThan(40);
        expect(count((customer) => customer.guest)).toBeGreaterThan(20);
        expect(count((customer) => !customer.active)).toBeGreaterThan(5);
        expect(count((customer) => customer.shippingAddress !== undefined)).toBeGreaterThan(40);
        expect(count((customer) => customer.tags.length > 0)).toBeGreaterThan(40);
    });

    test("only companies are in the B2B group or have a VAT ID", () => {
        const withoutCompany = customers.filter((customer) => customer.company === undefined);
        expect(withoutCompany.every((customer) => customer.group === "default")).toBe(true);
        expect(withoutCompany.every((customer) => customer.vatId === undefined)).toBe(true);
    });

    test("guests are active private customers", () => {
        const guests = customers.filter((customer) => customer.guest);
        expect(guests.every((guest) => guest.active && guest.company === undefined)).toBe(true);
    });

    test("fills every placeholder of the address and VAT ID patterns", () => {
        expect(JSON.stringify(customers)).not.toMatch(/[{]n[}]|#/);
    });

    test("no customers for 0", () => {
        expect(planCustomers("music", 0)).toEqual([]);
    });
});

describe("resolveSignUpDate", () => {
    test("is on the planned day, for guests at its start", () => {
        for (const customer of planCustomers("music", 100)) {
            const date = resolveSignUpDate(customer, NOW);
            const startOfDay = startOfDayUtc(NOW, customer.signedUpDaysAgo);
            expect(startOfDayUtc(date, 0)).toEqual(startOfDay);
            if (customer.guest) expect(date).toEqual(startOfDay);
        }
    });
});
