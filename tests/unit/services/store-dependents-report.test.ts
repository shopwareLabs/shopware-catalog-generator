import { describe, expect, test } from "bun:test";

import type { StoreDependents } from "../../../src/shopware/index.js";

import { DEMO_CUSTOMERS } from "../../../src/fixtures/index.js";
import { storeDependentLines } from "../../../src/services/store-dependents-report.js";

const found = (overrides: Partial<StoreDependents>): StoreDependents => ({
    orders: [],
    customers: [],
    newsletterRecipientIds: [],
    reviewIds: [],
    ...overrides,
});

describe("storeDependentLines", () => {
    test("lists orders and customers added by hand, not the generated ones", () => {
        const lines = storeDependentLines(
            found({
                orders: [
                    { id: "o1", orderNumber: "DEMO-ABC" },
                    { id: "o2", orderNumber: "10001" },
                ],
                customers: [
                    { id: "c1", customerNumber: "DEMO-GARDEN-1001", email: "a@example.com" },
                    { id: "c2", customerNumber: "20001", email: DEMO_CUSTOMERS[0]?.email },
                    { id: "c3", customerNumber: "20002", email: "real@example.org" },
                ],
                newsletterRecipientIds: ["n1"],
                reviewIds: ["r1", "r2"],
            }),
            null
        );

        expect(lines).toEqual([
            "Deleted with the SalesChannel:",
            "  Orders: 2 (1 added by hand)",
            "  Customers: 3 (1 added by hand)",
            "  Newsletter recipients: 1",
            "  Reviews: 2",
            "  Orders added by hand:",
            "    - 10001",
            "  Customers added by hand:",
            "    - 20002 (real@example.org)",
        ]);
    });

    test("falls back to the ID and shortens long lists", () => {
        const orders = Array.from({ length: 53 }, (_, i) => ({ id: `o${i}` }));

        const lines = storeDependentLines(found({ orders }), null);

        expect(lines).toContain("    - o49");
        expect(lines).not.toContain("    - o50");
        expect(lines).toContain("    ... and 3 more");
    });
});
