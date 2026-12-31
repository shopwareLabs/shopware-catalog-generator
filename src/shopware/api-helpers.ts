/**
 * Shopware API Helpers
 *
 * Provides convenience methods for common operations like searching, syncing,
 * and deleting entities. Uses the AdminApiClient's session for authentication.
 *
 * This class exists alongside the typed invoke() calls in the client hierarchy:
 * - ShopwareClient/Hydrator/Cleanup use typed invoke() for core operations
 * - ShopwareApiHelpers provides a generic entity-based interface for post-processors
 */

import type { ShopwareRequestContext } from "../utils/index.js";
import type { AdminApiClient } from "./admin-client.js";
import type { StandardTax, TaxRow } from "./tax.js";

import {
    apiPost,
    capitalizeString as capitalizeStringUtil,
    chunkArray,
    generateAccessKey as generateAccessKeyUtil,
    logger,
    retryOnConnectionError,
    ShopwareApiError,
} from "../utils/index.js";
import { loadStandardTax, TAX_CONFIG_DOMAIN } from "./tax.js";

/** POST endpoints that are safe to send again after a connection error (reads and sync upserts/deletes) */
const REPEATABLE_POST_PREFIXES = ["search/", "search-ids/", "_action/sync"];

/** Shopware filter structure */
export interface ShopwareFilter {
    type:
        | "equals"
        | "equalsAny"
        | "contains"
        | "multi"
        | "or"
        | "and"
        | "not"
        | "range"
        | "prefix"
        | "suffix";
    field?: string;
    value?: unknown;
    operator?: "or" | "and";
    queries?: ShopwareFilter[];
}

/** Sync operation for batch create/update/delete */
export interface SyncOperation {
    entity: string;
    action: "upsert" | "delete";
    payload: Array<Record<string, unknown>>;
}

/** Search response structure */
interface SearchResponse<T = Record<string, unknown>> {
    total: number;
    data: T[];
}

/**
 * Renew the Admin API token when it expires within this window. Long enough for a request
 * that waits behind busy PHP-FPM workers (load-test runs).
 */
const SESSION_REFRESH_MARGIN_MS = 60_000;

/** Rows per delete sync in deleteEntities (a 500k-row delete failed with a 500) */
const DELETE_CHUNK_SIZE = 1000;

/** Options of one write request (POST) */
export interface WriteOptions {
    /**
     * Send `sw-skip-trigger-flow: 1`: Shopware runs no flow for this request, so it sends no
     * mails either (a plain customer sync sends one sign-up mail per customer).
     */
    skipFlows?: boolean;
}

/** Token getter function type */
export type TokenGetter = () => Promise<string>;

/**
 * Public contract for Shopware API helpers.
 *
 * Typed against by PostProcessorContext so that both ShopwareApiHelpers
 * (production) and MockApiHelpers (tests) satisfy it without casts.
 */
export interface ShopwareApi {
    setTokenGetter(getter: TokenGetter): void;
    /** `indexing-behavior` header for `_action/sync` requests, null sends none */
    setSyncIndexing(behavior: string | null): void;
    capitalizeString(s: string): string;
    searchEntities<T = Record<string, unknown>>(
        entity: string,
        filters?: ShopwareFilter[],
        options?: {
            associations?: Record<string, unknown>;
            limit?: number;
            ids?: string[];
            includes?: Record<string, string[]>;
            sort?: Array<{ field: string; order: "ASC" | "DESC" }>;
        }
    ): Promise<T[]>;
    getEntity<T = Record<string, unknown>>(
        entity: string,
        id: string,
        associations?: Record<string, unknown>
    ): Promise<T | null>;
    findByName(
        entity: string,
        name: string,
        additionalFilters?: ShopwareFilter[]
    ): Promise<string | null>;
    syncEntities(operations: Record<string, SyncOperation>, options?: WriteOptions): Promise<void>;
    upsertEntity(entity: string, payload: Record<string, unknown>): Promise<void>;
    deleteEntity(entity: string, id: string): Promise<boolean>;
    deleteEntities(entity: string, ids: string[]): Promise<void>;
    uploadMedia(mediaId: string, file: Buffer, fileName: string, extension: string): Promise<void>;
    getCurrencyId(isoCode?: string): Promise<string>;
    getDefaultCurrencyId(): Promise<string>;
    getStandardTax(): Promise<StandardTax>;
    getSalesChannelByName(name: string): Promise<{
        id: string;
        navigationCategoryId: string;
        currencyId?: string;
    } | null>;
    getProductMediaFolderId(): Promise<string | null>;
    getCategoryMediaFolderId(): Promise<string | null>;
    findCmsPageByName(name: string): Promise<string | null>;
    findCategoryByName(name: string, parentId: string): Promise<string | null>;
    findLandingPageByName(name: string): Promise<string | null>;
    generateAccessKey(): string;
    post<T = unknown>(endpoint: string, body?: unknown, options?: WriteOptions): Promise<T>;
    postRaw(endpoint: string, body: Buffer, headers: Record<string, string>): Promise<void>;
    get<T = unknown>(endpoint: string): Promise<T>;
    httpDelete(endpoint: string): Promise<void>;
    patch<T = unknown>(endpoint: string, body?: unknown): Promise<T>;
}

/** Content-Type header per upload extension (Shopware detects 3D models by `glb`) */
const MEDIA_CONTENT_TYPES: Record<string, string> = {
    webp: "image/webp",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    glb: "model/gltf-binary",
    mp4: "video/mp4",
    webm: "video/webm",
};

/**
 * Shopware API Helpers class
 *
 * Uses the AdminApiClient's session data for authentication.
 * Falls back to a custom TokenGetter if the client has no session yet.
 */
export class ShopwareApiHelpers implements ShopwareApi {
    private client: AdminApiClient;
    private baseURL: string;
    private customTokenGetter: TokenGetter | undefined;
    /** Token renewal in progress, shared by parallel requests */
    private renewal: Promise<void> | null = null;
    /** `indexing-behavior` header sent with `_action/sync` requests */
    private syncIndexing: string | null = null;

    constructor(client: AdminApiClient, baseURL: string, getAccessToken?: TokenGetter) {
        this.client = client;
        this.baseURL = baseURL.replace(/\/$/, "");
        this.customTokenGetter = getAccessToken;
    }

    /**
     * Set the token getter function
     */
    setTokenGetter(getter: TokenGetter): void {
        this.customTokenGetter = getter;
    }

    setSyncIndexing(behavior: string | null): void {
        this.syncIndexing = behavior;
    }

    /**
     * Capitalize first letter of string
     */
    capitalizeString(s: string): string {
        return capitalizeStringUtil(s);
    }

    /**
     * Search for entities with filters and associations
     */
    async searchEntities<T = Record<string, unknown>>(
        entity: string,
        filters: ShopwareFilter[] = [],
        options: {
            associations?: Record<string, unknown>;
            limit?: number;
            ids?: string[];
            includes?: Record<string, string[]>;
            sort?: Array<{ field: string; order: "ASC" | "DESC" }>;
        } = {}
    ): Promise<T[]> {
        const body: Record<string, unknown> = {
            filter: filters,
            limit: options.limit ?? 500,
        };

        if (options.associations) {
            body.associations = options.associations;
        }
        if (options.ids) {
            body.ids = options.ids;
        }
        if (options.includes) {
            body.includes = options.includes;
        }
        if (options.sort) {
            body.sort = options.sort;
        }

        const response = await this.post<SearchResponse<T>>(`search/${entity}`, body);
        return response.data ?? [];
    }

    /**
     * Find a single entity by ID
     */
    async getEntity<T = Record<string, unknown>>(
        entity: string,
        id: string,
        associations?: Record<string, unknown>
    ): Promise<T | null> {
        const results = await this.searchEntities<T>(entity, [], {
            ids: [id],
            associations,
            limit: 1,
        });
        return results[0] ?? null;
    }

    /**
     * Find entity by name
     */
    async findByName(
        entity: string,
        name: string,
        additionalFilters: ShopwareFilter[] = []
    ): Promise<string | null> {
        const filters: ShopwareFilter[] = [
            { type: "equals", field: "name", value: name },
            ...additionalFilters,
        ];

        const results = await this.searchEntities<{ id: string }>(entity, filters, {
            limit: 1,
        });
        return results[0]?.id ?? null;
    }

    /**
     * Batch sync entities (create/update/delete)
     */
    async syncEntities(
        operations: Record<string, SyncOperation>,
        options: WriteOptions = {}
    ): Promise<void> {
        await this.post("_action/sync", operations, options);
    }

    /**
     * Create or update a single entity
     */
    async upsertEntity(entity: string, payload: Record<string, unknown>): Promise<void> {
        await this.syncEntities({
            [`upsert-${entity}`]: {
                entity: entity.replace(/-/g, "_"),
                action: "upsert",
                payload: [payload],
            },
        });
    }

    /**
     * Delete a single entity by ID
     */
    async deleteEntity(entity: string, id: string): Promise<boolean> {
        try {
            await this.httpDelete(`${entity}/${id}`);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Batch delete entities by IDs
     */
    async deleteEntities(entity: string, ids: string[]): Promise<void> {
        // One sync per chunk: a single delete of 500k product_media rows failed with a 500
        for (let start = 0; start < ids.length; start += DELETE_CHUNK_SIZE) {
            const payload = ids.slice(start, start + DELETE_CHUNK_SIZE).map((id) => ({ id }));
            await this.syncEntities({
                [`delete-${entity}`]: { entity, action: "delete", payload },
            });
        }
    }

    /**
     * Upload media file
     */
    async uploadMedia(
        mediaId: string,
        file: Buffer,
        fileName: string,
        extension: string
    ): Promise<void> {
        const endpoint = `_action/media/${mediaId}/upload?extension=${extension}&fileName=${encodeURIComponent(fileName)}`;

        const contentType = MEDIA_CONTENT_TYPES[extension] ?? "application/octet-stream";

        await this.postRaw(endpoint, file, { "Content-Type": contentType });
    }

    /**
     * Get currency ID by ISO code
     */
    async getCurrencyId(isoCode = "EUR"): Promise<string> {
        const results = await this.searchEntities<{ id: string }>(
            "currency",
            [{ type: "equals", field: "isoCode", value: isoCode }],
            { limit: 1 }
        );

        if (!results[0]) {
            throw new Error(`Currency "${isoCode}" not found`);
        }
        return results[0].id;
    }

    /**
     * Get the system default currency ID (factor = 1), falling back to EUR.
     */
    async getDefaultCurrencyId(): Promise<string> {
        try {
            const results = await this.searchEntities<{ id: string }>(
                "currency",
                [{ type: "equals", field: "factor", value: 1 }],
                { limit: 1 }
            );
            if (results[0]) {
                return results[0].id;
            }
        } catch {
            // factor filter failed — fall through to EUR lookup
        }

        logger.warn("Base currency (factor=1) not found — falling back to EUR", { cli: true });
        return this.getCurrencyId("EUR");
    }

    /** Default tax of the shop, see `loadStandardTax` */
    async getStandardTax(): Promise<StandardTax> {
        return loadStandardTax({
            searchTaxes: () => this.searchEntities<TaxRow>("tax"),
            readConfig: () => this.get(`_action/system-config?domain=${TAX_CONFIG_DOMAIN}`),
        });
    }

    /**
     * Get sales channel by name
     */
    async getSalesChannelByName(name: string): Promise<{
        id: string;
        navigationCategoryId: string;
        currencyId?: string;
    } | null> {
        const results = await this.searchEntities<{
            id: string;
            navigationCategoryId: string;
            currencyId?: string;
        }>(
            "sales-channel",
            [{ type: "equals", field: "name", value: this.capitalizeString(name) }],
            { limit: 1 }
        );

        return results[0] ?? null;
    }

    /**
     * Get Product Media folder ID
     */
    async getProductMediaFolderId(): Promise<string | null> {
        const defaultFolders = await this.searchEntities<{
            folder?: { id: string };
        }>("media-default-folder", [{ type: "equals", field: "entity", value: "product" }], {
            associations: { folder: {} },
            limit: 1,
        });

        if (defaultFolders[0]?.folder?.id) {
            return defaultFolders[0].folder.id;
        }

        const folders = await this.searchEntities<{ id: string }>(
            "media-folder",
            [{ type: "equals", field: "name", value: "Product Media" }],
            { limit: 1 }
        );

        return folders[0]?.id ?? null;
    }

    /**
     * Get Category Media folder ID
     */
    async getCategoryMediaFolderId(): Promise<string | null> {
        const defaultFolders = await this.searchEntities<{
            folder?: { id: string };
        }>("media-default-folder", [{ type: "equals", field: "entity", value: "category" }], {
            associations: { folder: {} },
            limit: 1,
        });

        if (defaultFolders[0]?.folder?.id) {
            return defaultFolders[0].folder.id;
        }

        const folders = await this.searchEntities<{ id: string }>(
            "media-folder",
            [{ type: "equals", field: "name", value: "Category Media" }],
            { limit: 1 }
        );

        return folders[0]?.id ?? null;
    }

    /**
     * Find CMS page by name
     */
    async findCmsPageByName(name: string): Promise<string | null> {
        return this.findByName("cms-page", name);
    }

    /**
     * Find category by name under a parent
     */
    async findCategoryByName(name: string, parentId: string): Promise<string | null> {
        return this.findByName("category", name, [
            { type: "equals", field: "parentId", value: parentId },
        ]);
    }

    /**
     * Find landing page by name
     */
    async findLandingPageByName(name: string): Promise<string | null> {
        return this.findByName("landing-page", name);
    }

    /**
     * Generate a random access key for a SalesChannel
     */
    generateAccessKey(): string {
        return generateAccessKeyUtil();
    }

    // =========================================================================
    // Low-level HTTP methods
    // =========================================================================

    /**
     * Make a POST request to the API
     */
    async post<T = unknown>(
        endpoint: string,
        body?: unknown,
        options: WriteOptions = {}
    ): Promise<T> {
        const response = await this.send(
            "POST",
            endpoint,
            this.postHeaders(endpoint, options),
            body ? JSON.stringify(body) : undefined,
            REPEATABLE_POST_PREFIXES.some((prefix) => endpoint.startsWith(prefix))
        );

        if (!response.ok) {
            const text = await response.text();
            throw new ShopwareApiError(
                `API POST ${endpoint} failed: ${response.status} - ${text}`,
                response.status
            );
        }

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
            return (await response.json()) as T;
        }
        return (await response.text()) as T;
    }

    private postHeaders(endpoint: string, options: WriteOptions): Record<string, string> {
        const headers = {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(options.skipFlows && { "sw-skip-trigger-flow": "1" }),
        };
        if (!this.syncIndexing || !endpoint.startsWith("_action/sync")) return headers;
        return { ...headers, "indexing-behavior": this.syncIndexing };
    }

    /**
     * Make a POST request with raw body (for file uploads)
     */
    async postRaw(endpoint: string, body: Buffer, headers: Record<string, string>): Promise<void> {
        const response = await this.send("POST", endpoint, headers, body, false);

        if (!response.ok) {
            const text = await response.text();
            throw new ShopwareApiError(
                `API POST ${endpoint} failed: ${response.status} - ${text}`,
                response.status
            );
        }
    }

    /**
     * Make a GET request to the API
     */
    async get<T = unknown>(endpoint: string): Promise<T> {
        const response = await this.send("GET", endpoint, { Accept: "application/json" });

        if (!response.ok) {
            const text = await response.text();
            throw new ShopwareApiError(
                `API GET ${endpoint} failed: ${response.status} - ${text}`,
                response.status
            );
        }

        return (await response.json()) as T;
    }

    /**
     * Make a DELETE request to the API
     */
    async httpDelete(endpoint: string): Promise<void> {
        const response = await this.send("DELETE", endpoint, {});

        if (!response.ok && response.status !== 204) {
            const text = await response.text();
            throw new ShopwareApiError(
                `API DELETE ${endpoint} failed: ${response.status} - ${text}`,
                response.status
            );
        }
    }

    /**
     * Make a PATCH request to the API
     */
    async patch<T = unknown>(endpoint: string, body?: unknown): Promise<T> {
        const response = await this.send(
            "PATCH",
            endpoint,
            { "Content-Type": "application/json", Accept: "application/json" },
            body ? JSON.stringify(body) : undefined
        );

        if (!response.ok) {
            const text = await response.text();
            throw new ShopwareApiError(
                `API PATCH ${endpoint} failed: ${response.status} - ${text}`,
                response.status
            );
        }

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
            return (await response.json()) as T;
        }
        return (await response.text()) as T;
    }

    /**
     * Send a request with the session token. Repeatable requests are sent again when
     * the connection is reset or refused before a response arrives (e.g. a keep-alive
     * socket the server already closed). Each attempt reads the token again.
     */
    private async send(
        method: "GET" | "POST" | "PATCH" | "DELETE",
        endpoint: string,
        headers: Record<string, string>,
        body?: string | Buffer,
        repeatable = true
    ): Promise<Response> {
        let sentToken: string | undefined;
        const attempt = async (): Promise<Response> => {
            const auth = await this.getAuthHeadersAsync();
            sentToken = auth.Authorization;
            return fetch(`${this.baseURL}/api/${endpoint}`, {
                method,
                headers: { ...headers, ...auth },
                body,
            });
        };
        const sendOnce = (): Promise<Response> =>
            repeatable ? retryOnConnectionError(attempt, `${method} ${endpoint}`) : attempt();

        const response = await sendOnce();
        if (response.status !== 401) return response;

        // Shopware rejects an expired token before it runs the request, so one retry with a
        // new token is safe for every request. Another request may have renewed it already.
        logger.warn(`${method} ${endpoint}: token rejected (401), retrying with a new token`);
        if (sentToken === `Bearer ${this.client.getSessionData().accessToken}`) {
            this.expireSession();
        }
        return sendOnce();
    }

    /**
     * Get authorization headers.
     * Reads from the AdminApiClient session, falls back to custom token getter.
     */
    /**
     * The official client only logs in (or refreshes) inside its own invoke().
     * Raw fetch calls read the session token directly, so make sure there is a
     * valid one first, e.g. when a raw GET is the very first request of a run.
     */
    private async ensureSession(): Promise<void> {
        const { accessToken, expirationTime } = this.client.getSessionData();
        const expiresSoon = expirationTime <= Date.now() + SESSION_REFRESH_MARGIN_MS;
        if (accessToken && !expiresSoon) return;

        // Parallel requests share one renewal instead of each fetching a token
        this.renewal ??= this.renewSession().finally(() => {
            this.renewal = null;
        });
        await this.renewal;
    }

    /**
     * The official client only renews a token that is already expired, with no margin. A
     * token that expires in a few seconds was sent as is, and requests that waited in a busy
     * PHP-FPM queue reached Shopware after it expired (401 in long load-test runs). Marking
     * the session expired makes the client fetch a new token now.
     */
    private async renewSession(): Promise<void> {
        this.expireSession();
        try {
            await this.client.invoke("infoShopwareVersion get /_info/version", {});
        } catch (error) {
            logger.warn("Could not establish an Admin API session", { data: error });
        }
    }

    private expireSession(): void {
        this.client.setSessionData({ ...this.client.getSessionData(), expirationTime: 0 });
    }

    private async getAuthHeadersAsync(): Promise<Record<string, string>> {
        await this.ensureSession();

        // Try client session first
        const sessionToken = this.client.getSessionData().accessToken;
        if (sessionToken) {
            return { Authorization: `Bearer ${sessionToken}` };
        }

        // Fall back to custom token getter (e.g., from DataHydrator)
        if (this.customTokenGetter) {
            const token = await this.customTokenGetter();
            if (token) {
                return { Authorization: `Bearer ${token}` };
            }
        }

        return {};
    }
}

interface SearchAllOptions {
    includes?: Record<string, string[]>;
    associations?: Record<string, unknown>;
    /** Needed for stable pages when the result has more than one page */
    sort?: Array<{ field: string; order: "ASC" | "DESC" }>;
    pageSize?: number;
}

interface PagedSearchResponse<T> {
    data?: T[];
    total?: number;
}

type SalesChannelSearchContext = ShopwareRequestContext & { salesChannelId: string };

export async function getSalesChannelNavigationCategoryId(
    context: SalesChannelSearchContext
): Promise<string | null> {
    interface SalesChannelResponse {
        data?: Array<{
            attributes?: { navigationCategoryId?: string };
            navigationCategoryId?: string;
        }>;
    }

    try {
        const response = await apiPost(context, "search/sales-channel", {
            ids: [context.salesChannelId],
        });
        if (!response.ok) return null;

        const data = (await response.json()) as SalesChannelResponse;
        const salesChannel = data.data?.[0];
        return (
            salesChannel?.attributes?.navigationCategoryId ??
            salesChannel?.navigationCategoryId ??
            null
        );
    } catch (error) {
        logger.warn("Failed to resolve sales channel navigation category", { data: error });
        return null;
    }
}

export async function findCategoryIdByName(
    context: ShopwareRequestContext,
    name: string,
    parentId: string
): Promise<string | null> {
    interface CategoryResponse {
        data?: Array<{ id: string }>;
    }

    try {
        const response = await apiPost(context, "search/category", {
            filter: [
                { type: "equals", field: "name", value: name },
                { type: "equals", field: "parentId", value: parentId },
            ],
            limit: 1,
        });
        if (!response.ok) return null;

        const data = (await response.json()) as CategoryResponse;
        return data.data?.[0]?.id ?? null;
    } catch (error) {
        logger.warn(`Failed to find category "${name}"`, { data: error });
        return null;
    }
}

export async function searchAllByFilter<T extends object>(
    context: ShopwareRequestContext,
    entity: string,
    filter: ShopwareFilter[],
    options: SearchAllOptions = {}
): Promise<T[]> {
    const { includes, associations, sort, pageSize = 250 } = options;

    if (context.api) {
        const firstPage = await context.api.searchEntities<T>(entity, filter, {
            limit: 500,
            includes,
            associations,
            sort,
        });
        if (firstPage.length < 500) {
            return firstPage;
        }
    }

    // No total count: an exact count re-runs the whole filtered query on every page
    // (4-10 s per page at 100k products on 6.6). A short page marks the end.
    const results: T[] = [];
    for (let page = 1; ; page++) {
        const response = await apiPost(context, `search/${entity}`, {
            filter,
            includes,
            associations,
            sort,
            limit: pageSize,
            page,
        });
        if (!response.ok) break;

        const data = (await response.json()) as PagedSearchResponse<T>;
        const pageItems = data.data ?? [];
        results.push(...pageItems);
        if (pageItems.length < pageSize) break;
    }

    return results;
}

export async function searchAllByEqualsAny<T extends object>(
    context: ShopwareRequestContext,
    entity: string,
    field: string,
    values: string[],
    options: SearchAllOptions = {}
): Promise<T[]> {
    const results: T[] = [];

    for (const ids of chunkArray(values, 100)) {
        const pageItems = await searchAllByFilter<T>(
            context,
            entity,
            [{ type: "equalsAny", field, value: ids }],
            options
        );
        results.push(...pageItems);
    }

    return results;
}

/**
 * The given media that no product links. Shopware does not refuse to delete a file that is in
 * use: it deletes every `product_media` row of the file with it, also those of other
 * SalesChannels. So remove the own links first, then delete only what this returns.
 */
export async function findMediaWithoutProducts(
    context: ShopwareRequestContext,
    mediaIds: string[]
): Promise<string[]> {
    const unused: string[] = [];
    for (const ids of chunkArray(mediaIds, 100)) {
        const media = await searchAllByFilter<{ id: string }>(
            context,
            "media",
            [
                { type: "equalsAny", field: "id", value: ids },
                { type: "equals", field: "productMedia.id", value: null },
            ],
            { includes: { media: ["id"] } }
        );
        unused.push(...media.map((m) => m.id));
    }
    return unused;
}

/**
 * Products only this SalesChannel shows. Products it shares with others (gift card, media
 * showcase) are left out, so a cleanup does not remove their images or reviews everywhere.
 */
export async function getOwnSalesChannelProductIds(
    context: SalesChannelSearchContext
): Promise<string[]> {
    const products = await searchAllByFilter<{
        id: string;
        visibilities?: Array<{ salesChannelId: string }>;
    }>(
        context,
        "product",
        [
            {
                type: "equals",
                field: "visibilities.salesChannelId",
                value: context.salesChannelId,
            },
        ],
        {
            associations: { visibilities: {} },
            includes: {
                product: ["id", "visibilities"],
                product_visibility: ["salesChannelId"],
            },
        }
    );
    return products
        .filter((product) =>
            (product.visibilities ?? []).every((v) => v.salesChannelId === context.salesChannelId)
        )
        .map((product) => product.id);
}

/**
 * Create API helpers instance
 */
export function createApiHelpers(
    client: AdminApiClient,
    baseURL: string,
    getAccessToken?: TokenGetter
): ShopwareApiHelpers {
    return new ShopwareApiHelpers(client, baseURL, getAccessToken);
}
