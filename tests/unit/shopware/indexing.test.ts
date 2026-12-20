import { describe, expect, spyOn, test } from "bun:test";

import {
    INDEXING_PROGRESS_EVERY,
    listIndexers,
    logIndexingProgress,
    MIN_ROWS_FOR_RANGES,
    PRODUCT_INDEX_RANGES,
    readAutoIncrementBounds,
    reindexShop,
    runIndexer,
    runIndexerInRanges,
    splitOffsetRanges,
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

/** Answer the autoIncrement edge searches: ASC → min, DESC → max */
function mockAutoIncrementBounds(api: MockApiHelpers, min: number, max: number): void {
    api.searchEntities = async <T>(
        _entity: string,
        _filters?: unknown,
        options?: { sort?: Array<{ order: string }> }
    ): Promise<T[]> => {
        const value = options?.sort?.[0]?.order === "DESC" ? max : min;
        return [{ autoIncrement: value } as T];
    };
}

/**
 * Fake product.indexer over auto_increment 1..rows, 50 per batch like LastIdQuery. Records
 * every posted offset and the highest number of calls in flight at once.
 */
function fakeLastIdIndexer(
    api: MockApiHelpers,
    rows: number
): { offsets: Array<{ name: string; offset: unknown }>; maxInFlight: () => number } {
    const offsets: Array<{ name: string; offset: unknown }> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
        const name = endpoint.replace("_action/indexing/", "");
        const offset = (body as { offset: number }).offset;
        offsets.push({ name, offset });
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Bun.sleep(1);
        inFlight--;
        if (name !== "product.indexer" || offset >= rows) return { finish: true } as T;
        return { finish: false, offset: { offset: Math.min(offset + 50, rows) } } as T;
    };
    return { offsets, maxInFlight: () => maxInFlight };
}

describe("splitOffsetRanges", () => {
    test("splits min-1..max into equal ranges, first from 0, last open", () => {
        expect(splitOffsetRanges({ min: 1001, max: 9000 }, 4)).toEqual([
            { start: 0, end: 3000 },
            { start: 3000, end: 5000 },
            { start: 5000, end: 7000 },
            { start: 7000, end: null },
        ]);
    });

    test("uses one loop for small or unknown catalogs", () => {
        const single = [{ start: 0, end: null }];
        expect(splitOffsetRanges({ min: 1, max: MIN_ROWS_FOR_RANGES - 1 }, 4)).toEqual(single);
        expect(splitOffsetRanges(null, 4)).toEqual(single);
        expect(splitOffsetRanges({ min: 1, max: 100_000 }, 1)).toEqual(single);
    });
});

describe("readAutoIncrementBounds", () => {
    test("reads the lowest and highest autoIncrement", async () => {
        const api = new MockApiHelpers();
        const searches: unknown[] = [];
        api.searchEntities = async <T>(
            entity: string,
            _filters?: unknown,
            options?: { sort?: Array<{ order: string }> }
        ): Promise<T[]> => {
            searches.push({ entity, options });
            return [{ autoIncrement: options?.sort?.[0]?.order === "DESC" ? 900 : 3 } as T];
        };

        expect(await readAutoIncrementBounds(api, "product")).toEqual({ min: 3, max: 900 });
        expect(searches).toContainEqual({
            entity: "product",
            options: {
                limit: 1,
                includes: { product: ["autoIncrement"] },
                sort: [{ field: "autoIncrement", order: "ASC" }],
            },
        });
    });

    test("returns null for an empty table or a failed search", async () => {
        const api = new MockApiHelpers();
        expect(await readAutoIncrementBounds(api, "product")).toBeNull();

        const warn = spyOn(logger, "warn").mockImplementation(() => {});
        try {
            api.searchEntities = async (): Promise<never> => {
                throw new Error("400 Bad Request");
            };
            expect(await readAutoIncrementBounds(api, "product")).toBeNull();
        } finally {
            warn.mockRestore();
        }
    });
});

describe("runIndexer with an offset range", () => {
    test("starts at the range start and stops at the next range start", async () => {
        const { api, calls } = apiWithIterations({
            "product.indexer": [
                { finish: false, offset: { offset: 2050 } },
                { finish: false, offset: { offset: 2100 } },
                { finish: false, offset: { offset: 2150 } },
            ],
        });

        const run = await runIndexer(api, "product.indexer", {
            startOffset: 2000,
            endOffset: 2100,
        });

        expect(run.calls).toBe(2);
        expect(calls.map((call) => call.body)).toEqual([{ offset: 2000 }, { offset: 2050 }]);
    });
});

describe("runIndexerInRanges", () => {
    test("covers every row once per range, in parallel", async () => {
        const api = new MockApiHelpers();
        mockAutoIncrementBounds(api, 1, 4000);
        const { offsets, maxInFlight } = fakeLastIdIndexer(api, 4000);
        const info = spyOn(logger, "info").mockImplementation(() => {});
        try {
            const run = await runIndexerInRanges(api, "product.indexer", "product");

            const sent = offsets.map((entry) => entry.offset);
            // 80 batches of 50 plus the final call of the last range
            expect(run.calls).toBe(81);
            expect(new Set(sent).size).toBe(sent.length);
            expect(sent).toEqual(expect.arrayContaining([0, 1000, 2000, 3000, 4000]));
            expect(maxInFlight()).toBe(PRODUCT_INDEX_RANGES);
        } finally {
            info.mockRestore();
        }
    });

    test("uses one loop for a small catalog", async () => {
        const api = new MockApiHelpers();
        mockAutoIncrementBounds(api, 1, 500);
        const { offsets, maxInFlight } = fakeLastIdIndexer(api, 500);

        const run = await runIndexerInRanges(api, "product.indexer", "product");

        expect(run.calls).toBe(11);
        expect(offsets[0]?.offset).toBe(0);
        expect(maxInFlight()).toBe(1);
    });

    test("fails when one range fails and stops the other ranges", async () => {
        const api = new MockApiHelpers();
        mockAutoIncrementBounds(api, 1, 4000);
        const fake = fakeLastIdIndexer(api, 4000);
        const post = api.post.bind(api);
        api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
            if ((body as { offset: number }).offset === 2100) {
                throw new Error("500 Internal Server Error");
            }
            return post<T>(endpoint, body);
        };
        const info = spyOn(logger, "info").mockImplementation(() => {});
        try {
            await expect(
                runIndexerInRanges(api, "product.indexer", "product", { retryDelayMs: 0 })
            ).rejects.toThrow("500 Internal Server Error");
            // The other ranges stopped early instead of indexing their whole range
            expect(fake.offsets.length).toBeLessThan(20);
        } finally {
            info.mockRestore();
        }
    });
});

describe("reindexShop with a large catalog", () => {
    test("runs product.indexer in parallel ranges and the others one after another", async () => {
        const api = new MockApiHelpers();
        api.mockGetResponse("_action/cache_info", {
            indexers: { "product.indexer": [], "category.indexer": [], "media.indexer": [] },
        });
        mockAutoIncrementBounds(api, 1, 4000);
        const { offsets } = fakeLastIdIndexer(api, 4000);
        const info = spyOn(logger, "info").mockImplementation(() => {});
        try {
            const result = await reindexShop(api);

            expect(result.indexers.map((run) => [run.name, run.calls])).toEqual([
                ["product.indexer", 81],
                ["category.indexer", 1],
                ["media.indexer", 1],
            ]);
            // Every product call happens before the other indexers start, in order
            expect(offsets.slice(-2).map((entry) => entry.name)).toEqual([
                "category.indexer",
                "media.indexer",
            ]);
        } finally {
            info.mockRestore();
        }
    });
});
