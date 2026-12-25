/**
 * Paged Admin API searches for verify.ts. Load-test catalogs have 250k+ products, so every
 * search is paged and rows are not kept.
 */

import type { AdminApiClient } from "../../src/shopware/admin-client.js";
import type { SearchResult } from "../../src/shopware/api-types.js";

export const PAGE_SIZE = 500;

/** Renew the Admin API token when it expires within this window (as in api-helpers.ts) */
const SESSION_REFRESH_MARGIN_MS = 60_000;

const SEARCH_PRODUCT = "searchProduct post /search/product";
const SEARCH_PRODUCT_VISIBILITY = "searchProductVisibility post /search/product-visibility";

/**
 * Typed search helper for E2E tests.
 * Uses the frontends pattern: destructure { data } from invoke(), then narrow with SearchResult.
 */
export async function search<T>(
    client: AdminApiClient,
    operation: string,
    body: Record<string, unknown>
): Promise<{ data: T[]; total: number }> {
    renewExpiringSession(client);
    const { data } = await client.invoke(operation as never, { body } as never);
    const response = data as SearchResult<T>;
    return {
        data: response.data ?? [],
        total: response.total ?? 0,
    };
}

/**
 * The official client only renews a token that has already expired. A token that expires
 * while a slow request waits in PHP-FPM is rejected ("Access token could not be verified",
 * seen in a 27-minute verify of a 250k catalog). Expiring it early makes invoke() renew it.
 */
function renewExpiringSession(client: AdminApiClient): void {
    const session = client.getSessionData();
    if (!session.accessToken) return;
    if (session.expirationTime > Date.now() + SESSION_REFRESH_MARGIN_MS) return;
    client.setSessionData({ ...session, expirationTime: 0 });
}

/**
 * Runs `onPage` for every page of a search and returns the number of rows.
 * Sorted by ID, so pages do not overlap. Stops on a short page (no total count).
 */
export async function forEachPage<T>(
    client: AdminApiClient,
    operation: string,
    body: Record<string, unknown>,
    onPage: (rows: T[]) => void | Promise<void>
): Promise<number> {
    let page = 0;
    let count = 0;
    let rows: T[];
    do {
        page++;
        ({ data: rows } = await search<T>(client, operation, {
            sort: [{ field: "id", order: "ASC" }],
            "total-count-mode": 0,
            ...body,
            limit: PAGE_SIZE,
            page,
        }));
        await onPage(rows);
        count += rows.length;
    } while (rows.length === PAGE_SIZE);
    return count;
}

/**
 * Runs `onPage` for every page of products visible in a SalesChannel and returns the number
 * of products.
 *
 * Paging `product` with a `visibilities.salesChannelId` filter and a `sort: id` takes 20-30 s
 * per page at 250k products (MySQL sorts the joined rows). Paging `product_visibility` by its
 * own ID takes 0.1 s, and loading the 500 products of a page by `ids` takes 0.2 s. A product has
 * one visibility per SalesChannel, so the pages do not overlap.
 */
export async function forEachVisibleProductPage<T>(
    client: AdminApiClient,
    salesChannelId: string,
    body: Record<string, unknown>,
    onPage: (rows: T[]) => void
): Promise<number> {
    let count = 0;
    await forEachPage<{ productId: string }>(
        client,
        SEARCH_PRODUCT_VISIBILITY,
        {
            filter: [{ type: "equals", field: "salesChannelId", value: salesChannelId }],
            includes: { product_visibility: ["productId"] },
        },
        async (visibilities) => {
            if (visibilities.length === 0) return;
            const ids = visibilities.map((v) => v.productId);
            const { data: products } = await search<T>(client, SEARCH_PRODUCT, {
                ...body,
                ids,
                limit: ids.length,
                "total-count-mode": 0,
            });
            onPage(products);
            count += products.length;
        }
    );
    return count;
}
