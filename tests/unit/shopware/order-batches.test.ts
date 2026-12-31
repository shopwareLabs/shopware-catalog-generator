import { describe, expect, test } from "bun:test";

import { planOrderBatches } from "../../../src/shopware/order-batches.js";
import { createFakeOrderShop } from "../../helpers/fake-order-shop.js";

const order = (id: string, customerId: string | null, state = "completed") => ({
    id,
    orderCustomer: customerId ? { customerId } : null,
    stateMachineState: { technicalName: state },
});

const plan = (rows: Array<ReturnType<typeof order>>, ids: string[], size: number) =>
    planOrderBatches(createFakeOrderShop({ order: rows }).api, ids, size);

describe("planOrderBatches", () => {
    test("keeps all orders of a customer in one batch", async () => {
        const rows = [order("1", "a"), order("2", "b"), order("3", "a"), order("4", "b")];

        expect(await plan(rows, ["1", "2", "3", "4"], 3)).toEqual([
            ["1", "3"],
            ["2", "4"],
        ]);
    });

    test("separates customers who keep a completed order", async () => {
        const rows = [order("1", "a"), order("2", "b"), order("hand", "b"), order("3", "a")];

        expect(await plan(rows, ["1", "2", "3"], 10)).toEqual([["1", "3"], ["2"]]);
    });

    test("an open order that stays does not count as kept", async () => {
        const rows = [order("1", "a"), order("2", "b"), order("hand", "b", "open")];

        expect(await plan(rows, ["1", "2"], 10)).toEqual([["1", "2"]]);
    });

    test("a customer with more orders than a batch shares none of them", async () => {
        const rows = [
            order("1", "a"),
            order("2", "b"),
            order("3", "b"),
            order("4", "b"),
            order("5", "c"),
        ];

        expect(await plan(rows, ["1", "2", "3", "4", "5"], 2)).toEqual([
            ["2", "3"],
            ["4"],
            ["1", "5"],
        ]);
    });

    test("includes orders without a customer and skips missing ones", async () => {
        expect(await plan([order("1", null)], ["1", "missing"], 10)).toEqual([["1"]]);
        expect(await plan([], [], 10)).toEqual([]);
    });
});
