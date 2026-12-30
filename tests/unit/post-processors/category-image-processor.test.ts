import { describe, expect, test } from "bun:test";

import {
    CategoryImageProcessor,
    categoryBannerMediaId,
} from "../../../src/post-processors/category-image-processor.js";
import { deterministicUUID } from "../../../src/utils/index.js";
import { ShopwareApiError } from "../../../src/utils/shopware-request.js";
import { createTestBlueprint } from "../../helpers/blueprint-factory.js";
import { createTestContext } from "../../helpers/post-processor-context.js";

const IMAGE = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
const HASH = deterministicUUID(IMAGE).slice(0, 8);
const BANNER_ID = categoryBannerMediaId("cat-1", HASH);

function setup(
    category: { mediaId: string | null },
    media: Array<{ id: string; fileName: string | null }>
) {
    const { context, mockApi } = createTestContext({
        salesChannelId: "sc-1",
        salesChannelName: "music",
        blueprint: createTestBlueprint({
            salesChannel: { name: "music", description: "Music store" },
        }),
    });
    mockApi.mockPostResponse("search/category", { data: [{ id: "cat-1", ...category }] });
    mockApi.mockPostResponse("search/media", { data: media });
    mockApi.mockPostResponse("search/media-default-folder", {
        data: [{ folder: { id: "folder-1" } }],
    });
    return { context, mockApi };
}

const syncBodies = (mockApi: ReturnType<typeof setup>["mockApi"]) =>
    mockApi.getCallsByEndpoint("_action/sync").map((call) => call.body);

describe("CategoryImageProcessor", () => {
    test("media ID depends on category and image content", () => {
        expect(categoryBannerMediaId("cat-1", "aaaa")).toBe(categoryBannerMediaId("cat-1", "aaaa"));
        expect(categoryBannerMediaId("cat-1", "aaaa")).not.toBe(
            categoryBannerMediaId("cat-1", "bbbb")
        );
        expect(categoryBannerMediaId("cat-1", "aaaa")).not.toBe(
            categoryBannerMediaId("cat-2", "aaaa")
        );
    });

    test("reuses the banner when the category already shows the same image", async () => {
        const { context, mockApi } = setup({ mediaId: BANNER_ID }, [
            { id: BANNER_ID, fileName: `Guitars-banner-${HASH}` },
        ]);

        const uploaded = await new CategoryImageProcessor().uploadCategoryImage(
            context,
            "cat-1",
            "Guitars",
            IMAGE
        );

        expect(uploaded).toBe(false);
        expect(mockApi.getCallsByEndpoint("_action/media/")).toHaveLength(0);
        expect(syncBodies(mockApi)).toEqual([]);
        expect(mockApi.deleteEntityMock).not.toHaveBeenCalled();
    });

    test("uploads a new banner with its media ID in the file name", async () => {
        const { context, mockApi } = setup({ mediaId: null }, []);

        const uploaded = await new CategoryImageProcessor().uploadCategoryImage(
            context,
            "cat-1",
            "Rock & Roll",
            IMAGE
        );

        expect(uploaded).toBe(true);
        const uploads = mockApi.getCallsByEndpoint("_action/media/");
        expect(uploads).toHaveLength(1);
        expect(uploads[0]?.endpoint).toContain(BANNER_ID);
        expect(uploads[0]?.endpoint).toContain(
            `fileName=Rock---Roll-banner-${BANNER_ID.slice(0, 12)}`
        );
        expect(syncBodies(mockApi)).toEqual([
            {
                createMedia: {
                    entity: "media",
                    action: "upsert",
                    payload: [
                        {
                            id: BANNER_ID,
                            private: false,
                            mediaFolderId: "folder-1",
                            alt: "Rock & Roll",
                            title: "Rock & Roll",
                        },
                    ],
                },
            },
            {
                updateCategory: {
                    entity: "category",
                    action: "upsert",
                    payload: [{ id: "cat-1", mediaId: BANNER_ID }],
                },
            },
        ]);
        expect(mockApi.deleteEntityMock).not.toHaveBeenCalled();
    });

    test("two stores with the same category and image get different file names", async () => {
        const { context, mockApi } = setup({ mediaId: null }, []);
        const processor = new CategoryImageProcessor();

        await processor.uploadCategoryImage(context, "cat-1", "Guitars", IMAGE);
        await processor.uploadCategoryImage(context, "cat-2", "Guitars", IMAGE);

        const fileNames = mockApi
            .getCallsByEndpoint("_action/media/")
            .map((call) => call.endpoint.split("fileName=")[1]);
        expect(new Set(fileNames).size).toBe(2);
    });

    test("fails when the file name is taken instead of linking an empty media", async () => {
        const { context, mockApi } = setup({ mediaId: null }, []);
        mockApi.postRaw = async () => {
            throw new ShopwareApiError("CONTENT__MEDIA_DUPLICATED_FILE_NAME", 400);
        };

        await expect(
            new CategoryImageProcessor().uploadCategoryImage(context, "cat-1", "Guitars", IMAGE)
        ).rejects.toThrow("Failed to upload category image: 400");
        expect(syncBodies(mockApi).some((body) => "updateCategory" in Object(body))).toBe(false);
    });

    test("replaces a changed banner and deletes the old media", async () => {
        const { context, mockApi } = setup({ mediaId: "media-old" }, []);
        mockApi.mockSearchResponse("category", []);

        const uploaded = await new CategoryImageProcessor().uploadCategoryImage(
            context,
            "cat-1",
            "Guitars",
            IMAGE
        );

        expect(uploaded).toBe(true);
        expect(mockApi.getCallsByEndpoint("_action/media/")).toHaveLength(1);
        expect(mockApi.deleteEntityMock).toHaveBeenCalledTimes(1);
        expect(mockApi.getCalls().find((c) => c.method === "delete")?.endpoint).toContain(
            "media-old"
        );
    });

    test("keeps the old media when another category still shows it", async () => {
        const { context, mockApi } = setup({ mediaId: "media-shared" }, []);
        mockApi.mockSearchResponse("category", [{ id: "cat-other" }]);

        await new CategoryImageProcessor().uploadCategoryImage(context, "cat-1", "Guitars", IMAGE);

        expect(mockApi.deleteEntityMock).not.toHaveBeenCalled();
    });

    test("relinks an uploaded banner without uploading the file again", async () => {
        const { context, mockApi } = setup({ mediaId: null }, [
            { id: BANNER_ID, fileName: `Guitars-banner-${HASH}` },
        ]);

        const uploaded = await new CategoryImageProcessor().uploadCategoryImage(
            context,
            "cat-1",
            "Guitars",
            IMAGE
        );

        expect(uploaded).toBe(true);
        expect(mockApi.getCallsByEndpoint("_action/media/")).toHaveLength(0);
        expect(syncBodies(mockApi)).toEqual([
            {
                updateCategory: {
                    entity: "category",
                    action: "upsert",
                    payload: [{ id: "cat-1", mediaId: BANNER_ID }],
                },
            },
        ]);
    });

    test("createMedia payload omits mediaFolderId when no folder is found", async () => {
        const { context, mockApi } = setup({ mediaId: null }, []);
        mockApi.mockPostResponse("search/media-default-folder", { data: [] });
        mockApi.mockPostResponse("search/media-folder", { data: [] });

        await new CategoryImageProcessor().uploadCategoryImage(context, "cat-1", "Guitars", IMAGE);

        const createBody = JSON.stringify(syncBodies(mockApi)[0]);
        expect(createBody).not.toContain("mediaFolderId");
        expect(createBody).toContain('"alt":"Guitars"');
    });

    test("ignores a failing delete of the replaced media", async () => {
        const { context, mockApi } = setup({ mediaId: "media-old" }, []);
        mockApi.mockSearchResponse("category", []);
        mockApi.deleteEntityMock.mockImplementation(() => {
            throw new Error("still referenced");
        });

        const uploaded = await new CategoryImageProcessor().uploadCategoryImage(
            context,
            "cat-1",
            "Guitars",
            IMAGE
        );

        expect(uploaded).toBe(true);
        expect(mockApi.deleteEntityMock).toHaveBeenCalled();
    });

    test("cleanupCategoryImages clears media for categories under sales channel root", async () => {
        const { context, mockApi } = createTestContext({
            salesChannelId: "sc-1",
            salesChannelName: "music",
            blueprint: createTestBlueprint({
                salesChannel: { name: "music", description: "Music store" },
            }),
        });

        mockApi.mockSearchResponse("sales-channel", [
            { id: "sc-1", navigationCategoryId: "root-cat" },
        ]);
        mockApi.mockSearchResponse("category", [
            { id: "cat-1", mediaId: "media-1" },
            { id: "cat-2", mediaId: "media-2" },
            { id: "cat-3", mediaId: null },
        ]);

        const processor = new CategoryImageProcessor();
        const deleted = await processor.cleanupCategoryImages(context);

        expect(deleted).toBe(2);
        expect(mockApi.syncEntitiesMock).toHaveBeenCalled();
    });
});
