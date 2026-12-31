import { describe, expect, test } from "bun:test";

import { deleteStoreDependents, findStoreDependents } from "../../../src/shopware/index.js";
import { createFakeOrderShop, type FakeOrderShop } from "../../helpers/fake-order-shop.js";

/** Every entity once in the store and once in another one */
function shopWithTwoStores(): FakeOrderShop {
    const rows = (prefix: string): Array<{ id: string; salesChannelId: string }> => [
        { id: `${prefix}-mine`, salesChannelId: "sc" },
        { id: `${prefix}-other`, salesChannelId: "sc-other" },
    ];
    return createFakeOrderShop({
        order: rows("o"),
        customer: rows("c"),
        "newsletter-recipient": rows("n"),
        "product-review": rows("r"),
    });
}

describe("store dependents", () => {
    test("finds only rows of the SalesChannel", async () => {
        const found = await findStoreDependents(shopWithTwoStores().api, "sc");

        expect(found.orders.map((order) => order.id)).toEqual(["o-mine"]);
        expect(found.customers.map((customer) => customer.id)).toEqual(["c-mine"]);
        expect(found.newsletterRecipientIds).toEqual(["n-mine"]);
        expect(found.reviewIds).toEqual(["r-mine"]);
    });

    test("deletes orders before customers and never another store's rows", async () => {
        const shop = shopWithTwoStores();

        const result = await deleteStoreDependents(shop.api, "sc");

        expect(result).toEqual({
            orders: 1,
            customers: 1,
            newsletterRecipients: 1,
            reviews: 1,
            errors: [],
        });
        expect(shop.writes).toEqual([
            "order:o-mine",
            "customer:c-mine",
            "newsletter-recipient:n-mine",
            "product-review:r-mine",
        ]);
        expect(shop.skippedFlows.every(Boolean)).toBe(true);
    });

    test("keeps the customers when an order could not be deleted", async () => {
        const shop = shopWithTwoStores();
        shop.failing.push("order:");

        const result = await deleteStoreDependents(shop.api, "sc");

        expect(result.errors).toHaveLength(1);
        expect(shop.writes).toEqual([]);
    });

    test("reports customers that stay and goes on", async () => {
        const shop = shopWithTwoStores();
        shop.failing.push("customer:");

        const result = await deleteStoreDependents(shop.api, "sc");

        expect(result.customers).toBe(0);
        expect(result.reviews).toBe(1);
        expect(result.errors).toEqual(["Customers not deleted: customer:c-mine failed"]);
    });
});
