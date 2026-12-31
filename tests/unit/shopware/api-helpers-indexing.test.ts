import { afterEach, describe, expect, test } from "bun:test";

import type { AdminApiClient } from "../../../src/shopware/admin-client.js";

import { ShopwareApiHelpers } from "../../../src/shopware/api-helpers.js";

const ONE_HOUR_MS = 60 * 60 * 1000;

/** Local server that records one header of every request by path */
function startRecordingServer(header = "indexing-behavior"): {
    server: ReturnType<typeof Bun.serve>;
    seen: string[];
} {
    const seen: string[] = [];
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            seen.push(`${path} ${request.headers.get(header) ?? "-"}`);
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

describe("ShopwareApiHelpers write headers", () => {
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

    test("sends the skip-flow header only for calls that ask for it", async () => {
        const started = startRecordingServer("sw-skip-trigger-flow");
        server = started.server;
        const api = createApi(started.server.url.origin);

        await api.syncEntities({}, { skipFlows: true });
        await api.syncEntities({});
        await api.post("_action/order/1/state/process", { sendMail: false }, { skipFlows: true });
        await api.post("_action/order/1/state/complete", {});

        expect(started.seen).toEqual([
            "/api/_action/sync 1",
            "/api/_action/sync -",
            "/api/_action/order/1/state/process 1",
            "/api/_action/order/1/state/complete -",
        ]);
    });
});
