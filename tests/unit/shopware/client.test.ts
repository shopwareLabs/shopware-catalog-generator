/**
 * Unit tests for ShopwareClient sales channel lookups (name match + Storefront-type fallback).
 */

import { ApiClientError } from "@shopware/api-client";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ShopwareClient } from "../../../src/shopware/client.js";
import { logger } from "../../../src/utils/index.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

interface SearchCall {
    filter: Array<{ type: string; field: string; value: string }>;
    associations?: unknown;
    limit: number;
}

const FULL_CHANNEL = {
    id: "sc-1",
    name: "Storefront",
    typeId: "type-1",
    languageId: "lang-1",
    currencyId: "cur-1",
    paymentMethodId: "pay-1",
    shippingMethodId: "ship-1",
    countryId: "country-1",
    customerGroupId: "cg-1",
    navigationCategoryId: "nav-1",
    domains: [{ snippetSetId: "snip-1" }, { snippetSetId: "snip-2" }],
};

/** Client whose sales channel search answers by filter field; records every request body */
function clientWith(byField: Record<string, unknown[]>): {
    client: ShopwareClient;
    calls: SearchCall[];
} {
    const calls: SearchCall[] = [];
    const client = new ShopwareClient(
        createMockAdminClientWithInvoke(async (_op, params) => {
            const body = params.body as SearchCall;
            calls.push(body);
            const field = body.filter[0]?.field ?? "";
            return { data: { data: byField[field] ?? [] } };
        })
    );
    return { client, calls };
}

beforeEach(() => logger.setMcpMode(true));
afterEach(() => logger.setMcpMode(false));

describe("ShopwareClient.getFullSalesChannel", () => {
    test("returns the channel found by name with the first domain's snippet set", async () => {
        const { client, calls } = clientWith({ name: [FULL_CHANNEL] });

        const result = await client.getFullSalesChannel("Storefront");

        expect(result).toEqual({
            id: "sc-1",
            name: "Storefront",
            typeId: "type-1",
            languageId: "lang-1",
            currencyId: "cur-1",
            paymentMethodId: "pay-1",
            shippingMethodId: "ship-1",
            countryId: "country-1",
            customerGroupId: "cg-1",
            navigationCategoryId: "nav-1",
            snippetSetId: "snip-1",
        });
        expect(calls).toEqual([
            {
                limit: 1,
                filter: [{ type: "equals", field: "name", value: "Storefront" }],
                associations: { domains: {} },
            },
        ]);
    });

    test("defaults to the Storefront name", async () => {
        const { client, calls } = clientWith({ name: [FULL_CHANNEL] });

        await client.getFullSalesChannel();

        expect(calls[0]?.filter[0]?.value).toBe("Storefront");
    });

    test("fills missing fields with empty strings", async () => {
        const { client } = clientWith({ name: [{ id: "sc-2" }] });

        const result = await client.getFullSalesChannel("Bare");

        expect(result).toEqual({
            id: "sc-2",
            name: "",
            typeId: "",
            languageId: "",
            currencyId: "",
            paymentMethodId: "",
            shippingMethodId: "",
            countryId: "",
            customerGroupId: "",
            navigationCategoryId: "",
            snippetSetId: undefined,
        });
    });

    test("falls back to any Storefront-type channel when the name is unknown", async () => {
        const { client, calls } = clientWith({ typeId: [{ ...FULL_CHANNEL, id: "sc-type" }] });
        const warn = logger.warn.bind(logger);
        const warnings: string[] = [];
        logger.warn = (message: string) => {
            warnings.push(message);
        };

        try {
            const result = await client.getFullSalesChannel("Missing");

            expect(result.id).toBe("sc-type");
            expect(result.snippetSetId).toBe("snip-1");
        } finally {
            logger.warn = warn;
        }

        expect(calls).toHaveLength(2);
        expect(calls[1]).toEqual({
            limit: 1,
            filter: [{ type: "equals", field: "typeId", value: ShopwareClient.STOREFRONT_TYPE_ID }],
            associations: { domains: {} },
        });
        expect(warnings).toHaveLength(2);
        expect(warnings[0]).toContain('"Missing" not found by name');
        expect(warnings[1]).toContain("Using sales channel fallback");
    });

    test("throws when neither the name nor the Storefront type matches", async () => {
        const { client } = clientWith({});

        await expect(client.getFullSalesChannel("Missing")).rejects.toThrow(
            `No sales channel found: tried name "Missing" and Storefront type ID "${ShopwareClient.STOREFRONT_TYPE_ID}"`
        );
    });

    test("treats a response without data as not found", async () => {
        const client = new ShopwareClient(
            createMockAdminClientWithInvoke(async () => ({ data: {} }))
        );

        await expect(client.getFullSalesChannel("Missing")).rejects.toThrow(
            "No sales channel found"
        );
    });
});

describe("ShopwareClient.getStandardSalesChannel", () => {
    test("returns id, navigation category and currency of the channel found by name", async () => {
        const { client, calls } = clientWith({ name: [FULL_CHANNEL] });

        const result = await client.getStandardSalesChannel("Storefront");

        expect(result).toEqual({ id: "sc-1", navigationCategoryId: "nav-1", currencyId: "cur-1" });
        expect(calls).toEqual([
            { limit: 1, filter: [{ type: "equals", field: "name", value: "Storefront" }] },
        ]);
    });

    test("falls back to a Storefront-type channel without the domains association", async () => {
        const { client, calls } = clientWith({ typeId: [{ id: "sc-type" }] });

        const result = await client.getStandardSalesChannel("Missing");

        expect(result).toEqual({ id: "sc-type", navigationCategoryId: "", currencyId: undefined });
        expect(calls[1]).toEqual({
            limit: 1,
            filter: [{ type: "equals", field: "typeId", value: ShopwareClient.STOREFRONT_TYPE_ID }],
        });
    });

    test("throws when no channel matches", async () => {
        const { client } = clientWith({});

        await expect(client.getStandardSalesChannel("Missing")).rejects.toThrow(
            "Ensure at least one Storefront-type sales channel exists in Shopware."
        );
    });
});

describe("ShopwareClient.searchAllPropertyGroups", () => {
    test("loads every page, so groups after the first 100 are found", async () => {
        const all = Array.from({ length: 119 }, (_, i) => ({ id: `g-${i}`, name: `Group ${i}` }));
        const bodies: Array<{ limit: number; page: number }> = [];
        const client = new ShopwareClient(
            createMockAdminClientWithInvoke(async (_op, params) => {
                const body = params.body as { limit: number; page: number };
                bodies.push(body);
                const start = (body.page - 1) * body.limit;
                return { data: { data: all.slice(start, start + body.limit) } };
            })
        );

        const groups = await client.searchAllPropertyGroups();

        expect(groups).toHaveLength(119);
        expect(groups.at(-1)?.name).toBe("Group 118");
        expect(bodies.map((b) => b.page)).toEqual([1, 2]);
    });

    test("stops after one request when the first page is not full", async () => {
        let requests = 0;
        const client = new ShopwareClient(
            createMockAdminClientWithInvoke(async () => {
                requests++;
                return { data: { data: [{ id: "g-1", name: "Color" }] } };
            })
        );

        expect(await client.searchAllPropertyGroups()).toHaveLength(1);
        expect(requests).toBe(1);
    });
});

/** Exposes the protected sync for tests */
class SyncingClient extends ShopwareClient {
    runSync(): Promise<void> {
        return this.sync([{ entity: "product", action: "upsert", payload: [] }]);
    }
}

describe("ShopwareClient.sync", () => {
    test("retries once with a new token when Shopware rejects the token (401)", async () => {
        let calls = 0;
        const admin = createMockAdminClientWithInvoke(async () => {
            calls++;
            if (calls === 1) throw new ApiClientError(new Response(null, { status: 401 }));
            return { data: {} };
        });

        await new SyncingClient(admin).runSync();

        expect(calls).toBe(2);
        expect(admin.setSessionData).toHaveBeenCalledWith(
            expect.objectContaining({ expirationTime: 0 })
        );
    });

    test("does not retry other errors", async () => {
        let calls = 0;
        const admin = createMockAdminClientWithInvoke(async () => {
            calls++;
            throw new ApiClientError(new Response(null, { status: 400 }));
        });

        await expect(new SyncingClient(admin).runSync()).rejects.toThrow();
        expect(calls).toBe(1);
    });

    test("fails when the retry is rejected too", async () => {
        let calls = 0;
        const admin = createMockAdminClientWithInvoke(async () => {
            calls++;
            throw new ApiClientError(new Response(null, { status: 401 }));
        });

        await expect(new SyncingClient(admin).runSync()).rejects.toThrow();
        expect(calls).toBe(2);
    });
});
