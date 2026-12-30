import { describe, expect, spyOn, test } from "bun:test";

import type { AdminApiClient } from "../../../src/shopware/admin-client.js";

import { ShopwareApiHelpers } from "../../../src/shopware/api-helpers.js";

function createApi(): ShopwareApiHelpers {
    const client = {
        invoke: async () => ({ data: {} }),
        getSessionData: () => ({ accessToken: "token", expirationTime: Date.now() + 3_600_000 }),
    } as unknown as AdminApiClient;
    return new ShopwareApiHelpers(client, "http://localhost");
}

function deletedIdsPerSync(calls: unknown[][]): number[] {
    return calls.map((args) => {
        const operations = Object.values(args[0] as Record<string, { payload: unknown[] }>);
        return operations[0]?.payload.length ?? 0;
    });
}

describe("ShopwareApiHelpers.deleteEntities", () => {
    test("deletes many IDs in chunks of 1000, one sync per chunk", async () => {
        const api = createApi();
        const sync = spyOn(api, "syncEntities").mockResolvedValue(undefined);
        const ids = Array.from({ length: 2500 }, (_, i) => `id-${i}`);

        await api.deleteEntities("product_media", ids);

        expect(deletedIdsPerSync(sync.mock.calls)).toEqual([1000, 1000, 500]);
        expect(sync.mock.calls[0]?.[0]).toMatchObject({
            "delete-product_media": { entity: "product_media", action: "delete" },
        });
    });

    test("sends nothing without IDs", async () => {
        const api = createApi();
        const sync = spyOn(api, "syncEntities").mockResolvedValue(undefined);

        await api.deleteEntities("product_media", []);

        expect(sync).not.toHaveBeenCalled();
    });
});
