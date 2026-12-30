/**
 * Pages and themes of a store whose SalesChannel is already gone. The processor cleanup needs
 * the SalesChannel, so without this step they stay and keep their images in use.
 */

import { logger, toStoreScopedName, toStoreThemeName } from "../utils/index.js";
import { searchAll, type StoreMediaApi } from "./store-media.js";

/** Entities named after the store, in deletion order: a landing page holds its layout */
function leftoverSearches(
    storeName: string
): Array<{ entity: string; name: string; unusedFields: string[] }> {
    const pageSuffix = toStoreScopedName("", storeName);
    return [
        { entity: "landing_page", name: pageSuffix, unusedFields: ["salesChannels.id"] },
        {
            entity: "cms_page",
            name: pageSuffix,
            unusedFields: ["categories.id", "landingPages.id", "products.id"],
        },
        {
            entity: "theme",
            name: toStoreThemeName(storeName),
            // Themes of plugins have a technical name, generated child themes do not
            unusedFields: ["salesChannels.id", "technicalName"],
        },
    ];
}

/** Delete the pages and the theme of a deleted store, except those something still uses */
export async function deleteStoreLeftovers(api: StoreMediaApi, storeName: string): Promise<number> {
    let deleted = 0;
    for (const { entity, name, unusedFields } of leftoverSearches(storeName)) {
        const rows = await searchAll<{ id: string; name?: string | null }>(
            api,
            entity.replaceAll("_", "-"),
            {
                filter: [
                    { type: "contains", field: "name", value: name.trim() },
                    ...unusedFields.map((field) => ({ type: "equals", field, value: null })),
                ],
            }
        );
        const ids = rows
            .filter((row) => (entity === "theme" ? row.name === name : row.name?.endsWith(name)))
            .map((row) => row.id);
        if (ids.length === 0) continue;
        await api.deleteEntities(entity, ids);
        deleted += ids.length;
    }
    logger.info(`Deleted ${deleted} leftover pages and themes of "${storeName}"`);
    return deleted;
}
