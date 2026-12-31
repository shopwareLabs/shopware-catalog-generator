/**
 * Delete orders with everything Shopware leaves behind: documents and their files, the order
 * versions that documents and the order page of the administration create, and the state history.
 *
 * Document media is private (no search finds it). An order version is only known through its
 * document or the version log, which Shopware empties after 30 days. So nothing that is still needed to find other data is deleted while a step before it
 * failed, and an error names the IDs that no later run can find again.
 */

import type { ShopwareApi } from "./api-helpers.js";

import { chunkArray } from "../utils/index.js";
import { planOrderBatches } from "./order-batches.js";
import { searchAll } from "./store-media.js";

/** Part of `ShopwareApi` this needs (`context.api` of a processor, `apiHelpers` of the cleanup) */
export type OrderDeletionApi = Pick<ShopwareApi, "post" | "syncEntities">;

export interface OrderDeletionResult {
    /** Deleted orders, in a dry run the orders that would be deleted */
    deleted: number;
    errors: string[];
}

interface OrderRow {
    id: string;
    deliveries?: Array<{ id: string }> | null;
    transactions?: Array<{ id: string }> | null;
}

interface DocumentRow {
    id: string;
    orderId: string;
    orderVersionId?: string | null;
    referencedDocumentId?: string | null;
    documentMediaFileId?: string | null;
    /** Shopware 6.6.10 and newer */
    documentA11yMediaFileId?: string | null;
}

interface OrderVersion {
    orderId: string;
    versionId: string;
}

const LIVE_VERSION_ID = "0fa91ce3e96a4bc2be4bd9ce752c3425";
const ORDER_CHUNK_SIZE = 100;
const DELETE_CHUNK_SIZE = 250;
/** Deleting must not send mails or start flows of the shop */
const WRITE_OPTIONS = { skipFlows: true };

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const unique = (ids: Array<string | null | undefined>): string[] => [
    ...new Set(ids.filter((id): id is string => Boolean(id))),
];

/** Delete rows through sync, without flows. IDs that no longer exist are no error for Shopware. */
export async function deleteRows(
    api: OrderDeletionApi,
    entity: string,
    ids: string[]
): Promise<void> {
    for (const chunk of chunkArray(ids, DELETE_CHUNK_SIZE)) {
        const payload = chunk.map((id) => ({ id }));
        await api.syncEntities(
            { [`delete-${entity}`]: { entity, action: "delete", payload } },
            WRITE_OPTIONS
        );
    }
}

const keptMessage = (orderIds: string[], error: unknown): string =>
    `${orderIds.length} order(s) not deleted: ${errorMessage(error)}`;

/**
 * Delete orders completely. Orders that no longer exist are skipped.
 *
 * When a step fails, the orders of that chunk (100) stay, the other chunks go on.
 */
export async function deleteOrders(
    api: OrderDeletionApi,
    orderIds: string[],
    { dryRun }: { dryRun: boolean }
): Promise<OrderDeletionResult> {
    const result: OrderDeletionResult = { deleted: 0, errors: [] };
    const ids = unique(orderIds);
    let batches: string[][];
    try {
        batches = await planOrderBatches(api, ids, ORDER_CHUNK_SIZE);
    } catch (error) {
        return { deleted: 0, errors: [keptMessage(ids, error)] };
    }
    for (const chunk of batches) {
        const { deleted, errors } = await deleteOrderChunk(api, chunk, dryRun);
        result.deleted += deleted;
        result.errors.push(...errors);
    }
    return result;
}

async function deleteOrderChunk(
    api: OrderDeletionApi,
    orderIds: string[],
    dryRun: boolean
): Promise<OrderDeletionResult> {
    try {
        const orders = await findOrders(api, orderIds);
        if (dryRun || orders.length === 0) return { deleted: orders.length, errors: [] };

        const ids = orders.map((order) => order.id);
        const documents = await findDocuments(api, ids);
        // Before anything is deleted: a failed lookup must leave the order in place
        const historyIds = await findHistoryIds(api, orders);
        const versions = await findLoggedVersions(api, ids);

        const errors = await deleteDocuments(api, documents, versions);
        if (errors.length > 0) {
            return { deleted: 0, errors: [...errors, `${ids.length} order(s) were kept`] };
        }
        await deleteRows(api, "order", ids);
        return { deleted: ids.length, errors: await deleteHistory(api, historyIds) };
    } catch (error) {
        return { deleted: 0, errors: [keptMessage(orderIds, error)] };
    }
}

async function findOrders(api: OrderDeletionApi, orderIds: string[]): Promise<OrderRow[]> {
    return searchAll<OrderRow>(api, "order", {
        filter: [{ type: "equalsAny", field: "id", value: orderIds }],
        associations: { deliveries: {}, transactions: {} },
        includes: {
            order: ["id", "deliveries", "transactions"],
            order_delivery: ["id"],
            order_transaction: ["id"],
        },
        sort: [{ field: "id" }],
    });
}

async function findDocuments(api: OrderDeletionApi, orderIds: string[]): Promise<DocumentRow[]> {
    return searchAll<DocumentRow>(api, "document", {
        filter: [{ type: "equalsAny", field: "orderId", value: orderIds }],
        // Shopware ignores included fields it does not know (documentA11yMediaFileId before 6.6.10)
        includes: {
            document: [
                "id",
                "orderId",
                "orderVersionId",
                "referencedDocumentId",
                "documentMediaFileId",
                "documentA11yMediaFileId",
            ],
        },
        sort: [{ field: "id" }],
    });
}

/**
 * Order versions from the version log. The administration creates one when an order is opened and
 * leaves it behind when the browser tab is closed.
 */
async function findLoggedVersions(
    api: OrderDeletionApi,
    orderIds: string[]
): Promise<OrderVersion[]> {
    const rows = await searchAll<{ entityId: { id: string; versionId: string } }>(
        api,
        "version-commit-data",
        {
            filter: [
                { type: "equals", field: "entityName", value: "order" },
                { type: "equals", field: "action", value: "clone" },
                { type: "equalsAny", field: "entityId.id", value: orderIds },
            ],
            includes: { version_commit_data: ["entityId"] },
            sort: [{ field: "id" }],
        }
    );
    return rows.map(({ entityId }) => ({ orderId: entityId.id, versionId: entityId.versionId }));
}

async function findHistoryIds(api: OrderDeletionApi, orders: OrderRow[]): Promise<string[]> {
    const referencedIds = orders.flatMap((order) => [
        order.id,
        ...(order.deliveries ?? []).map((delivery) => delivery.id),
        ...(order.transactions ?? []).map((transaction) => transaction.id),
    ]);
    const rows = await searchAll<{ id: string }>(api, "state-machine-history", {
        filter: [{ type: "equalsAny", field: "referencedId", value: referencedIds }],
        includes: { state_machine_history: ["id"] },
        sort: [{ field: "id" }],
    });
    return rows.map((row) => row.id);
}

async function deleteHistory(api: OrderDeletionApi, historyIds: string[]): Promise<string[]> {
    try {
        await deleteRows(api, "state_machine_history", historyIds);
        return [];
    } catch (error) {
        return [
            `State history of deleted orders not deleted (state_machine_history ${historyIds.join(", ")}): ${errorMessage(error)}`,
        ];
    }
}

/**
 * Delete documents, then the files of those that are really gone and the order versions. This also
 * runs after a partial failure, because nothing else knows the IDs of their files and versions.
 */
async function deleteDocuments(
    api: OrderDeletionApi,
    documents: DocumentRow[],
    loggedVersions: OrderVersion[]
): Promise<string[]> {
    const { deleted, remaining, errors } = await deleteDocumentRows(api, documents);
    return [
        ...errors,
        ...(await deleteDocumentMedia(api, deleted)),
        ...(await deleteOrderVersions(
            api,
            [...deleted.map(versionOfDocument), ...loggedVersions],
            remaining
        )),
    ];
}

/** Storno and credit notes reference the invoice, so documents nothing references go first */
async function deleteDocumentRows(
    api: OrderDeletionApi,
    documents: DocumentRow[]
): Promise<{ deleted: DocumentRow[]; remaining: DocumentRow[]; errors: string[] }> {
    const deleted: DocumentRow[] = [];
    let remaining = documents;
    while (remaining.length > 0) {
        const referenced = new Set(remaining.map((document) => document.referencedDocumentId));
        const free = remaining.filter((document) => !referenced.has(document.id));
        const batch = (free.length > 0 ? free : remaining).slice(0, DELETE_CHUNK_SIZE);
        const batchIds = batch.map((document) => document.id);
        try {
            await deleteRows(api, "document", batchIds);
        } catch (error) {
            const message = `${remaining.length} document(s) not deleted: ${errorMessage(error)}`;
            return { deleted, remaining, errors: [message] };
        }
        deleted.push(...batch);
        const gone = new Set(batchIds);
        remaining = remaining.filter((document) => !gone.has(document.id));
    }
    return { deleted, remaining, errors: [] };
}

/** Shopware 6.6 keeps the files of a deleted document, newer versions delete them */
async function deleteDocumentMedia(
    api: OrderDeletionApi,
    documents: DocumentRow[]
): Promise<string[]> {
    const mediaIds = unique(
        documents.flatMap((d) => [d.documentMediaFileId, d.documentA11yMediaFileId])
    );
    try {
        await deleteRows(api, "media", mediaIds);
        return [];
    } catch (error) {
        return [
            `Files of deleted documents not deleted (media ${mediaIds.join(", ")}): ${errorMessage(error)}`,
        ];
    }
}

const versionOfDocument = (document: DocumentRow): OrderVersion => ({
    orderId: document.orderId,
    versionId: document.orderVersionId ?? LIVE_VERSION_ID,
});

/** Delete order versions, except the live one and those a remaining document still uses */
async function deleteOrderVersions(
    api: OrderDeletionApi,
    versions: OrderVersion[],
    remaining: DocumentRow[]
): Promise<string[]> {
    const inUse = new Set(remaining.map((document) => document.orderVersionId));
    const orderIdByVersion = new Map<string, string>();
    for (const { orderId, versionId } of versions) {
        if (versionId === LIVE_VERSION_ID || inUse.has(versionId)) continue;
        orderIdByVersion.set(versionId, orderId);
    }

    const errors: string[] = [];
    for (const [versionId, orderId] of orderIdByVersion) {
        try {
            await api.post(`_action/version/${versionId}/order/${orderId}`, {}, WRITE_OPTIONS);
        } catch (error) {
            errors.push(
                `Version ${versionId} of order ${orderId} not deleted: ${errorMessage(error)}`
            );
        }
    }
    return errors;
}
