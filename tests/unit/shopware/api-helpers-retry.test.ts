import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";

import type { AdminApiClient } from "../../../src/shopware/admin-client.js";

import { ShopwareApiHelpers } from "../../../src/shopware/api-helpers.js";

const ONE_HOUR_MS = 60 * 60 * 1000;
const JSON_RESPONSE =
    'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"data":[]}';

/**
 * Raw TCP server: resets the first `resets` connections as soon as a request
 * arrives (like a proxy closing a reused keep-alive socket), then answers JSON.
 */
async function startResettingServer(
    resets: number
): Promise<{ server: Server; url: string; requests: () => number }> {
    let requests = 0;
    const server = createServer((socket) => {
        socket.once("data", () => {
            requests++;
            if (requests <= resets) {
                socket.resetAndDestroy();
                return;
            }
            socket.end(JSON_RESPONSE);
        });
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return { server, url: `http://127.0.0.1:${port}`, requests: () => requests };
}

function createApi(baseURL: string): ShopwareApiHelpers {
    const client = {
        invoke: async () => ({ data: {} }),
        getSessionData: () => ({ accessToken: "token", expirationTime: Date.now() + ONE_HOUR_MS }),
    } as unknown as AdminApiClient;
    return new ShopwareApiHelpers(client, baseURL);
}

describe("ShopwareApiHelpers connection retry", () => {
    let server: Server | undefined;

    afterEach(() => {
        server?.close();
        server = undefined;
    });

    test("sends a search again after a connection reset", async () => {
        const started = await startResettingServer(1);
        server = started.server;

        const result = await createApi(started.url).searchEntities("promotion");

        expect(result).toEqual([]);
        expect(started.requests()).toBe(2);
    });

    test("sends a GET again after a connection reset", async () => {
        const started = await startResettingServer(1);
        server = started.server;

        await createApi(started.url).get("_info/version");

        expect(started.requests()).toBe(2);
    });

    test("does not repeat a POST that may create an entity", async () => {
        const started = await startResettingServer(1);
        server = started.server;

        await expect(createApi(started.url).post("promotion", { name: "x" })).rejects.toThrow(
            "ECONNRESET"
        );
        expect(started.requests()).toBe(1);
    });

    test("does not repeat a raw upload", async () => {
        const started = await startResettingServer(1);
        server = started.server;

        await expect(
            createApi(started.url).postRaw("_action/media/x/upload", Buffer.from("img"), {})
        ).rejects.toThrow("ECONNRESET");
        expect(started.requests()).toBe(1);
    });
});
