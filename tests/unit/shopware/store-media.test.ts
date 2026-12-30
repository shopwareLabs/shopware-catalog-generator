import { describe, expect, test } from "bun:test";

import { deleteUnusedMedia, findStoreMediaIds } from "../../../src/shopware/store-media.js";

interface SearchBody {
    filter: Array<{ field?: string; value?: unknown; queries?: Array<{ value: string }> }>;
    page: number;
}
type Rows = Array<Record<string, unknown>>;

/** API double: `answer` returns the rows of a search, undefined = response without `data` */
function fakeApi(answer: (entity: string, body: SearchBody) => Rows | undefined) {
    const deleted: string[] = [];
    const searches: Array<{ entity: string; body: SearchBody }> = [];
    return {
        deleted,
        searches,
        post: async <T>(endpoint: string, body?: unknown): Promise<T> => {
            const entity = endpoint.replace("search/", "");
            searches.push({ entity, body: body as SearchBody });
            return { data: answer(entity, body as SearchBody) } as T;
        },
        deleteEntities: async (_entity: string, ids: string[]): Promise<void> => {
            deleted.push(...ids);
        },
    };
}

/** All searched media are unlinked, `json` answers the searches in the JSON fields */
function unlinkedMedia(json: (entity: string, body: SearchBody) => Rows | undefined) {
    return fakeApi((entity, body) => {
        if (entity !== "media") return json(entity, body);
        return ((body.filter[0]?.value ?? []) as string[]).map((id) => ({ id }));
    });
}

describe("findStoreMediaIds", () => {
    test("collects files by name, cached banners and banners of the store's categories", async () => {
        const api = fakeApi((entity, body) => {
            if (entity === "category") {
                return [
                    { media: { id: "banner-1", fileName: "Rock-Pop-banner-0a1b2c3d4e5f" } },
                    { media: { id: "banner-old", fileName: "Jazz-banner-0a1b2c3d" } },
                    { media: { id: "own-upload", fileName: "summer-banner-final" } },
                    { media: null },
                ];
            }
            return body.filter[0]?.field === "fileName" ? [{ id: "logo" }] : [{ id: "banner-1" }];
        });

        const ids = await findStoreMediaIds(api, {
            fileNames: ["store-logo"],
            mediaIds: ["banner-1"],
            rootCategoryId: "root",
        });

        expect([...ids].sort()).toEqual(["banner-1", "banner-old", "logo"]);
    });

    test("does not search categories without a SalesChannel", async () => {
        const api = fakeApi(() => []);

        await findStoreMediaIds(api, { fileNames: ["a"], mediaIds: [], rootCategoryId: null });

        expect(api.searches.map((s) => s.entity)).toEqual(["media"]);
    });

    test("reads every result page", async () => {
        const api = fakeApi((_entity, body) =>
            Array.from({ length: body.page === 1 ? 500 : 2 }, (_, i) => ({
                id: `m-${body.page}-${i}`,
            }))
        );

        const ids = await findStoreMediaIds(api, {
            fileNames: ["a"],
            mediaIds: [],
            rootCategoryId: null,
        });

        expect(ids).toHaveLength(502);
    });
});

describe("deleteUnusedMedia", () => {
    test("keeps media with a usage association", async () => {
        const api = fakeApi((entity) => (entity === "media" ? [{ id: "free" }] : []));

        expect(await deleteUnusedMedia(api, ["free", "linked"])).toEqual({ deleted: 1, kept: 1 });
        expect(api.deleted).toEqual(["free"]);
        const fields = api.searches[0]?.body.filter.map((f) => f.field);
        expect(fields).toContain("cmsBlocks.id");
        expect(fields).toContain("productMedia.id");
    });

    test("does not count media that is already gone as kept", async () => {
        const api = fakeApi((entity, body) => {
            if (entity !== "media") return [];
            const isUsageSearch = body.filter.length > 1;
            return isUsageSearch ? [{ id: "free" }] : [{ id: "linked" }];
        });

        const result = await deleteUnusedMedia(api, ["free", "linked", "gone"]);

        expect(result).toEqual({ deleted: 1, kept: 1 });
        expect(api.searches.at(-1)?.body.filter[0]?.value).toEqual(["linked", "gone"]);
    });

    test("keeps media named in layout elements, page overrides and theme settings", async () => {
        const api = unlinkedMedia((entity) => {
            if (entity === "cms-slot") {
                return [{ translations: [{ config: { media: { value: "IN-SLOT" } } }] }];
            }
            if (entity === "landing-page") {
                return [{ translations: [{ slotConfig: { s: { media: { value: "in-page" } } } }] }];
            }
            if (entity === "theme") return [{ configValues: { logo: { value: "in-theme" } } }];
            return [];
        });

        const result = await deleteUnusedMedia(api, ["in-slot", "in-page", "in-theme", "free"]);

        expect(result).toEqual({ deleted: 1, kept: 3 });
        expect(api.deleted).toEqual(["free"]);
    });

    test("deletes nothing when a usage search has no result list", async () => {
        const api = unlinkedMedia((entity) => (entity === "theme" ? undefined : []));

        await expect(deleteUnusedMedia(api, ["free"])).rejects.toThrow("no result list");
        expect(api.deleted).toEqual([]);
    });

    test("checks large lists in chunks", async () => {
        const api = unlinkedMedia(() => []);
        const ids = Array.from({ length: 120 }, (_, i) => `m-${i}`);

        expect(await deleteUnusedMedia(api, ids)).toEqual({ deleted: 120, kept: 0 });
        expect(api.searches.filter((s) => s.entity === "media")).toHaveLength(3);
    });
});
