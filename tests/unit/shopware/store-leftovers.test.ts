import { describe, expect, test } from "bun:test";

import { deleteStoreLeftovers } from "../../../src/shopware/store-leftovers.js";

interface SearchBody {
    filter: Array<{ type: string; field: string; value: unknown }>;
}

function fakeApi(rows: Record<string, Array<{ id: string; name: string }>> | null) {
    const deleted: string[] = [];
    const filters: Record<string, SearchBody["filter"]> = {};
    return {
        deleted,
        filters,
        post: async <T>(endpoint: string, body?: unknown): Promise<T> => {
            const entity = endpoint.replace("search/", "");
            filters[entity] = (body as SearchBody).filter;
            return (rows ? { data: rows[entity] ?? [] } : {}) as T;
        },
        deleteEntities: async (entity: string, ids: string[]): Promise<void> => {
            deleted.push(...ids.map((id) => `${entity}:${id}`));
        },
    };
}

describe("deleteStoreLeftovers", () => {
    test("deletes landing pages first, then layouts and the theme", async () => {
        const api = fakeApi({
            "landing-page": [{ id: "l1", name: "Text Elements [music]" }],
            "cms-page": [{ id: "p1", name: "Home Listing [music]" }],
            theme: [{ id: "t1", name: "Music Theme" }],
        });

        expect(await deleteStoreLeftovers(api, "music")).toBe(3);
        expect(api.deleted).toEqual(["landing_page:l1", "cms_page:p1", "theme:t1"]);
    });

    test("keeps entities whose name only contains the store name", async () => {
        const api = fakeApi({
            "cms-page": [{ id: "p1", name: "Home [music] copy" }],
            theme: [{ id: "t1", name: "Sheet Music Theme" }],
        });

        expect(await deleteStoreLeftovers(api, "music")).toBe(0);
        expect(api.deleted).toEqual([]);
    });

    test("asks only for entities that nothing uses", async () => {
        const api = fakeApi({});
        await deleteStoreLeftovers(api, "music");

        const unused = (entity: string): string[] =>
            (api.filters[entity] ?? []).filter((f) => f.value === null).map((f) => f.field);
        expect(unused("landing-page")).toEqual(["salesChannels.id"]);
        expect(unused("cms-page")).toEqual(["categories.id", "landingPages.id", "products.id"]);
        expect(unused("theme")).toEqual(["salesChannels.id", "technicalName"]);
    });

    test("throws when a search has no result list", async () => {
        await expect(deleteStoreLeftovers(fakeApi(null), "music")).rejects.toThrow(
            "no result list"
        );
    });
});
