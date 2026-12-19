import { describe, expect, spyOn, test } from "bun:test";

import {
    INDEXING_PROGRESS_EVERY,
    listIndexers,
    logIndexingProgress,
    reindexShop,
    runIndexer,
} from "../../../src/shopware/indexing.js";
import { logger } from "../../../src/utils/index.js";
import { MockApiHelpers } from "../../mocks/index.js";

interface IterateCall {
    endpoint: string;
    body: unknown;
}

/** Mock API whose iterate endpoint answers from a queue per indexer, and the calls it got */
function apiWithIterations(responses: Record<string, unknown[]>): {
    api: MockApiHelpers;
    calls: IterateCall[];
} {
    const api = new MockApiHelpers();
    const calls: IterateCall[] = [];
    api.mockGetResponse("_action/cache_info", {
        indexers: Object.fromEntries(Object.keys(responses).map((name) => [name, []])),
    });
    api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
        calls.push({ endpoint, body });
        const name = endpoint.replace("_action/indexing/", "");
        return (responses[name]?.shift() ?? { finish: true }) as T;
    };
    return { api, calls };
}

describe("listIndexers", () => {
    test("returns the indexer names in registry order", async () => {
        const api = new MockApiHelpers();
        api.mockGetResponse("_action/cache_info", {
            indexers: { "product.indexer": [], "category.indexer": [] },
        });

        expect(await listIndexers(api)).toEqual(["product.indexer", "category.indexer"]);
    });

    test("returns an empty list when the shop sends no indexers", async () => {
        expect(await listIndexers(new MockApiHelpers())).toEqual([]);
    });
});

describe("runIndexer", () => {
    test("sends back the inner offset until the indexer finishes", async () => {
        const { api, calls } = apiWithIterations({
            "product.indexer": [
                { finish: false, offset: { offset: 50 } },
                { finish: false, offset: { offset: 100 } },
                { finish: true },
            ],
        });

        const run = await runIndexer(api, "product.indexer");

        expect(run.calls).toBe(3);
        expect(calls.map((call) => call.body)).toEqual([
            { offset: 0 },
            { offset: 50 },
            { offset: 100 },
        ]);
    });
});

/** Error like Bun's fetch throws when the proxy drops or refuses the connection */
function connectionError(code: string): Error {
    return Object.assign(new TypeError(`${code}: connection lost`), { code });
}

describe("runIndexer connection loss", () => {
    test("sends the same offset again after a reset or refused connection", async () => {
        const { api, calls } = apiWithIterations({
            "product.indexer": [{ finish: false, offset: { offset: 50 } }, { finish: true }],
        });
        const post = api.post.bind(api);
        const failures = ["ECONNRESET", "ECONNREFUSED"];
        api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
            // The first batch answers, the second loses its connection twice
            const code = calls.length >= 1 ? failures.shift() : undefined;
            if (code) {
                calls.push({ endpoint, body });
                throw connectionError(code);
            }
            return post<T>(endpoint, body);
        };

        const run = await runIndexer(api, "product.indexer", { retryDelayMs: 0 });

        expect(run.calls).toBe(2);
        expect(calls.map((call) => call.body)).toEqual([
            { offset: 0 },
            { offset: 50 },
            { offset: 50 },
            { offset: 50 },
        ]);
    });

    test("fails at once on other errors", async () => {
        const api = new MockApiHelpers();
        let attempts = 0;
        api.post = async <T>(): Promise<T> => {
            attempts++;
            throw new Error("500 Internal Server Error");
        };

        await expect(runIndexer(api, "product.indexer", { retryDelayMs: 0 })).rejects.toThrow(
            "500 Internal Server Error"
        );
        expect(attempts).toBe(1);
    });
});

describe("logIndexingProgress", () => {
    test("logs only every INDEXING_PROGRESS_EVERY batches", () => {
        const info = spyOn(logger, "info").mockImplementation(() => {});
        try {
            logIndexingProgress("product.indexer", INDEXING_PROGRESS_EVERY - 1, Date.now());
            logIndexingProgress("product.indexer", INDEXING_PROGRESS_EVERY, Date.now());

            expect(info).toHaveBeenCalledTimes(1);
            expect(info.mock.calls[0]?.[0]).toContain(
                `product.indexer: ${INDEXING_PROGRESS_EVERY} batches`
            );
        } finally {
            info.mockRestore();
        }
    });
});

describe("reindexShop", () => {
    test("runs every indexer of the shop one after another", async () => {
        const { api, calls } = apiWithIterations({
            "product.indexer": [{ finish: false, offset: { offset: 50 } }, { finish: true }],
            "category.indexer": [{ finish: true }],
        });

        const result = await reindexShop(api);

        expect(result.indexers.map((run) => [run.name, run.calls])).toEqual([
            ["product.indexer", 2],
            ["category.indexer", 1],
        ]);
        expect(calls.map((call) => call.endpoint)).toEqual([
            "_action/indexing/product.indexer",
            "_action/indexing/product.indexer",
            "_action/indexing/category.indexer",
        ]);
    });
});
