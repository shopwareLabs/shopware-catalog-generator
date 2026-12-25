/** Unit tests for ShopwareHydrator.getOrCreateMediaFolder: folder configuration and repair. */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ShopwareHydrator } from "../../../src/shopware/hydrator.js";
import { logger } from "../../../src/utils/index.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

type SyncOp = { entity: string; action: string; payload: Array<Record<string, unknown>> };

const PRODUCT_FOLDER = { id: "product-folder", configurationId: "product-config" };

/** Shop with the given "Property Images" folder and product default folder */
function mediaShop(shop: {
    existing?: Record<string, unknown>;
    productFolder?: Record<string, unknown>;
}): { hydrator: ShopwareHydrator; syncOps: SyncOp[] } {
    const syncOps: SyncOp[] = [];
    const client = createMockAdminClientWithInvoke(async (operation, params) => {
        if (operation.includes("_action/sync")) {
            syncOps.push(...((params.body as SyncOp[]) ?? []));
            return {};
        }
        if (operation.includes("search/media-default-folder")) {
            // The row's own ID is not a configuration ID
            return { data: { data: [{ id: "default-folder-row", folder: shop.productFolder }] } };
        }
        if (operation.includes("search/media-folder")) {
            return { data: { data: shop.existing ? [shop.existing] : [] } };
        }
        return { data: { data: [] } };
    });
    return { hydrator: new ShopwareHydrator(client), syncOps };
}

beforeEach(() => logger.setMcpMode(true));
afterEach(() => logger.setMcpMode(false));

describe("ShopwareHydrator.getOrCreateMediaFolder", () => {
    test("creates the folder below the product folder with its configuration", async () => {
        const { hydrator, syncOps } = mediaShop({ productFolder: PRODUCT_FOLDER });

        const id = await hydrator.getOrCreateMediaFolder("Property Images");

        expect(syncOps).toHaveLength(1);
        expect(syncOps[0]?.entity).toBe("media_folder");
        expect(syncOps[0]?.payload).toEqual([
            {
                id,
                name: "Property Images",
                parentId: "product-folder",
                useParentConfiguration: true,
                configurationId: "product-config",
            },
        ]);
    });

    test("keeps an existing folder with a valid configuration", async () => {
        const { hydrator, syncOps } = mediaShop({
            existing: { id: "folder-1", configuration: { id: "own-config" } },
            productFolder: PRODUCT_FOLDER,
        });

        expect(await hydrator.getOrCreateMediaFolder("Property Images")).toBe("folder-1");
        expect(syncOps).toEqual([]);
    });

    test("repairs an existing folder whose configuration does not exist", async () => {
        const { hydrator, syncOps } = mediaShop({
            existing: { id: "folder-1", configurationId: "default-folder-row" },
            productFolder: PRODUCT_FOLDER,
        });

        expect(await hydrator.getOrCreateMediaFolder("Property Images")).toBe("folder-1");
        expect(syncOps[0]?.payload[0]).toMatchObject({
            id: "folder-1",
            parentId: "product-folder",
            configurationId: "product-config",
        });
    });

    test("gives the folder its own configuration when the shop has no product folder", async () => {
        const { hydrator, syncOps } = mediaShop({});

        await hydrator.getOrCreateMediaFolder("Property Images");

        expect(syncOps[0]?.payload[0]).toMatchObject({
            useParentConfiguration: false,
            configuration: { createThumbnails: true },
        });
    });
});
