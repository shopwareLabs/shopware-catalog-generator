/**
 * Shop indexing after an import.
 *
 * Processor syncs send `indexing-behavior: disable-indexing`: indexing in the request costs
 * ~180 ms of ~260 ms per sync (measured on 6.6, see docs/plans/load-test-catalogs.md). The
 * shop is reindexed once afterwards, synchronously, so callers (and verify) see indexed data
 * without depending on message queue workers.
 */

import type { ShopwareApi } from "./api-helpers.js";

import { isConnectionError, logger, retryOnConnectionError } from "../utils/index.js";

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

/**
 * Below this many rows one loop is fast enough. The span fallback ({@link splitOffsetRanges})
 * only knows auto_increment values, so there gaps count too.
 */
export const MIN_ROWS_FOR_RANGES = 2_000;

/**
 * Indexers an import does not need. `media.indexer` only rebuilds `media.thumbnails_ro` from
 * thumbnail rows, which the generator never writes; Shopware's thumbnail service calls it itself
 * after creating thumbnails. Its cache invalidation loads every product that uses a media, so
 * shared images (scaled catalogs) exceed PHP's memory limit (512 MB at 1.49M product rows).
 */
export const SKIPPED_INDEXERS: ReadonlySet<string> = new Set(["media.indexer"]);

/**
 * Indexers of Shopware 6.5, streams before products ({@link streamsBeforeProducts}). Its `cache_info` has no `indexers` field (6.6+),
 * but `_action/indexing/{name}` works the same. The route answers `finish: true` for an unknown
 * name, so a shop without one of them (no Storefront, no theme.indexer) is fine.
 * `product_stream_mapping.indexer` is left out: the product indexer does its full run.
 *
 * `product.indexer` runs twice: 6.5 writes the stream mappings before it builds the category
 * tree (6.6+ does it the other way round), so streams that filter by category only match in the
 * second pass.
 */
export const FALLBACK_INDEXERS: readonly string[] = [
    "landing_page.indexer",
    "product_stream.indexer",
    "product.indexer",
    "product.indexer",
    "customer.indexer",
    "sales_channel.indexer",
    "category.indexer",
    "media.indexer",
    "media_folder_configuration.indexer",
    "media_folder.indexer",
    "newsletter_recipient.indexer",
    "rule.indexer",
    "flow.indexer",
    "payment_method.indexer",
    "promotion.indexer",
    "theme.indexer",
];

/**
 * Moves `product_stream.indexer` in front of `product.indexer`. The product indexer writes
 * `product_stream_mapping` only for streams whose `api_filter` is built, which is the job of the
 * stream indexer. Shopware registers them the other way round, so the streams of a first import
 * would get no mappings.
 */
export function streamsBeforeProducts(names: readonly string[]): string[] {
    const productIndex = names.indexOf("product.indexer");
    if (productIndex === -1 || !names.includes("product_stream.indexer")) return [...names];
    const before = names.slice(0, productIndex).filter((name) => name !== "product_stream.indexer");
    const after = names.slice(productIndex).filter((name) => name !== "product_stream.indexer");
    return [...before, "product_stream.indexer", ...after];
}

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

/**
 * Indexer names in the shop's registry order (`GET _action/cache_info`), or
 * {@link FALLBACK_INDEXERS} when the shop does not list them (6.5).
 */
export async function listIndexers(api: ShopwareApi): Promise<string[]> {
    const info = await api.get<CacheInfoResponse>("_action/cache_info");
    const names = Object.keys(info.indexers ?? {});
    return names.length > 0 ? names : [...FALLBACK_INDEXERS];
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

/** Exact row count of an entity, null when the answer carries none */
async function readRowCount(api: ShopwareApi, entity: string): Promise<number | null> {
    const response = await api.post<{ total?: unknown }>(`search/${entity}`, {
        limit: 1,
        "total-count-mode": 1,
        includes: { [entity]: ["id"] },
    });
    return typeof response.total === "number" ? response.total : null;
}

/** `autoIncrement` of row k * total / count (1-based, ascending) for k = 1 .. count - 1 */
async function readRowQuantiles(
    api: ShopwareApi,
    entity: string,
    total: number,
    count: number
): Promise<unknown[]> {
    return Promise.all(
        Array.from({ length: count - 1 }, async (_, k) => {
            const response = await api.post<{ data?: Array<{ autoIncrement?: unknown }> }>(
                `search/${entity}`,
                {
                    limit: 1,
                    page: Math.floor(((k + 1) * total) / count),
                    includes: { [entity]: ["autoIncrement"] },
                    sort: [{ field: "autoIncrement", order: "ASC" }],
                }
            );
            return response.data?.[0]?.autoIncrement;
        })
    );
}

/** Positive numbers, each larger than the one before */
function isStrictlyIncreasing(values: unknown[]): values is number[] {
    return values.every((value, k) => {
        const previous = k === 0 ? 0 : values[k - 1];
        return typeof value === "number" && typeof previous === "number" && value > previous;
    });
}

/**
 * Ranges holding about the same number of rows, so gaps in `autoIncrement` (earlier deletes)
 * leave no range idle. Each boundary is the last row of its range. Null when the count or a
 * boundary is unusable.
 */
async function splitByRowCount(
    api: ShopwareApi,
    entity: string,
    count: number
): Promise<OffsetRange[] | null> {
    const total = await readRowCount(api, entity);
    if (total === null) return null;
    if (total < MIN_ROWS_FOR_RANGES) return [{ start: 0, end: null }];
    const ends = await readRowQuantiles(api, entity, total, count);
    if (!isStrictlyIncreasing(ends)) return null;
    return [0, ...ends].map((start, k) => ({ start, end: ends[k] ?? null }));
}

/** Balanced ranges by row count, else equal parts of the `autoIncrement` span */
async function planOffsetRanges(
    api: ShopwareApi,
    entity: string,
    count: number
): Promise<OffsetRange[]> {
    const fallback = `Could not split ${entity} by row count, splitting the autoIncrement span`;
    try {
        const ranges = await splitByRowCount(api, entity, count);
        if (ranges) return ranges;
        logger.warn(fallback, { cli: true });
    } catch (error) {
        logger.warn(fallback, { cli: true, data: error });
    }
    return splitOffsetRanges(await readAutoIncrementBounds(api, entity), count);
}

/** Run one range and log its end, so a finished range does not look stuck */
async function runRange(
    api: ShopwareApi,
    name: string,
    options: RunIndexerOptions & { label: string }
): Promise<IndexerRun> {
    const run = await runIndexer(api, name, options);
    const seconds = (run.durationMs / 1000).toFixed(0);
    logger.info(`  ${options.label}: finished, ${run.calls} batches, ${seconds}s`, { cli: true });
    return run;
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
    const ranges = await planOffsetRanges(api, entity, PRODUCT_INDEX_RANGES);
    if (ranges.length === 1) return runIndexer(api, name, options);

    logger.info(`  ${name}: ${ranges.length} offset ranges in parallel`, { cli: true });
    const started = Date.now();
    const controller = new AbortController();
    const results = await Promise.allSettled(
        ranges.map((range, k) =>
            runRange(api, name, {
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

/** Ranged indexers ({@link RANGED_INDEXERS}) run in parallel offset ranges, the others in one loop */
async function runNamedIndexer(api: ShopwareApi, name: string): Promise<IndexerRun> {
    const entity = RANGED_INDEXERS[name];
    const run = entity ? await runIndexerInRanges(api, name, entity) : await runIndexer(api, name);
    logger.info(`  ${name}: ${run.calls} batches, ${(run.durationMs / 1000).toFixed(1)}s`);
    return run;
}

/**
 * Run the indexers of the shop synchronously, in registry order but with
 * {@link streamsBeforeProducts}, without {@link SKIPPED_INDEXERS}. A failing indexer does not stop the later ones; the error at the end
 * names every failed one. A lost connection does stop the run: each later indexer would only
 * wait out its own retries.
 */
export async function reindexShop(api: ShopwareApi): Promise<ReindexResult> {
    const started = Date.now();
    const listed = (await listIndexers(api)).filter((name) => !SKIPPED_INDEXERS.has(name));
    const names = streamsBeforeProducts(listed);
    logger.info(`Indexing shop (${names.length} indexers)...`, { cli: true });

    const indexers: IndexerRun[] = [];
    const failures: string[] = [];
    for (const name of names) {
        try {
            indexers.push(await runNamedIndexer(api, name));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(`  ✗ ${name}: ${message}`, { cli: true });
            failures.push(`${name}: ${message}`);
            if (isConnectionError(error)) break;
        }
    }
    if (failures.length > 0) {
        const done = `${indexers.length} of ${names.length} indexers finished`;
        throw new Error(`${done}, failed: ${failures.join("; ")}`);
    }

    const durationMs = Date.now() - started;
    logger.info(`✓ Indexed shop in ${(durationMs / 1000).toFixed(1)}s`, { cli: true });
    return { indexers, durationMs };
}
