/**
 * Small helpers shared by the post-processors
 */

import type { WriteOptions } from "../shopware/api-helpers.js";
import type { BlueprintProduct, ProductMetadata } from "../types/index.js";
import type { PostProcessorContext } from "./index.js";

import { apiPost, isTransientShopwareSyncError, logger, sleep } from "../utils/index.js";

/** Message of a caught error (Error message, else the value as string) */
/**
 * Metadata of a product: the cached file (`metadata/{id}.json`), else the blueprint's.
 * Copies of a scaled catalog (`blueprint scale`) are built in memory and have no file.
 */
export function productMetadata(
    context: PostProcessorContext,
    product: BlueprintProduct
): ProductMetadata {
    return (
        context.cache.loadProductMetadata(context.salesChannelName, product.id) ?? product.metadata
    );
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export { isTransientShopwareSyncError } from "../utils/index.js";

export interface SyncResult {
    ok: boolean;
    status: number;
    errorText?: string;
}

export interface SyncRetryOptions extends WriteOptions {
    attempts?: number;
    /** Delay before the first retry, doubled for each further retry */
    baseDelayMs?: number;
}

/**
 * POST _action/sync and retry transient errors (deadlocks) with backoff.
 * Parallel post-processors write the same tables, so MySQL deadlocks happen.
 * Never throws: other errors are returned on the first attempt.
 */
export async function syncWithRetry(
    context: PostProcessorContext,
    operationName: string,
    payload: unknown,
    { attempts = 3, baseDelayMs = 500, skipFlows }: SyncRetryOptions = {}
): Promise<SyncResult> {
    let delayMs = baseDelayMs;
    for (let attempt = 1; ; attempt++) {
        const result = await trySync(context, payload, { skipFlows });
        const retry = !result.ok && attempt < attempts;
        if (!retry || !isTransientShopwareSyncError(result.errorText ?? "")) return result;

        logger.warn(
            `Transient Shopware sync error during ${operationName} (attempt ${attempt}/${attempts}). Retrying in ${delayMs}ms...`,
            { cli: true }
        );
        await sleep(delayMs);
        delayMs *= 2;
    }
}

async function trySync(
    context: PostProcessorContext,
    payload: unknown,
    options: WriteOptions
): Promise<SyncResult> {
    try {
        const response = await apiPost(context, "_action/sync", payload, options);
        if (response.ok) return { ok: true, status: response.status };
        return { ok: false, status: response.status, errorText: await response.text() };
    } catch (error) {
        return { ok: false, status: 500, errorText: errorMessage(error) };
    }
}

/** Rows per `_action/sync` request for bulk writes */
export const SYNC_CHUNK_SIZE = 250;

export interface ChunkedSyncOptions extends WriteOptions {
    /** Rows per request (default SYNC_CHUNK_SIZE) */
    chunkSize?: number;
}

export interface ChunkedSyncResult {
    /** Rows in chunks Shopware accepted */
    written: number;
    /** One message per failed chunk */
    errors: string[];
    /** Rows of the failed chunks (the same objects that were passed in) */
    failedRows: Array<Record<string, unknown>>;
}

/**
 * Write many rows of one entity in sync requests of `chunkSize` rows, one after another
 * (parallel chunks deadlock on the same tables). A failed chunk does not stop the others.
 * Never throws.
 */
export async function syncInChunks(
    context: PostProcessorContext,
    operationName: string,
    entity: string,
    action: "upsert" | "delete",
    rows: Array<Record<string, unknown>>,
    { chunkSize = SYNC_CHUNK_SIZE, skipFlows }: ChunkedSyncOptions = {}
): Promise<ChunkedSyncResult> {
    const result: ChunkedSyncResult = { written: 0, errors: [], failedRows: [] };
    for (let start = 0; start < rows.length; start += chunkSize) {
        const payload = rows.slice(start, start + chunkSize);
        const sync = await syncWithRetry(
            context,
            operationName,
            { [operationName]: { entity, action, payload } },
            { skipFlows }
        );
        if (sync.ok) {
            result.written += payload.length;
            continue;
        }
        result.failedRows.push(...payload);
        const range = `rows ${start + 1}-${start + payload.length} of ${rows.length}`;
        result.errors.push(
            `${operationName} failed (${range}): ${sync.status} - ${sync.errorText ?? ""}`
        );
    }
    return result;
}

/** A sync row and the ID of what it belongs to (a product, a category, ...) */
export interface OwnedRow {
    ownerId: string;
    row: Record<string, unknown>;
}

/**
 * `syncInChunks` for rows that belong to an owner. Rows of owners in `failed` are not sent;
 * the owners of rows in a failed chunk are added to `failed`, so later steps leave them out.
 * Chunk errors are appended to `errors`.
 */
export async function syncOwnedRows(
    context: PostProcessorContext,
    operationName: string,
    entity: string,
    action: "upsert" | "delete",
    rows: OwnedRow[],
    failed: Set<string>,
    errors: string[]
): Promise<void> {
    const live = rows.filter((r) => !failed.has(r.ownerId));
    const ownerOf = new Map(live.map((r) => [r.row, r.ownerId]));
    const result = await syncInChunks(
        context,
        operationName,
        entity,
        action,
        live.map((r) => r.row)
    );
    errors.push(...result.errors);
    for (const row of result.failedRows) {
        const owner = ownerOf.get(row);
        if (owner) failed.add(owner);
    }
}
