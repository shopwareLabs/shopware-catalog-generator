import { describe, expect, test } from "bun:test";

import type { BlueprintOrder, HydratedBlueprint } from "../../../src/types/index.js";

import { DEMO_CUSTOMERS } from "../../../src/fixtures/index.js";
import { cleanupProcessors, registry } from "../../../src/post-processors/index.js";
import { OrderProcessor } from "../../../src/post-processors/order-processor.js";
import { orderNumberFor } from "../../../src/utils/index.js";
import { createTestBlueprint, createTestProduct } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";
import { MockApiHelpers } from "../../mocks/index.js";

const SALES_CHANNEL_ID = "sc-123";
const LOGIN_EMAIL = DEMO_CUSTOMERS[0]?.email ?? "";

const STATES = {
    "order.state": ["open", "in_progress", "completed", "cancelled"],
    "order_transaction.state": [
        "open",
        "authorized",
        "paid",
        "paid_partially",
        "refunded",
        "reminded",
        "failed",
        "cancelled",
    ],
    "order_delivery.state": ["open", "shipped", "shipped_partially", "returned", "cancelled"],
};

function stateRows(): unknown[] {
    return Object.entries(STATES).flatMap(([machine, states]) =>
        states.map((technicalName) => ({
            id: `${machine}:${technicalName}`,
            technicalName,
            stateMachine: { technicalName: machine },
        }))
    );
}

const address = {
    id: "address",
    customerId: "customer-1",
    firstName: "Ada",
    lastName: "Example",
    street: "Main Street 1",
    zipcode: "12345",
    city: "Sampletown",
    countryId: "country",
    company: null,
};

function customer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: "customer-1",
        salesChannelId: SALES_CHANNEL_ID,
        customerNumber: "DEMO-1001",
        email: "ada@test.example",
        firstName: "Ada",
        lastName: "Example",
        group: { displayGross: true },
        defaultBillingAddress: address,
        defaultShippingAddress: null,
        ...overrides,
    };
}

const price = [
    { currencyId: "other", net: 1, gross: 1 },
    { currencyId: "eur", net: 100, gross: 119 },
];
const productRow = {
    id: "prod-1",
    productNumber: "AI-1",
    name: "Shop name",
    price,
    taxId: "standard",
};

const salesChannel = {
    languageId: "language",
    currencyId: "usd",
    currency: { factor: 2 },
    paymentMethodId: "default-payment",
    shippingMethodId: "default-shipping",
    paymentMethods: [
        {
            id: "invoice",
            active: true,
            handlerIdentifier:
                "Shopware\\Core\\Checkout\\Payment\\Cart\\PaymentHandler\\InvoicePayment",
        },
        { id: "plugin", active: true, handlerIdentifier: "Vendor\\Plugin\\Handler" },
    ],
    shippingMethods: [
        {
            id: "express",
            active: true,
            prices: [
                { quantityStart: 10, currencyPrice: [{ currencyId: "eur", net: 1, gross: 1 }] },
                { quantityStart: 0, currencyPrice: [{ currencyId: "eur", net: 5, gross: 5.95 }] },
            ],
        },
        { id: "inactive", active: false, prices: [] },
    ],
};

function order(overrides: Partial<BlueprintOrder> = {}): BlueprintOrder {
    return {
        id: "order-1",
        customer: { type: "customer", customerId: "customer-1" },
        daysAgo: 7,
        minuteOfDay: 600,
        state: "completed",
        paymentState: "paid",
        deliveryState: "shipped",
        items: [{ productId: "prod-1", quantity: 1 }],
        ...overrides,
    };
}

function blueprintWith(
    orders: BlueprintOrder[] | undefined,
    overrides: Partial<HydratedBlueprint> = {}
): HydratedBlueprint {
    return { ...createTestBlueprint(), products: [createTestProduct()], orders, ...overrides };
}

/** Shop with one customer, one product and no orders */
function shopApi(): MockApiHelpers {
    const api = new MockApiHelpers();
    api.mockSearchResponse("sales-channel", [salesChannel]);
    api.mockSearchResponse("state-machine-state", stateRows());
    api.mockSearchResponse("tax", [{ id: "standard", taxRate: 19 }]);
    api.mockSearchResponse("customer", [customer()]);
    api.mockSearchResponseSequence("product", [[productRow], []]);
    api.getDefaultCurrencyId = async () => "eur";
    return api;
}

interface SyncCall {
    entity: string;
    action: string;
    payload: Array<Record<string, unknown>>;
    skipFlows: boolean;
}

function syncCalls(api: MockApiHelpers, entity: string): SyncCall[] {
    return api.getCallsByEndpoint("_action/sync").flatMap(({ body, options }) =>
        Object.values(body as Record<string, Omit<SyncCall, "skipFlows">>)
            .filter((operation) => operation.entity === entity)
            .map((operation) => ({ ...operation, skipFlows: options?.skipFlows === true }))
    );
}

/** Orders deleteOrders() finds; they have no documents, versions or history */
function mockExistingOrders(api: MockApiHelpers, ids: string[]): void {
    api.setDefaultPostResponse({ data: [], total: 0 });
    api.mockPostResponse("search/order", { data: ids.map((id) => ({ id })), total: ids.length });
}

const writtenOrders = (api: MockApiHelpers): Array<Record<string, unknown>> =>
    syncCalls(api, "order")
        .filter(({ action }) => action === "upsert")
        .flatMap(({ payload }) => payload);

const deletedOrderIds = (api: MockApiHelpers): unknown[] =>
    syncCalls(api, "order")
        .filter(({ action }) => action === "delete")
        .flatMap(({ payload }) => payload.map((row) => row.id));

const transitions = (api: MockApiHelpers): string[] =>
    api.getCallsByEndpoint("/state/complete").map((call) => call.endpoint);

describe("OrderProcessor", () => {
    test("runs after the processors it refers to, once per catalog", () => {
        expect(OrderProcessor.name).toBe("orders");
        expect(OrderProcessor.dependsOn).toEqual(["customers", "variants", "promotions"]);
        expect(registry.get("orders")).toBe(OrderProcessor);
        expect(registry.get("orders")?.perProduct).toBeUndefined();
    });

    describe("process", () => {
        test("does nothing without a plan", async () => {
            const { context, mockApi } = createTestContext({ blueprint: blueprintWith(undefined) });
            const result = await OrderProcessor.process(context);

            expect(result).toMatchObject({ processed: 0, skipped: 0, errors: [] });
            expect(mockApi.getCalls()).toEqual([]);
        });

        test("writes an order with the references of the shop, without flows", async () => {
            const mockApi = shopApi();
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([order()]) });
            const result = await OrderProcessor.process(context);

            expect(result).toMatchObject({ processed: 1, skipped: 0, errors: [] });
            expect(syncCalls(mockApi, "order")).toMatchObject([{ skipFlows: true }]);
            expect(writtenOrders(mockApi)).toMatchObject([
                {
                    id: "order-1",
                    orderNumber: orderNumberFor("order-1"),
                    salesChannelId: SALES_CHANNEL_ID,
                    languageId: "language",
                    currencyId: "usd",
                    currencyFactor: 2,
                    orderCustomer: { customerId: "customer-1" },
                    lineItems: [
                        { productId: "prod-1", label: "Shop name", price: { unitPrice: 238 } },
                    ],
                    deliveries: [{ shippingMethodId: "express" }],
                    transactions: [{ paymentMethodId: "invoice" }],
                },
            ]);
        });

        test("inserts one completed order per customer in progress and completes it", async () => {
            const mockApi = shopApi();
            const orders = [
                order({ id: "open", state: "open" }),
                order({ id: "first" }),
                order({ id: "second" }),
            ];
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith(orders) });
            await OrderProcessor.process(context);

            expect(writtenOrders(mockApi).map((row) => [row.id, row.stateId])).toEqual([
                ["open", "order.state:open"],
                ["first", "order.state:in_progress"],
                ["second", "order.state:completed"],
            ]);
            expect(mockApi.getCallsByEndpoint("/state/")).toEqual([
                {
                    method: "post",
                    endpoint: "_action/order/first/state/complete",
                    body: { sendMail: false },
                    options: { skipFlows: true },
                },
            ]);
        });

        test("looks everything up in bulk", async () => {
            const lookups = async (count: number): Promise<number> => {
                const mockApi = shopApi();
                const orders = Array.from({ length: count }, (_, i) => order({ id: `order-${i}` }));
                const { context } = createTestContext({
                    mockApi,
                    blueprint: blueprintWith(orders),
                });
                const result = await OrderProcessor.process(context);
                expect(result.processed).toBe(count);
                return mockApi.getCallsByEndpoint("search/").length;
            };
            expect(await lookups(50)).toBe(await lookups(1));
        });

        test("skips existing orders", async () => {
            const mockApi = shopApi();
            mockApi.mockSearchResponseSequence<{ id: string }>("order", [
                [{ id: "order-1" }],
                [{ id: "order-1" }],
                [],
            ]);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([order()]) });
            const result = await OrderProcessor.process(context);

            expect(result).toMatchObject({ processed: 0, skipped: 1, errors: [] });
            expect(mockApi.getCallsByEndpoint("_action/")).toEqual([]);
        });

        test("skips an order without its customer or product, writes the others", async () => {
            const mockApi = shopApi();
            const orders = [
                order({ id: "no-customer", customer: { type: "customer", customerId: "gone" } }),
                order({ id: "no-product", items: [{ productId: "gone", quantity: 1 }] }),
                order({ id: "ok" }),
            ];
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith(orders) });
            const result = await OrderProcessor.process(context);

            expect(result).toMatchObject({ processed: 1, skipped: 2, errors: [] });
            expect(writtenOrders(mockApi).map((row) => row.id)).toEqual(["ok"]);
        });

        test("does not use a demo login of another SalesChannel", async () => {
            const mockApi = shopApi();
            mockApi.mockSearchResponse("customer", [
                customer({ email: LOGIN_EMAIL, salesChannelId: "other" }),
            ]);
            const orders = [order({ customer: { type: "demo-login", email: LOGIN_EMAIL } })];
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith(orders) });

            expect(await OrderProcessor.process(context)).toMatchObject({
                processed: 0,
                skipped: 1,
            });
        });

        test("reports a failed chunk, still writes the next one and completes only written orders", async () => {
            const mockApi = shopApi();
            const post = mockApi.post.bind(mockApi);
            let orderSyncs = 0;
            mockApi.post = async (endpoint, body, options) => {
                if (endpoint === "_action/sync" && ++orderSyncs === 1) throw new Error("rejected");
                return post(endpoint, body, options);
            };
            mockApi.mockSearchResponse("customer", [customer(), customer({ id: "customer-2" })]);
            const orders = Array.from({ length: 251 }, (_, i) =>
                order({
                    id: `order-${i}`,
                    customer: {
                        type: "customer",
                        customerId: i === 250 ? "customer-2" : "customer-1",
                    },
                })
            );
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith(orders) });
            const result = await OrderProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0]).toContain("rejected");
            expect(transitions(mockApi)).toEqual(["_action/order/order-250/state/complete"]);
        });

        test("reports failed transitions as one error", async () => {
            const mockApi = shopApi();
            mockApi.mockPostFailure("/state/complete", new Error("transition failed"));
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([order()]) });
            const result = await OrderProcessor.process(context);

            expect(result.processed).toBe(1);
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0]).toContain("1 of 1 demo orders not completed");
        });

        test("reports a missing order state", async () => {
            const mockApi = shopApi();
            mockApi.mockSearchResponse("state-machine-state", []);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([order()]) });
            const result = await OrderProcessor.process(context);

            expect(result.errors[0]).toContain('State "open" of "order.state" not found');
            expect(writtenOrders(mockApi)).toEqual([]);
        });
    });

    describe("interrupted run", () => {
        const inProgress = {
            id: "order-1",
            deliveries: [{ id: "delivery" }],
            transactions: [{ id: "transaction" }],
        };

        async function rerun(
            history: Array<{ referencedId: string }>,
            planned = order()
        ): Promise<MockApiHelpers> {
            const mockApi = shopApi();
            mockApi.mockSearchResponseSequence<{ id: string }>("order", [
                [{ id: "order-1" }],
                [{ id: "order-1" }],
                [inProgress],
            ]);
            mockApi.mockSearchResponse("state-machine-history", history);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([planned]) });
            await OrderProcessor.process(context);
            return mockApi;
        }

        test("completes an order nobody has changed", async () => {
            const mockApi = await rerun([]);
            expect(transitions(mockApi)).toEqual(["_action/order/order-1/state/complete"]);
            expect(writtenOrders(mockApi)).toEqual([]);

            const filters = mockApi
                .getCallsByEndpoint("search/order")
                .map((call) => JSON.stringify(call.body));
            expect(filters[2]).toContain('"field":"updatedAt","value":null');
            expect(filters[2]).toContain(
                '"field":"stateMachineState.technicalName","value":"in_progress"'
            );
        });

        test.each(["order-1", "delivery", "transaction"])(
            "leaves an order alone when %s has a state history",
            async (referencedId) => {
                expect(transitions(await rerun([{ referencedId }]))).toEqual([]);
            }
        );

        test("leaves an order alone that is not planned as completed", async () => {
            const mockApi = await rerun([], order({ state: "in_progress" }));
            expect(transitions(mockApi)).toEqual([]);
        });
    });

    describe("changed plan", () => {
        test("deletes our unplanned orders before the upload", async () => {
            const mockApi = shopApi();
            mockApi.mockSearchResponseSequence("order", [[{ id: "old" }], []]);
            mockExistingOrders(mockApi, ["old"]);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([order()]) });
            const result = await OrderProcessor.process(context);

            expect(result.errors).toEqual([]);
            expect(syncCalls(mockApi, "order").map(({ action }) => action)).toEqual([
                "delete",
                "upsert",
            ]);
            expect(deletedOrderIds(mockApi)).toEqual(["old"]);

            const [search] = mockApi.getCallsByEndpoint("search/order");
            expect(search?.body).toMatchObject({
                _filters: [
                    { type: "equals", field: "salesChannelId", value: SALES_CHANNEL_ID },
                    {
                        type: "multi",
                        operator: "or",
                        queries: [{ type: "prefix", field: "orderNumber", value: "DEMO-" }],
                    },
                ],
            });
        });

        test("an empty plan deletes all of our orders", async () => {
            const mockApi = shopApi();
            mockApi.mockSearchResponse("order", [{ id: "old" }]);
            mockExistingOrders(mockApi, ["old"]);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith([]) });
            await OrderProcessor.process(context);

            expect(deletedOrderIds(mockApi)).toEqual(["old"]);
        });
    });

    test("a dry run writes nothing", async () => {
        const mockApi = shopApi();
        mockApi.mockSearchResponseSequence<{ id: string }>("order", [
            [{ id: "old" }, { id: "order-1" }],
            [{ id: "order-1" }],
            [{ id: "order-1" }],
        ]);
        mockExistingOrders(mockApi, ["old"]);
        const orders = [order(), order({ id: "new", tags: ["Gift"] })];
        const { context } = createTestContext({
            mockApi,
            dryRun: true,
            blueprint: blueprintWith(orders),
        });
        const result = await OrderProcessor.process(context);

        expect(result).toMatchObject({ processed: 0, skipped: 1, errors: [] });
        expect(mockApi.getCallsByEndpoint("_action/")).toEqual([]);
    });

    describe("cleanup", () => {
        test("deletes our orders without a cached plan", async () => {
            const mockApi = new MockApiHelpers();
            mockApi.mockSearchResponse("order", [{ id: "order-1" }]);
            mockExistingOrders(mockApi, ["order-1"]);
            const { context } = createTestContext({ mockApi, blueprint: blueprintWith(undefined) });
            const result = await OrderProcessor.cleanup(context);

            expect(result).toMatchObject({ name: "orders", deleted: 1, errors: [] });
            expect(deletedOrderIds(mockApi)).toEqual(["order-1"]);
        });

        test("also searches the planned IDs", async () => {
            const { context, mockApi } = createTestContext({ blueprint: blueprintWith([order()]) });
            await OrderProcessor.cleanup(context);

            const [search] = mockApi.getCallsByEndpoint("search/order");
            expect(JSON.stringify(search?.body)).toContain(
                '{"type":"equalsAny","field":"id","value":["order-1"]}'
            );
        });

        test("a dry run reports the real count and writes nothing", async () => {
            const mockApi = new MockApiHelpers();
            mockApi.mockSearchResponse("order", [{ id: "a" }, { id: "b" }]);
            mockExistingOrders(mockApi, ["a", "b"]);
            const { context } = createTestContext({
                mockApi,
                dryRun: true,
                blueprint: blueprintWith(undefined),
            });

            expect(await OrderProcessor.cleanup(context)).toMatchObject({ deleted: 2, errors: [] });
            expect(mockApi.getCallsByEndpoint("_action/")).toEqual([]);
        });

        test("reports a failed lookup", async () => {
            const mockApi = new MockApiHelpers();
            mockApi.searchEntities = async () => {
                throw new Error("shop is down");
            };
            const { context } = createTestContext({ mockApi });

            expect((await OrderProcessor.cleanup(context)).errors).toEqual([
                "Order cleanup failed: shop is down",
            ]);
        });

        test("runs before the cleanup of the customers", async () => {
            const { context } = createTestContext({ dryRun: true });
            const results = await cleanupProcessors(context, ["customers", "orders"]);

            expect(results.map((result) => result.name)).toEqual(["orders", "customers"]);
        });
    });
});
