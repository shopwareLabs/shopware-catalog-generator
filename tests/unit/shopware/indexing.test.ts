import { describe, expect, spyOn, test } from "bun:test";

import type { IndexerRun } from "../../../src/shopware/indexing.js";

import {
    FALLBACK_INDEXERS,
    INDEXING_PROGRESS_EVERY,
    listIndexers,
    logIndexingProgress,
    MIN_ROWS_FOR_RANGES,
    PRODUCT_INDEX_RANGES,
    readAutoIncrementBounds,
    reindexShop,
    streamsBeforeProducts,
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
        // The row count of an empty shop, so product.indexer runs in one loop
        if (endpoint.startsWith("search/")) return { total: 0, data: [] } as T;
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

    test("falls back to the known names when the shop lists no indexers (6.5)", async () => {
        const api = new MockApiHelpers();
        api.mockGetResponse("_action/cache_info", { environment: "prod", httpCache: true });

        expect(await listIndexers(api)).toEqual([...FALLBACK_INDEXERS]);
    });
});

describe("FALLBACK_INDEXERS", () => {
    test("indexes streams first and products twice (6.5 maps streams before category trees)", () => {
        const names = FALLBACK_INDEXERS.filter((name) => /^product(_stream)?\.indexer$/.test(name));
        expect(names).toEqual(["product_stream.indexer", "product.indexer", "product.indexer"]);
        expect(streamsBeforeProducts(FALLBACK_INDEXERS)).toEqual([...FALLBACK_INDEXERS]);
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

/** Makes the iterate calls of these indexers throw */
function failIndexers(api: MockApiHelpers, errors: Record<string, Error>): void {
    const post = api.post.bind(api);
    api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
        const error = errors[endpoint.replace("_action/indexing/", "")];
        if (error) throw error;
        return post<T>(endpoint, body);
    };
}

describe("streamsBeforeProducts", () => {
    test("moves the stream indexer in front of the product indexer", () => {
        expect(
            streamsBeforeProducts(["a", "product.indexer", "b", "product_stream.indexer", "c"])
        ).toEqual(["a", "product_stream.indexer", "product.indexer", "b", "c"]);
    });

    test("keeps an order that is already right or has only one of them", () => {
        const right = ["product_stream.indexer", "a", "product.indexer"];
        expect(streamsBeforeProducts(right).indexOf("product_stream.indexer")).toBeLessThan(
            streamsBeforeProducts(right).indexOf("product.indexer")
        );
        expect(streamsBeforeProducts(["a", "product.indexer"])).toEqual(["a", "product.indexer"]);
        expect(streamsBeforeProducts(["product_stream.indexer"])).toEqual([
            "product_stream.indexer",
        ]);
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

    test("indexes a 6.5 shop, which does not list its indexers", async () => {
        const { api, calls } = apiWithIterations({});

        await reindexShop(api);

        const endpoints = calls.map((call) => call.endpoint);
        expect(endpoints).toContain("_action/indexing/product.indexer");
        expect(endpoints).toContain("_action/indexing/category.indexer");
        expect(endpoints).not.toContain("_action/indexing/media.indexer");
        expect(endpoints).toHaveLength(FALLBACK_INDEXERS.length - 1);
    });

    test("skips media.indexer, which an import does not need", async () => {
        const { api, calls } = apiWithIterations({
            "category.indexer": [],
            "media.indexer": [],
            "rule.indexer": [],
        });

        await reindexShop(api);

        expect(calls.map((call) => call.endpoint)).toEqual([
            "_action/indexing/category.indexer",
            "_action/indexing/rule.indexer",
        ]);
    });

    test("runs the later indexers after a failure and names every failed one", async () => {
        const { api, calls } = apiWithIterations({
            "category.indexer": [],
            "rule.indexer": [],
            "flow.indexer": [],
        });
        failIndexers(api, {
            "category.indexer": new Error("500 out of memory"),
            "flow.indexer": new Error("500 broken"),
        });

        await expect(reindexShop(api)).rejects.toThrow(
            "1 of 3 indexers finished, failed: category.indexer: 500 out of memory; flow.indexer: 500 broken"
        );
        expect(calls.map((call) => call.endpoint)).toEqual(["_action/indexing/rule.indexer"]);
    });

    test("stops at a lost connection", async () => {
        const { api, calls } = apiWithIterations({ "category.indexer": [], "rule.indexer": [] });
        const wait = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
            run();
            return 0;
        }) as unknown as typeof setTimeout);
        try {
            failIndexers(api, { "category.indexer": connectionError("ECONNREFUSED") });

            await expect(reindexShop(api)).rejects.toThrow("0 of 2 indexers finished");
            expect(calls).toEqual([]);
        } finally {
            wait.mockRestore();
        }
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

/** auto_increment values from..from+count-1 */
function idSpan(from: number, count: number): number[] {
    return Array.from({ length: count }, (_, k) => from + k);
}

interface SearchBody {
    page?: number;
    "total-count-mode"?: number;
}

/**
 * Fake shop with these auto_increment values (ascending): answers the count and quantile
 * searches, and iterates product.indexer 50 rows per batch like LastIdQuery. Records every
 * posted offset, the rows indexed and the highest number of index calls in flight at once.
 */
function fakeLastIdIndexer(
    api: MockApiHelpers,
    ids: number[]
): {
    offsets: Array<{ name: string; offset: unknown }>;
    indexed: number[];
    maxInFlight: () => number;
} {
    const offsets: Array<{ name: string; offset: unknown }> = [];
    const indexed: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
        if (endpoint === "search/product") {
            const { page } = body as SearchBody;
            const id = ids[(page ?? 1) - 1];
            return { total: ids.length, data: [{ autoIncrement: id }] } as T;
        }
        const name = endpoint.replace("_action/indexing/", "");
        const offset = (body as { offset: number }).offset;
        offsets.push({ name, offset });
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Bun.sleep(1);
        inFlight--;
        const batch =
            name === "product.indexer" ? ids.filter((id) => id > offset).slice(0, 50) : [];
        indexed.push(...batch);
        if (batch.length === 0) return { finish: true } as T;
        return { finish: false, offset: { offset: batch.at(-1) } } as T;
    };
    return { offsets, indexed, maxInFlight: () => maxInFlight };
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

/** Offsets the ranges started at, when the first calls of all loops are the range starts */
function rangeStarts(offsets: Array<{ offset: unknown }>): unknown[] {
    return offsets.slice(0, PRODUCT_INDEX_RANGES).map((entry) => entry.offset);
}

/** Run the ranged indexer with info and warn silenced, and return the logged messages */
async function runSilenced(api: MockApiHelpers): Promise<{
    run: IndexerRun;
    info: string[];
    warnings: string[];
}> {
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
        const run = await runIndexerInRanges(api, "product.indexer", "product");
        return {
            run,
            info: info.mock.calls.map((call) => String(call[0])),
            warnings: warn.mock.calls.map((call) => String(call[0])),
        };
    } finally {
        info.mockRestore();
        warn.mockRestore();
    }
}

describe("runIndexerInRanges", () => {
    test("covers every row once per range, in parallel", async () => {
        const api = new MockApiHelpers();
        const { offsets, indexed, maxInFlight } = fakeLastIdIndexer(api, idSpan(1, 4000));

        const { run, warnings } = await runSilenced(api);

        // 80 batches of 50 plus the final call of the last range
        expect(run.calls).toBe(81);
        expect(rangeStarts(offsets)).toEqual([0, 1000, 2000, 3000]);
        expect([...indexed].sort((a, b) => a - b)).toEqual(idSpan(1, 4000));
        expect(maxInFlight()).toBe(PRODUCT_INDEX_RANGES);
        expect(warnings).toEqual([]);
    });

    test("gives every range the same number of rows despite gaps", async () => {
        const api = new MockApiHelpers();
        const ids = [...idSpan(5, 1000), ...idSpan(50_000, 3000)];
        const { offsets, indexed } = fakeLastIdIndexer(api, ids);

        const { info } = await runSilenced(api);

        expect(rangeStarts(offsets)).toEqual([0, 1004, 50_999, 51_999]);
        expect([...indexed].sort((a, b) => a - b)).toEqual(ids);
        for (const k of [1, 2, 3]) {
            expect(info).toContainEqual(
                expect.stringContaining(`product.indexer [${k}/4]: finished, 20 batches,`)
            );
        }
        expect(info).toContainEqual(expect.stringContaining("[4/4]: finished, 21 batches"));
    });

    test("loses no row when a boundary falls inside a batch", async () => {
        const api = new MockApiHelpers();
        const ids = idSpan(1, 4103).filter((id) => id % 7 !== 0);
        const { indexed } = fakeLastIdIndexer(api, ids);

        await runSilenced(api);

        expect(new Set(indexed)).toEqual(new Set(ids));
    });

    test.each([
        ["no total", { data: [] }],
        ["no boundary row", { total: 4000, data: [] }],
        ["equal boundaries", { total: 4000, data: [{ autoIncrement: 7 }] }],
    ])("splits the autoIncrement span on %s", async (_case, answer) => {
        const api = new MockApiHelpers();
        mockAutoIncrementBounds(api, 1, 8000);
        const { offsets } = fakeLastIdIndexer(api, idSpan(1, 8000));
        const post = api.post.bind(api);
        api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
            if (endpoint === "search/product") return answer as T;
            return post<T>(endpoint, body);
        };

        const { warnings } = await runSilenced(api);

        expect(rangeStarts(offsets)).toEqual([0, 2000, 4000, 6000]);
        expect(warnings).toEqual([expect.stringContaining("by row count")]);
    });

    test("splits the autoIncrement span when the search fails", async () => {
        const api = new MockApiHelpers();
        mockAutoIncrementBounds(api, 1, 8000);
        const { offsets } = fakeLastIdIndexer(api, idSpan(1, 8000));
        const post = api.post.bind(api);
        api.post = async <T>(endpoint: string, body?: unknown): Promise<T> => {
            if (endpoint === "search/product") throw new Error("400 Bad Request");
            return post<T>(endpoint, body);
        };

        const { warnings } = await runSilenced(api);

        expect(rangeStarts(offsets)).toEqual([0, 2000, 4000, 6000]);
        expect(warnings).toHaveLength(1);
    });

    test("uses one loop for a small catalog", async () => {
        const api = new MockApiHelpers();
        // A wide span, but only 500 rows
        const { offsets, maxInFlight } = fakeLastIdIndexer(api, [
            ...idSpan(1, 250),
            ...idSpan(90_000, 250),
        ]);

        const run = await runIndexerInRanges(api, "product.indexer", "product");

        expect(run.calls).toBe(11);
        expect(offsets[0]?.offset).toBe(0);
        expect(maxInFlight()).toBe(1);
    });

    test("fails when one range fails and stops the other ranges", async () => {
        const api = new MockApiHelpers();
        const fake = fakeLastIdIndexer(api, idSpan(1, 4000));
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
            indexers: { "product.indexer": [], "category.indexer": [], "rule.indexer": [] },
        });
        const { offsets } = fakeLastIdIndexer(api, idSpan(1, 4000));
        const info = spyOn(logger, "info").mockImplementation(() => {});
        try {
            const result = await reindexShop(api);

            expect(result.indexers.map((run) => [run.name, run.calls])).toEqual([
                ["product.indexer", 81],
                ["category.indexer", 1],
                ["rule.indexer", 1],
            ]);
            // Every product call happens before the other indexers start, in order
            expect(offsets.slice(-2).map((entry) => entry.name)).toEqual([
                "category.indexer",
                "rule.indexer",
            ]);
        } finally {
            info.mockRestore();
        }
    });
});
