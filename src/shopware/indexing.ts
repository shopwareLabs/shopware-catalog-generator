/**
 * Shop indexing after an import.
 *
 * Processor syncs send `indexing-behavior: disable-indexing`: indexing in the request costs
 * ~180 ms of ~260 ms per sync (measured on 6.6, see docs/plans/load-test-catalogs.md). The
 * shop is reindexed once afterwards, synchronously, so callers (and verify) see indexed data
 * without depending on message queue workers.
 */

import type { ShopwareApi } from "./api-helpers.js";

import { logger, retryOnConnectionError } from "../utils/index.js";

/** Header value that makes Shopware skip indexing for a write request */
export const DISABLE_INDEXING = "disable-indexing";

/** Upper bound of iterate calls per indexer, guards against an offset that never advances */
const MAX_CALLS_PER_INDEXER = 100_000;

/**
 * Attempts per iterate call when the connection is lost. A restarted proxy (sw-dev recreates
 * its Caddy container when a lane starts) needs ~10 s; 2+4+8+16+32 s covers a minute. Sending
 * the same offset again repeats one batch, which is safe.
 */
const ITERATE_RETRY_ATTEMPTS = 6;
const ITERATE_RETRY_DELAY_MS = 2_000;

/** A progress line every this many batches, so long indexers show where they are */
export const INDEXING_PROGRESS_EVERY = 1_000;

/**
 * Indexers that run over several disjoint offset ranges in parallel, with the entity whose
 * `autoIncrement` they iterate. Their offset is the last `auto_increment` processed
 * (LastIdQuery, 50 rows per batch), so a loop can start anywhere. Measured on 6.6 with 750k
 * product rows: one loop ~142 products/s, 4 ranges ~461 products/s, no deadlocks.
 */
export const RANGED_INDEXERS: Readonly<Record<string, string>> = { "product.indexer": "product" };

/** Parallel offset ranges per ranged indexer */
export const PRODUCT_INDEX_RANGES = 4;

/** Below this many auto_increment values (rows, plus gaps) one loop is fast enough */
export const MIN_ROWS_FOR_RANGES = 2_000;

export interface RunIndexerOptions {
    /** First delay of the connection retry (ms), doubled per retry */
    retryDelayMs?: number;
    /** Offset the first call sends (default 0) */
    startOffset?: number;
    /** Stop once the returned offset reaches this value (the next range's start) */
    endOffset?: number;
    /** Name in progress lines, e.g. "product.indexer [2/4]" */
    label?: string;
    /** Stops the loop before its next call (another range failed) */
    signal?: AbortSignal;
}

/** Lowest and highest `autoIncrement` of an entity */
export interface AutoIncrementBounds {
    min: number;
    max: number;
}

/** Offsets of one loop: starts after `start`, stops at `end` (null: until the indexer finishes) */
export interface OffsetRange {
    start: number;
    end: number | null;
}

interface CacheInfoResponse {
    indexers?: Record<string, unknown>;
}

interface IterateResponse {
    finish?: boolean;
    offset?: { offset?: unknown } | null;
}

export interface IndexerRun {
    name: string;
    calls: number;
    durationMs: number;
}

export interface ReindexResult {
    indexers: IndexerRun[];
    durationMs: number;
}

/** Indexer names in the shop's registry order (`GET _action/cache_info`) */
export async function listIndexers(api: ShopwareApi): Promise<string[]> {
    const info = await api.get<CacheInfoResponse>("_action/cache_info");
    return Object.keys(info.indexers ?? {});
}

/**
 * Run one indexer to the end. The controller wraps the posted value in `['offset' => value]`,
 * so the inner `offset.offset` goes back; the whole object would repeat the same batch forever.
 */
export async function runIndexer(
    api: ShopwareApi,
    name: string,
    options: RunIndexerOptions = {}
): Promise<IndexerRun> {
    const started = Date.now();
    const retryDelayMs = options.retryDelayMs ?? ITERATE_RETRY_DELAY_MS;
    const label = options.label ?? name;
    let offset: unknown = options.startOffset ?? 0;
    for (let calls = 1; calls <= MAX_CALLS_PER_INDEXER; calls++) {
        options.signal?.throwIfAborted();
        const body = { offset };
        const response = await retryOnConnectionError(
            () => api.post<IterateResponse>(`_action/indexing/${name}`, body),
            `${label} batch ${calls}`,
            ITERATE_RETRY_ATTEMPTS,
            retryDelayMs
        );
        offset = response.offset?.offset;
        if (response.finish !== false || reachedRangeEnd(offset, options.endOffset)) {
            return { name, calls, durationMs: Date.now() - started };
        }
        logIndexingProgress(label, calls, started);
    }
    throw new Error(`Indexer ${label} did not finish after ${MAX_CALLS_PER_INDEXER} calls`);
}

/** The returned offset is at or past the next range's start, so that range covers the rest */
function reachedRangeEnd(offset: unknown, endOffset: number | undefined): boolean {
    if (endOffset === undefined || typeof offset !== "number") return false;
    return offset >= endOffset;
}

/**
 * Lowest and highest `autoIncrement` of an entity (admin API, readable since `Field` adds
 * `ApiAware(AdminApiSource)` to every field). Null when the entity is empty or the search fails.
 */
export async function readAutoIncrementBounds(
    api: ShopwareApi,
    entity: string
): Promise<AutoIncrementBounds | null> {
    const edge = async (order: "ASC" | "DESC"): Promise<unknown> => {
        const [row] = await api.searchEntities<{ autoIncrement?: unknown }>(entity, [], {
            limit: 1,
            includes: { [entity]: ["autoIncrement"] },
            sort: [{ field: "autoIncrement", order }],
        });
        return row?.autoIncrement;
    };
    try {
        const [min, max] = await Promise.all([edge("ASC"), edge("DESC")]);
        if (typeof min !== "number" || typeof max !== "number") return null;
        return { min, max };
    } catch (error) {
        logger.warn(`Could not read the ${entity} autoIncrement range, indexing in one loop`, {
            cli: true,
            data: error,
        });
        return null;
    }
}

/**
 * Split the offsets up to `max` into `count` equal ranges. The first starts at 0 like a single
 * loop, the last runs until the indexer finishes (rows added meanwhile, other versions).
 * Small or unknown ranges get one loop.
 */
export function splitOffsetRanges(
    bounds: AutoIncrementBounds | null,
    count: number
): OffsetRange[] {
    const single: OffsetRange[] = [{ start: 0, end: null }];
    if (!bounds || count < 2) return single;
    const from = bounds.min - 1;
    const span = bounds.max - from;
    if (span < MIN_ROWS_FOR_RANGES) return single;
    const size = Math.ceil(span / count);
    return Array.from({ length: count }, (_, k) => ({
        start: k === 0 ? 0 : from + k * size,
        end: k === count - 1 ? null : from + (k + 1) * size,
    }));
}

/**
 * Run a ranged indexer over disjoint offset ranges in parallel. The first failing range stops
 * the others before their next call, and its error is thrown once all loops have ended.
 */
export async function runIndexerInRanges(
    api: ShopwareApi,
    name: string,
    entity: string,
    options: RunIndexerOptions = {}
): Promise<IndexerRun> {
    const ranges = splitOffsetRanges(
        await readAutoIncrementBounds(api, entity),
        PRODUCT_INDEX_RANGES
    );
    if (ranges.length === 1) return runIndexer(api, name, options);

    logger.info(`  ${name}: ${ranges.length} offset ranges in parallel`, { cli: true });
    const started = Date.now();
    const controller = new AbortController();
    const results = await Promise.allSettled(
        ranges.map((range, k) =>
            runIndexer(api, name, {
                ...options,
                startOffset: range.start,
                endOffset: range.end ?? undefined,
                label: `${name} [${k + 1}/${ranges.length}]`,
                signal: controller.signal,
            }).catch((error: unknown) => {
                controller.abort(error);
                throw error;
            })
        )
    );
    // The reason is the first range's error; the others stopped with it
    if (controller.signal.aborted) throw controller.signal.reason;
    const calls = results.reduce(
        (sum, result) => sum + (result.status === "fulfilled" ? result.value.calls : 0),
        0
    );
    return { name, calls, durationMs: Date.now() - started };
}

/** Log a line every {@link INDEXING_PROGRESS_EVERY} batches */
export function logIndexingProgress(name: string, calls: number, started: number): void {
    if (calls % INDEXING_PROGRESS_EVERY !== 0) return;
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    logger.info(`  ${name}: ${calls} batches, ${seconds}s`, { cli: true });
}

/**
 * Run every indexer of the shop synchronously, in registry order. Ranged indexers
 * ({@link RANGED_INDEXERS}) run in parallel offset ranges, the others in one loop.
 */
export async function reindexShop(api: ShopwareApi): Promise<ReindexResult> {
    const started = Date.now();
    const names = await listIndexers(api);
    logger.info(`Indexing shop (${names.length} indexers)...`, { cli: true });

    const indexers: IndexerRun[] = [];
    for (const name of names) {
        const entity = RANGED_INDEXERS[name];
        const run = entity
            ? await runIndexerInRanges(api, name, entity)
            : await runIndexer(api, name);
        logger.info(`  ${name}: ${run.calls} batches, ${(run.durationMs / 1000).toFixed(1)}s`);
        indexers.push(run);
    }

    const durationMs = Date.now() - started;
    logger.info(`✓ Indexed shop in ${(durationMs / 1000).toFixed(1)}s`, { cli: true });
    return { indexers, durationMs };
}
