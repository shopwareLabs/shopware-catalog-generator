import { describe, expect, test } from "bun:test";

import type { PlannedCustomerRefs } from "../../../src/post-processors/planned-customers.js";
import type { BlueprintCustomer } from "../../../src/types/index.js";
import type { MockApiHelpers } from "../../mocks/index.js";

import { planCustomers, resolveSignUpDate } from "../../../src/blueprint/customers.js";
import { DEMO_CUSTOMERS, DEMO_PASSWORD } from "../../../src/fixtures/demo-customers.js";
import {
    buildPlannedCustomerPayload,
    findOwnCustomerIds,
    hashDemoPassword,
    uploadPlannedCustomers,
} from "../../../src/post-processors/planned-customers.js";
import { createTestBlueprint } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";

const NOW = new Date("2026-12-15T10:00:00Z");

const SHARED = {
    defaultGroupId: "default-group",
    b2bGroupId: "b2b-group",
    paymentMethodId: "payment",
    languageId: "language",
    defaultCountryId: "default-country",
    salutations: new Map([["mr", "sal-mr"]]),
};

const REFS: PlannedCustomerRefs = {
    ...SHARED,
    salesChannelId: "sc-123",
    salesChannelName: "music",
    countries: new Map([["DE", "country-de"]]),
    tags: new Map([["VIP", "tag-vip"]]),
    passwordHash: "hash",
};

const CUSTOMER: BlueprintCustomer = {
    id: "0123456789abcdef0123456789abcdef",
    email: "max.berg@music.example",
    firstName: "Max",
    lastName: "Berg",
    salutationKey: "mr",
    group: "default",
    billingAddress: { street: "Weg 1", zipcode: "12345", city: "Berlin", countryIso: "DE" },
    active: true,
    guest: false,
    tags: ["VIP"],
    signedUpDaysAgo: 40,
};

function build(overrides: Partial<BlueprintCustomer> = {}, index = 0) {
    return buildPlannedCustomerPayload({ ...CUSTOMER, ...overrides }, index, REFS, NOW);
}

function syncedCustomers(mockApi: MockApiHelpers): Array<Record<string, unknown>> {
    return mockApi.getCallsByEndpoint("_action/sync").flatMap((call) => {
        const body = call.body as Record<string, { payload: Array<Record<string, unknown>> }>;
        return body["create-planned-customers"]?.payload ?? [];
    });
}

describe("hashDemoPassword", () => {
    test("returns a bcrypt hash with the prefix PHP recognises", async () => {
        const hash = await hashDemoPassword();

        expect(hash).toMatch(/^\$2y\$10\$.{53}$/);
        expect(await Bun.password.verify(DEMO_PASSWORD, hash.replace("$2y$", "$2b$"))).toBe(true);
    });
});

describe("buildPlannedCustomerPayload", () => {
    test("builds an account with number, dates, tags and the required payment method", () => {
        const payload = build({}, 4);
        const signedUp = resolveSignUpDate(CUSTOMER, NOW).toISOString();

        expect(payload).toMatchObject({
            id: CUSTOMER.id,
            customerNumber: "DEMO-MUSIC-1005",
            salesChannelId: "sc-123",
            groupId: "default-group",
            defaultPaymentMethodId: "payment",
            languageId: "language",
            salutationId: "sal-mr",
            accountType: "private",
            active: true,
            guest: false,
            createdAt: signedUp,
            firstLogin: signedUp,
            password: "hash",
            tags: [{ id: "tag-vip" }],
        });
        expect(String(payload.lastLogin) >= signedUp).toBe(true);
        expect(String(payload.lastLogin) <= NOW.toISOString()).toBe(true);
    });

    test("gives guests neither a password nor a last login", () => {
        const payload = build({ guest: true, tags: [] });

        expect(payload.guest).toBe(true);
        expect(payload).not.toHaveProperty("password");
        expect(payload).not.toHaveProperty("lastLogin");
    });

    test("builds a business account in the B2B group", () => {
        const payload = build({ group: "b2b", company: "Berg GmbH", vatId: "DE123456789" });

        expect(payload).toMatchObject({
            groupId: "b2b-group",
            accountType: "business",
            company: "Berg GmbH",
            vatIds: ["DE123456789"],
            addresses: [{ company: "Berg GmbH" }],
        });
    });

    test("uses one address for billing and shipping unless they differ", () => {
        const same = build();
        expect(same.addresses).toHaveLength(1);
        expect(same.defaultShippingAddressId).toBe(same.defaultBillingAddressId);

        const shippingAddress = { ...CUSTOMER.billingAddress, city: "Wien", countryIso: "AT" };
        const other = build({ shippingAddress });
        expect(other.addresses.map((address) => address.id)).toEqual([
            other.defaultBillingAddressId,
            other.defaultShippingAddressId,
        ]);
        // Austria is missing in this shop
        expect(other.addresses.map((address) => address.countryId)).toEqual([
            "country-de",
            "default-country",
        ]);
    });

    test("leaves out a salutation the shop does not have", () => {
        const payload = build({ salutationKey: "not_specified" });

        expect(payload).not.toHaveProperty("salutationId");
        expect(payload.addresses[0]).not.toHaveProperty("salutationId");
    });
});

describe("uploadPlannedCustomers", () => {
    test("skips existing customers and keeps the numbers of the others", async () => {
        const customers = planCustomers("test-store", 4);
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ customers }),
        });
        mockApi.mockSearchResponse("customer", [
            { id: customers[0]?.id, email: customers[0]?.email },
            { id: customers[2]?.id, email: customers[2]?.email },
        ]);

        const result = await uploadPlannedCustomers(context, SHARED);

        expect(result).toEqual({ created: 2, skipped: 2, errors: [] });
        expect(syncedCustomers(mockApi).map((row) => row.customerNumber)).toEqual([
            "DEMO-TEST-STORE-1002",
            "DEMO-TEST-STORE-1004",
        ]);
    });

    test("leaves out accounts whose email another account uses, but not guests", async () => {
        const [a, b, c] = planCustomers("test-store", 3);
        if (!a || !b || !c) throw new Error("expected three customers");
        const customers = [
            { ...a, guest: false },
            { ...b, guest: true },
            { ...c, guest: false },
        ];
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ customers }),
        });
        mockApi.mockSearchResponse("customer", [
            { id: "by-hand-1", email: a.email.toUpperCase(), guest: false },
            { id: "by-hand-2", email: b.email, guest: false },
            { id: "by-hand-3", email: c.email, guest: true },
        ]);

        const result = await uploadPlannedCustomers(context, SHARED);

        expect(result).toEqual({ created: 2, skipped: 1, errors: [] });
        expect(syncedCustomers(mockApi).map((row) => row.id)).toEqual([b.id, c.id]);
    });

    test("writes nothing when every email is in use", async () => {
        const customers = planCustomers("test-store", 1).map((c) => ({ ...c, guest: false }));
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ customers }),
        });
        mockApi.mockSearchResponse("customer", [
            { id: "by-hand", email: customers[0]?.email, guest: false },
        ]);

        expect(await uploadPlannedCustomers(context, SHARED)).toMatchObject({
            created: 0,
            skipped: 1,
        });
        expect(mockApi.getCallsByEndpoint("_action/sync")).toHaveLength(0);
    });

    test("writes nothing when all exist or none are planned", async () => {
        const customers = planCustomers("test-store", 2);
        const all = createTestContext({ blueprint: createTestBlueprint({ customers }) });
        all.mockApi.mockSearchResponse(
            "customer",
            customers.map(({ id }) => ({ id }))
        );
        const none = createTestContext();

        expect(await uploadPlannedCustomers(all.context, SHARED)).toMatchObject({ skipped: 2 });
        expect(await uploadPlannedCustomers(none.context, SHARED)).toMatchObject({ created: 0 });
        expect(all.mockApi.getCallsByEndpoint("_action/sync")).toHaveLength(0);
        expect(none.mockApi.getCalls()).toHaveLength(0);
    });

    test("writes in chunks without flows and reports a rejected chunk", async () => {
        const customers = planCustomers("test-store", 260).map((c) => ({ ...c, tags: [] }));
        const blueprint = createTestBlueprint({ customers });
        const ok = createTestContext({ blueprint });
        const failing = createTestContext({ blueprint });
        failing.mockApi.mockPostFailure("_action/sync", new Error("email in use"));

        expect(await uploadPlannedCustomers(ok.context, SHARED)).toMatchObject({ created: 260 });
        const syncs = ok.mockApi.getCallsByEndpoint("_action/sync");
        expect(syncs.map((call) => call.options)).toEqual([
            { skipFlows: true },
            { skipFlows: true },
        ]);

        const failed = await uploadPlannedCustomers(failing.context, SHARED);
        expect(failed.created).toBe(0);
        expect(failed.errors[0]).toContain("email in use");
    });
});

describe("findOwnCustomerIds", () => {
    test("asks for logins and the number prefix of this SalesChannel without a blueprint", async () => {
        const { context, mockApi } = createTestContext();
        mockApi.mockSearchResponse("customer", [{ id: "c1" }]);

        expect(await findOwnCustomerIds(context)).toEqual(["c1"]);
        expect(mockApi.getCallsByEndpoint("search/customer")[0]?.body).toMatchObject({
            _filters: [
                { type: "equals", field: "salesChannelId", value: "sc-123" },
                {
                    type: "multi",
                    operator: "or",
                    queries: [
                        { field: "email", value: DEMO_CUSTOMERS.map((c) => c.email) },
                        { type: "prefix", field: "customerNumber", value: "DEMO-TEST-STORE-" },
                    ],
                },
            ],
        });
    });

    test("adds the planned IDs and reads every page", async () => {
        const customers = planCustomers("test-store", 1);
        const { context, mockApi } = createTestContext({
            blueprint: createTestBlueprint({ customers }),
        });
        const page = (from: number, size: number) =>
            Array.from({ length: size }, (_, i) => ({ id: `c${from + i}` }));
        mockApi.mockSearchResponse("customer", page(0, 500));
        const pages = [page(0, 250), page(250, 250), page(500, 20)];
        const post = mockApi.post.bind(mockApi);
        mockApi.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
            await post(endpoint, body);
            return { data: pages.shift() } as T;
        };

        expect(await findOwnCustomerIds(context)).toHaveLength(520);
        const [first, , last] = mockApi.getCallsByEndpoint("search/customer");
        expect(JSON.stringify(first?.body)).toContain(customers[0]?.id ?? "missing");
        expect(last?.body).toMatchObject({ page: 2, sort: [{ field: "id", order: "ASC" }] });
    });
});
