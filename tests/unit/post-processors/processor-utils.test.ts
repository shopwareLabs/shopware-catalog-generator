import { describe, expect, test } from "bun:test";

import {
    isTransientShopwareSyncError,
    syncInChunks,
    syncWithRetry,
} from "../../../src/post-processors/processor-utils.js";
import { createTestContext } from "../../helpers/post-processor-context.js";

const DEADLOCK =
    "API POST _action/sync failed: 400 - SQLSTATE[40001]: Serialization failure: 1213 Deadlock found when trying to get lock";

/** Context whose sync calls throw the given errors in order, then succeed */
function contextFailingWith(errors: string[]) {
    const { context, mockApi } = createTestContext();
    const post = mockApi.post.bind(mockApi);
    let calls = 0;
    mockApi.post = async (endpoint, body) => {
        const error = errors[calls++];
        if (error) throw new Error(error);
        return post(endpoint, body);
    };
    return { context, calls: () => calls };
}

describe("isTransientShopwareSyncError", () => {
    test("returns true for deadlock and savepoint errors", () => {
        expect(isTransientShopwareSyncError(DEADLOCK)).toBe(true);
        expect(
            isTransientShopwareSyncError(
                "SQLSTATE[42000]: Syntax error or access violation: 1305 SAVEPOINT DOCTRINE_2 does not exist"
            )
        ).toBe(true);
        expect(isTransientShopwareSyncError("Lock wait timeout exceeded")).toBe(true);
    });

    test("returns false for non-transient errors", () => {
        expect(isTransientShopwareSyncError("Validation failed: missing required field")).toBe(
            false
        );
    });
});

describe("syncWithRetry", () => {
    test("retries deadlocks until the sync succeeds", async () => {
        const { context, calls } = contextFailingWith([DEADLOCK, DEADLOCK]);

        const result = await syncWithRetry(context, "test", {}, { baseDelayMs: 0 });

        expect(result).toEqual({ ok: true, status: 200 });
        expect(calls()).toBe(3);
    });

    test("gives up after the last attempt", async () => {
        const { context, calls } = contextFailingWith([DEADLOCK, DEADLOCK, DEADLOCK]);

        const result = await syncWithRetry(context, "test", {}, { baseDelayMs: 0 });

        expect(result.ok).toBe(false);
        expect(result.errorText).toBe(DEADLOCK);
        expect(calls()).toBe(3);
    });

    test("does not retry other errors", async () => {
        const { context, calls } = contextFailingWith(["Validation failed"]);

        const result = await syncWithRetry(context, "test", {}, { baseDelayMs: 0 });

        expect(result).toEqual({ ok: false, status: 500, errorText: "Validation failed" });
        expect(calls()).toBe(1);
    });
});

describe("syncInChunks", () => {
    const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `r${i}` }));

    test("writes rows in chunks of the given size", async () => {
        const { context, mockApi } = createTestContext();

        const result = await syncInChunks(
            context,
            "createRows",
            "product_review",
            "upsert",
            rows(5),
            { chunkSize: 2 }
        );

        expect(result).toEqual({ written: 5, errors: [], failedRows: [] });
        const sizes = mockApi.getCallsByEndpoint("_action/sync").map((call) => {
            const body = call.body as { createRows: { entity: string; payload: unknown[] } };
            expect(body.createRows.entity).toBe("product_review");
            return body.createRows.payload.length;
        });
        expect(sizes).toEqual([2, 2, 1]);
    });

    test("sends nothing for no rows", async () => {
        const { context, mockApi } = createTestContext();

        const result = await syncInChunks(context, "createRows", "product_review", "upsert", []);

        expect(result).toEqual({ written: 0, errors: [], failedRows: [] });
        expect(mockApi.getCallsByEndpoint("_action/sync")).toEqual([]);
    });

    test("passes skipFlows to every chunk", async () => {
        const { context, mockApi } = createTestContext();

        await syncInChunks(context, "createRows", "customer", "upsert", rows(3), {
            chunkSize: 2,
            skipFlows: true,
        });

        const options = mockApi.getCallsByEndpoint("_action/sync").map((call) => call.options);
        expect(options).toEqual([{ skipFlows: true }, { skipFlows: true }]);
    });

    test("reports a failed chunk and still writes the others", async () => {
        const { context } = contextFailingWith(["", "Validation failed"]);

        const result = await syncInChunks(context, "createRows", "product", "upsert", rows(5), {
            chunkSize: 2,
        });

        expect(result.written).toBe(3);
        expect(result.errors).toEqual([
            "createRows failed (rows 3-4 of 5): 500 - Validation failed",
        ]);
        expect(result.failedRows).toEqual([{ id: "r2" }, { id: "r3" }]);
    });
});
