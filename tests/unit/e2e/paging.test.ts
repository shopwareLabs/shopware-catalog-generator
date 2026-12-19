import { describe, expect, test } from "bun:test";

import type { AdminApiClient } from "../../../src/shopware/admin-client.js";

import { forEachPage, forEachVisibleProductPage, PAGE_SIZE, search } from "../../e2e/paging.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

type Body = Record<string, unknown>;

function rowsOf(count: number, prefix: string): Array<{ id: string; productId: string }> {
    return Array.from({ length: count }, (_, i) => ({
        id: `${prefix}-${i}`,
        productId: `${prefix}-p${i}`,
    }));
}

describe("forEachPage", () => {
    test("requests pages sorted by ID until a short page", async () => {
        const bodies: Body[] = [];
        const client = createMockAdminClientWithInvoke(async (_operation, params) => {
            const body = params.body as Body;
            bodies.push(body);
            const count = body.page === 1 ? PAGE_SIZE : 3;
            return { data: { data: rowsOf(count, `page${body.page}`) } };
        });
        const seen: number[] = [];

        const count = await forEachPage<{ id: string }>(client, "searchX", {}, (rows) => {
            seen.push(rows.length);
        });

        expect(count).toBe(PAGE_SIZE + 3);
        expect(seen).toEqual([PAGE_SIZE, 3]);
        expect(bodies.map((b) => b.page)).toEqual([1, 2]);
        expect(bodies[0]?.sort).toEqual([{ field: "id", order: "ASC" }]);
        expect(bodies[0]?.limit).toBe(PAGE_SIZE);
    });
});

describe("forEachVisibleProductPage", () => {
    test("pages visibilities and loads each page of products by ID", async () => {
        const calls: Array<{ operation: string; body: Body }> = [];
        const client = createMockAdminClientWithInvoke(async (operation, params) => {
            const body = params.body as Body;
            calls.push({ operation, body });
            if (operation.includes("product-visibility")) {
                const count = body.page === 1 ? PAGE_SIZE : 2;
                return { data: { data: rowsOf(count, `v${body.page}`) } };
            }
            const ids = body.ids as string[];
            return { data: { data: ids.map((id) => ({ id, name: `Product ${id}` })) } };
        });
        const pages: string[][] = [];

        const count = await forEachVisibleProductPage<{ id: string }>(
            client,
            "sc-1",
            { associations: { media: {} } },
            (rows) => pages.push(rows.map((r) => r.id))
        );

        expect(count).toBe(PAGE_SIZE + 2);
        expect(pages.map((p) => p.length)).toEqual([PAGE_SIZE, 2]);
        expect(pages[1]).toEqual(["v2-p0", "v2-p1"]);

        const visibility = calls.find((c) => c.operation.includes("product-visibility"));
        expect(visibility?.body.filter).toEqual([
            { type: "equals", field: "salesChannelId", value: "sc-1" },
        ]);
        expect(visibility?.body.sort).toEqual([{ field: "id", order: "ASC" }]);

        const products = calls.filter((c) => c.operation.endsWith("/search/product"));
        expect(products).toHaveLength(2);
        expect(products[0]?.body.associations).toEqual({ media: {} });
        expect(products[0]?.body.sort).toBeUndefined();
        expect(products[0]?.body.filter).toBeUndefined();
        expect(products[1]?.body.ids).toEqual(["v2-p0", "v2-p1"]);
        expect(products[1]?.body.limit).toBe(2);
    });

    test("loads no products for a SalesChannel without visibilities", async () => {
        const operations: string[] = [];
        const client = createMockAdminClientWithInvoke(async (operation) => {
            operations.push(operation);
            return { data: { data: [] } };
        });

        const count = await forEachVisibleProductPage(client, "sc-1", {}, () => {});

        expect(count).toBe(0);
        expect(operations.filter((o) => o.endsWith("/search/product"))).toHaveLength(0);
    });
});

describe("search", () => {
    function clientWithSession(expirationTime: number): {
        client: AdminApiClient;
        sessions: Array<{ expirationTime: number }>;
    } {
        const sessions: Array<{ expirationTime: number }> = [];
        const client = createMockAdminClientWithInvoke(async () => ({ data: { data: [] } }));
        client.getSessionData = () => ({ accessToken: "token", refreshToken: "", expirationTime });
        client.setSessionData = (data) => {
            sessions.push({ expirationTime: data.expirationTime });
            return data;
        };
        return { client, sessions };
    }

    test("expires a token that runs out within a minute, so invoke() renews it", async () => {
        const { client, sessions } = clientWithSession(Date.now() + 30_000);

        await search(client, "searchX", {});

        expect(sessions).toEqual([{ expirationTime: 0 }]);
    });

    test("keeps a token that is valid for longer", async () => {
        const { client, sessions } = clientWithSession(Date.now() + 5 * 60_000);

        await search(client, "searchX", {});

        expect(sessions).toEqual([]);
    });
});
