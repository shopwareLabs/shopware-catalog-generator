import { afterEach, describe, expect, test } from "bun:test";

import type { AdminApiClient } from "../../../src/shopware/admin-client.js";

import { ShopwareApiHelpers } from "../../../src/shopware/api-helpers.js";

const ONE_HOUR_MS = 60 * 60 * 1000;

/** Local server that records the `indexing-behavior` header of every request by path */
function startRecordingServer(): { server: ReturnType<typeof Bun.serve>; seen: string[] } {
    const seen: string[] = [];
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            seen.push(`${path} ${request.headers.get("indexing-behavior") ?? "-"}`);
            return Response.json({ data: [] });
        },
    });
    return { server, seen };
}

function createApi(baseURL: string): ShopwareApiHelpers {
    const client = {
        invoke: async () => ({ data: {} }),
        getSessionData: () => ({ accessToken: "token", expirationTime: Date.now() + ONE_HOUR_MS }),
    } as unknown as AdminApiClient;
    return new ShopwareApiHelpers(client, baseURL);
}

describe("ShopwareApiHelpers sync indexing", () => {
    let server: ReturnType<typeof Bun.serve> | undefined;

    afterEach(() => {
        server?.stop(true);
        server = undefined;
    });

    test("sends the indexing header only with sync requests while it is set", async () => {
        const started = startRecordingServer();
        server = started.server;
        const api = createApi(started.server.url.origin);

        await api.syncEntities({});
        api.setSyncIndexing("disable-indexing");
        await api.syncEntities({});
        await api.searchEntities("product");
        await api.post("_action/indexing/product.indexer", { offset: 0 });
        api.setSyncIndexing(null);
        await api.syncEntities({});

        expect(started.seen).toEqual([
            "/api/_action/sync -",
            "/api/_action/sync disable-indexing",
            "/api/search/product -",
            "/api/_action/indexing/product.indexer -",
            "/api/_action/sync -",
        ]);
    });
});
