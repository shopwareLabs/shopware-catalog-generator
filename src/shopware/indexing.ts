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

export interface RunIndexerOptions {
    /** First delay of the connection retry (ms), doubled per retry */
    retryDelayMs?: number;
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
    let offset: unknown = 0;
    for (let calls = 1; calls <= MAX_CALLS_PER_INDEXER; calls++) {
        const body = { offset };
        const response = await retryOnConnectionError(
            () => api.post<IterateResponse>(`_action/indexing/${name}`, body),
            `${name} batch ${calls}`,
            ITERATE_RETRY_ATTEMPTS,
            retryDelayMs
        );
        if (response.finish !== false) {
            return { name, calls, durationMs: Date.now() - started };
        }
        logIndexingProgress(name, calls, started);
        offset = response.offset?.offset;
    }
    throw new Error(`Indexer ${name} did not finish after ${MAX_CALLS_PER_INDEXER} calls`);
}

/** Log a line every {@link INDEXING_PROGRESS_EVERY} batches */
export function logIndexingProgress(name: string, calls: number, started: number): void {
    if (calls % INDEXING_PROGRESS_EVERY !== 0) return;
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    logger.info(`  ${name}: ${calls} batches, ${seconds}s`, { cli: true });
}

/** Run every indexer of the shop synchronously, in registry order */
export async function reindexShop(api: ShopwareApi): Promise<ReindexResult> {
    const started = Date.now();
    const names = await listIndexers(api);
    logger.info(`Indexing shop (${names.length} indexers)...`, { cli: true });

    const indexers: IndexerRun[] = [];
    for (const name of names) {
        const run = await runIndexer(api, name);
        logger.info(`  ${name}: ${run.calls} batches, ${(run.durationMs / 1000).toFixed(1)}s`);
        indexers.push(run);
    }

    const durationMs = Date.now() - started;
    logger.info(`✓ Indexed shop in ${(durationMs / 1000).toFixed(1)}s`, { cli: true });
    return { indexers, durationMs };
}
