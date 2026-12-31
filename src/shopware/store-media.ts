/**
 * Page, banner and theme images of one store: find them, and delete the ones nothing shows.
 *
 * Shopware does not protect most of these files. Deleting a media empties the banner, layout or
 * logo that shows it, and the IDs in layout and theme settings are plain JSON without a foreign
 * key. So every usage is checked first, and a check without an answer stops the cleanup.
 */

import type { ShopwareApi } from "./api-helpers.js";

import { chunkArray, logger } from "../utils/index.js";

export type StoreMediaApi = Pick<ShopwareApi, "post" | "deleteEntities">;

export interface StoreMediaQuery {
    /** Exact file names of the store's page and theme images */
    fileNames: string[];
    /** Media IDs known without Shopware (banners computed from the cache) */
    mediaIds: string[];
    /** Root category of the store, null when the SalesChannel no longer exists */
    rootCategoryId: string | null;
}

export interface StoreMediaCleanupResult {
    deleted: number;
    /** Files that something still shows */
    kept: number;
}

const PAGE_SIZE = 500;
/** Media per usage check: every ID is one `contains` on the JSON fields */
const MEDIA_CHUNK_SIZE = 50;
/** File names given by the category banner upload: `<category>-banner-<media ID or hash>` */
const BANNER_FILE_NAME = /-banner-[0-9a-f]{8,12}$/;

/** Media associations that mean "in use" and exist in every supported Shopware version */
const MEDIA_USAGE_ASSOCIATIONS = [
    "avatarUsers",
    "categories",
    "cmsBlocks",
    "cmsPages",
    "cmsSections",
    "documentBaseConfigs",
    "documents",
    "mailTemplateMedia",
    "orderLineItems",
    "paymentMethods",
    "productConfiguratorSettings",
    "productDownloads",
    "productManufacturers",
    "productMedia",
    "propertyGroupOptions",
    "shippingMethods",
];

/** JSON fields that hold media IDs: layout elements, their overrides per page, theme settings */
const MEDIA_JSON_FIELDS: Array<{ entity: string; field: string; translated: boolean }> = [
    { entity: "cms-slot", field: "config", translated: true },
    { entity: "category", field: "slotConfig", translated: true },
    { entity: "landing-page", field: "slotConfig", translated: true },
    { entity: "product", field: "slotConfig", translated: true },
    { entity: "theme", field: "configValues", translated: false },
    { entity: "theme", field: "baseConfig", translated: false },
];

/** Search every page. Throws without a result list: "no answer" must not read as "unused". */
export async function searchAll<T>(
    api: Pick<ShopwareApi, "post">,
    entity: string,
    body: Record<string, unknown>
): Promise<T[]> {
    const rows: T[] = [];
    for (let page = 1; ; page++) {
        const result = await api.post<{ data?: T[] } | null>(`search/${entity}`, {
            ...body,
            limit: PAGE_SIZE,
            page,
        });
        const items = result?.data;
        if (!Array.isArray(items)) throw new Error(`Search for ${entity} returned no result list`);
        rows.push(...items);
        if (items.length < PAGE_SIZE) return rows;
    }
}

async function findMediaIds(
    api: StoreMediaApi,
    field: "id" | "fileName",
    values: string[]
): Promise<string[]> {
    if (values.length === 0) return [];
    const media = await searchAll<{ id: string }>(api, "media", {
        filter: [{ type: "equalsAny", field, value: values }],
        includes: { media: ["id"] },
    });
    return media.map((m) => m.id);
}

/** Generated banners of the categories below a root category (not images a user picked) */
async function findBannerMediaIds(api: StoreMediaApi, rootCategoryId: string): Promise<string[]> {
    const categories = await searchAll<{ media?: { id: string; fileName?: string | null } | null }>(
        api,
        "category",
        {
            filter: [
                { type: "contains", field: "path", value: `|${rootCategoryId}|` },
                { type: "not", queries: [{ type: "equals", field: "mediaId", value: null }] },
            ],
            associations: { media: {} },
            includes: { category: ["id", "media"], media: ["id", "fileName"] },
        }
    );
    return categories
        .map((category) => category.media)
        .filter((media) => BANNER_FILE_NAME.test(media?.fileName ?? ""))
        .flatMap((media) => (media ? [media.id] : []));
}

/**
 * Media IDs of the store's page, banner and theme images. Call it before anything is deleted:
 * the processor cleanup unlinks the banners.
 */
export async function findStoreMediaIds(
    api: StoreMediaApi,
    query: StoreMediaQuery
): Promise<string[]> {
    const found = await Promise.all([
        findMediaIds(api, "fileName", query.fileNames),
        findMediaIds(api, "id", query.mediaIds),
        query.rootCategoryId ? findBannerMediaIds(api, query.rootCategoryId) : [],
    ]);
    return [...new Set(found.flat())];
}

/** The given media without any usage association */
async function findUnlinkedMediaIds(api: StoreMediaApi, mediaIds: string[]): Promise<string[]> {
    const media = await searchAll<{ id: string }>(api, "media", {
        filter: [
            { type: "equalsAny", field: "id", value: mediaIds },
            ...MEDIA_USAGE_ASSOCIATIONS.map((association) => ({
                type: "equals",
                field: `${association}.id`,
                value: null,
            })),
        ],
        includes: { media: ["id"] },
    });
    return media.map((m) => m.id);
}

/** Rows whose JSON field names one of the media, as text to look the IDs up in */
async function searchJsonUsages(
    api: StoreMediaApi,
    { entity, field, translated }: (typeof MEDIA_JSON_FIELDS)[number],
    mediaIds: string[]
): Promise<string> {
    const rows = await searchAll<Record<string, unknown>>(api, entity, {
        filter: [
            {
                type: "multi",
                operator: "or",
                queries: mediaIds.map((id) => ({
                    type: "contains",
                    field: translated ? `translations.${field}` : field,
                    value: id,
                })),
            },
        ],
        ...(translated && { associations: { translations: {} } }),
    });
    return JSON.stringify(
        rows.map((row) => (translated ? row.translations : row[field]))
    ).toLowerCase();
}

async function findUnusedMediaIds(api: StoreMediaApi, mediaIds: string[]): Promise<string[]> {
    const unlinked = await findUnlinkedMediaIds(api, mediaIds);
    if (unlinked.length === 0) return [];
    const usages: string[] = [];
    for (const jsonField of MEDIA_JSON_FIELDS) {
        usages.push(await searchJsonUsages(api, jsonField, unlinked));
    }
    return unlinked.filter((id) => !usages.some((text) => text.includes(id.toLowerCase())));
}

/** Delete the given media, except files that a page, category, theme, product, ... still shows */
export async function deleteUnusedMedia(
    api: StoreMediaApi,
    mediaIds: string[]
): Promise<StoreMediaCleanupResult> {
    let deleted = 0;
    let kept = 0;
    for (const ids of chunkArray(mediaIds, MEDIA_CHUNK_SIZE)) {
        const unused = await findUnusedMediaIds(api, ids);
        await api.deleteEntities("media", unused);
        deleted += unused.length;
        // The processor cleanup already deleted some (theme images): those are gone, not kept
        const rest = ids.filter((id) => !unused.includes(id));
        kept += (await findMediaIds(api, "id", rest)).length;
    }
    logger.info(`Deleted ${deleted}/${mediaIds.length} page, banner and theme images`);
    return { deleted, kept };
}
