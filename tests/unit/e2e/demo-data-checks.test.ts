import { describe, expect, test } from "bun:test";

import type { BlueprintCustomer, BlueprintOrder } from "../../../src/types/index.js";
import type { OrderRow } from "../../e2e/checks/demo-data-checks.js";
import type { FeatureCheckContext, FeatureCheckOutcome } from "../../e2e/checks/types.js";

import { ShopwareCapabilities } from "../../../src/shopware/index.js";
import { DEMO_DATA_CHECKS, orderProblem } from "../../e2e/checks/demo-data-checks.js";
import { createTestBlueprint } from "../../helpers/blueprint-factory.js";
import { createMockDataCache } from "../../mocks/index.js";

const CUSTOMER: BlueprintCustomer = {
    id: "c1",
    email: "a@test.example",
    firstName: "A",
    lastName: "B",
    salutationKey: "mr",
    group: "default",
    billingAddress: { street: "S 1", zipcode: "1", city: "C", countryIso: "DE" },
    active: true,
    guest: false,
    tags: [],
    signedUpDaysAgo: 10,
};

function plannedOrder(overrides: Partial<BlueprintOrder> = {}): BlueprintOrder {
    return {
        id: "o1",
        customer: { type: "customer", customerId: "c1" },
        daysAgo: 1,
        minuteOfDay: 600,
        state: "completed",
        paymentState: "paid",
        deliveryState: "shipped",
        items: [{ productId: "p1", quantity: 1 }],
        ...overrides,
    };
}

function orderRow(overrides: Partial<OrderRow> = {}): OrderRow {
    return {
        id: "o1",
        orderNumber: "DEMO-1",
        amountTotal: 25,
        amountNet: 21,
        currencyFactor: 1,
        positionPrice: 20,
        shippingTotal: 5,
        taxStatus: "gross",
        stateMachineState: { technicalName: "completed" },
        lineItems: [{ totalPrice: 22 }, { totalPrice: -2 }],
        ...overrides,
    };
}

interface Shop {
    orders?: OrderRow[];
    customers?: Array<{ id: string; orderCount?: number; orderTotalAmount?: number }>;
}

async function runCheck(
    name: string,
    planned: BlueprintOrder[],
    shop: Shop
): Promise<FeatureCheckOutcome> {
    const context: FeatureCheckContext = {
        api: {
            searchEntities: async <T>(entity: string) =>
                (entity === "order" ? (shop.orders ?? []) : (shop.customers ?? [])) as T[],
        },
        shopware: ShopwareCapabilities.fromVersion("6.7.10.0"),
        salesChannelId: "sc-1",
        salesChannelName: "test-store",
        blueprint: { ...createTestBlueprint(), customers: [CUSTOMER], orders: planned },
        cache: createMockDataCache(),
    };
    const check = DEMO_DATA_CHECKS.find((candidate) => candidate.name === name);
    if (!check) throw new Error(`check ${name} not registered`);
    return check.run(context);
}

describe("orderProblem", () => {
    test("accepts gross and net orders that add up", () => {
        expect(orderProblem(orderRow(), plannedOrder())).toBeNull();
        const net = orderRow({ taxStatus: "net", amountNet: 25, amountTotal: 29.75 });
        expect(orderProblem(net, plannedOrder())).toBeNull();
    });

    test("ignores floating point noise", () => {
        const row = orderRow({
            positionPrice: 0.3,
            shippingTotal: 0,
            amountTotal: 0.3,
            lineItems: [{ totalPrice: 0.1 }, { totalPrice: 0.2 }],
        });
        expect(orderProblem(row, plannedOrder())).toBeNull();
    });

    test("names a wrong state, wrong items and a wrong total", () => {
        const open = orderRow({ stateMachineState: { technicalName: "in_progress" } });
        expect(orderProblem(open, plannedOrder())).toContain("planned completed");
        expect(orderProblem(orderRow({ lineItems: [] }), plannedOrder())).toContain("add up to 0");
        expect(orderProblem(orderRow({ amountTotal: 26 }), plannedOrder())).toContain("not 26");
    });
});

describe("demo data checks", () => {
    test("planned-customers fails when one is missing", async () => {
        expect((await runCheck("planned-customers", [], {})).status).toBe("fail");
        const shop = { customers: [{ id: "c1" }] };
        expect((await runCheck("planned-customers", [], shop)).status).toBe("pass");
    });

    test("orders fails for a missing order of a planned customer", async () => {
        expect((await runCheck("orders", [plannedOrder()], {})).status).toBe("fail");
    });

    test("orders only mentions missing orders of demo logins", async () => {
        const login = plannedOrder({
            id: "o2",
            customer: { type: "demo-login", email: "x@example.com" },
        });
        const result = await runCheck("orders", [plannedOrder(), login], { orders: [orderRow()] });
        expect(result.status).toBe("pass");
        expect(result.detail).toContain("1 of demo logins left out");
    });

    test("customer-totals compares with the completed orders", async () => {
        const orders = [orderRow()];
        const correct = [{ id: "c1", orderCount: 1, orderTotalAmount: 25 }];
        const planned = [plannedOrder()];
        const good = await runCheck("customer-totals", planned, { orders, customers: correct });
        expect(good.status).toBe("pass");

        const empty = [{ id: "c1", orderCount: 0, orderTotalAmount: 0 }];
        const bad = await runCheck("customer-totals", planned, { orders, customers: empty });
        expect(bad.status).toBe("fail");
    });

    test("customer-totals converts the orders to the default currency", async () => {
        const orders = [orderRow({ currencyFactor: 1.25 })];
        const customers = [{ id: "c1", orderCount: 1, orderTotalAmount: 20 }];
        const result = await runCheck("customer-totals", [plannedOrder()], { orders, customers });
        expect(result.status).toBe("pass");
    });

    test("orders and customer-totals are skipped without planned orders", async () => {
        expect((await runCheck("orders", [], {})).status).toBe("skip");
        expect((await runCheck("customer-totals", [], {})).status).toBe("skip");
    });
});
