import type { WriteOptions } from "../../src/shopware/api-helpers.js";
import type { OrderDeletionApi } from "../../src/shopware/order-deletion.js";

type Row = Record<string, unknown> & { id: string };

export interface FakeOrderShop {
    api: OrderDeletionApi;
    /** Rows per entity in search notation ("state-machine-history") */
    rows: Record<string, Row[]>;
    /** Writes in order: "document:d1,d2" or "version:v1:o1" */
    writes: string[];
    /** Whether every write skipped the flows */
    skippedFlows: boolean[];
    /** Writes that start with one of these fail */
    failing: string[];
}

interface SearchBody {
    filter: Array<{ field: string; value: string | string[] }>;
    page: number;
    limit: number;
}

/** Value of a field path like "orderCustomer.customerId" */
const valueAt = (row: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((value, key) => Object(value)[key] as unknown, row);

/** In-memory shop that knows searches by one field, sync deletes and version deletes */
export function createFakeOrderShop(rows: Record<string, Row[]>): FakeOrderShop {
    const writes: string[] = [];
    const skippedFlows: boolean[] = [];
    const failing: string[] = [];

    const write = (name: string, options?: WriteOptions): void => {
        if (failing.some((prefix) => name.startsWith(prefix))) throw new Error(`${name} failed`);
        writes.push(name);
        skippedFlows.push(options?.skipFlows ?? false);
    };
    const search = (entity: string, body: SearchBody): { data: Row[]; total: number } => {
        if (failing.includes(`search:${entity}`)) throw new Error(`search ${entity} failed`);
        const found = body.filter.reduce(
            (left, { field, value }) =>
                left.filter((row) => [value].flat().includes(`${valueAt(row, field)}`)),
            rows[entity] ?? []
        );
        const start = ((body.page ?? 1) - 1) * body.limit;
        return { data: found.slice(start, start + body.limit), total: found.length };
    };
    const api: OrderDeletionApi = {
        post: async <T = unknown>(
            endpoint: string,
            body?: unknown,
            options?: WriteOptions
        ): Promise<T> => {
            if (endpoint.startsWith("search/")) {
                return search(endpoint.slice("search/".length), body as SearchBody) as T;
            }
            const [, , versionId, , orderId] = endpoint.split("/");
            write(`version:${versionId}:${orderId}`, options);
            return {} as T;
        },
        syncEntities: async (operations, options) => {
            for (const { entity, payload } of Object.values(operations)) {
                const key = entity.replace(/_/g, "-");
                const gone = payload.map((row) => String(row.id));
                write(`${key}:${gone.join(",")}`, options);
                rows[key] = (rows[key] ?? []).filter((row) => !gone.includes(row.id));
            }
        },
    };
    return { api, rows, writes, skippedFlows, failing };
}
