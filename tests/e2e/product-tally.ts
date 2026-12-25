/**
 * One pass over the products of a SalesChannel for every per-product check in verify.ts.
 * A pass costs ~3,000 page loads at 1.49M products, so the checks share it.
 */

import type { AdminApiClient } from "../../src/shopware/admin-client.js";

import { isPlaceholder } from "../../src/utils/index.js";
import { forEachVisibleProductPage } from "./paging.js";

export interface ProductFieldCounts {
    withListPrice: number;
    withTopseller: number;
    withShippingFree: number;
    withDeliveryTime: number;
    withWeight: number;
    withEan: number;
    withMetaTitle: number;
    withTieredPricing: number;
}

export interface ProductTally {
    total: number;
    placeholders: string[];
    fields: ProductFieldCounts;
    withProperties: number;
    withImages: number;
}

/** The product fields the checks read (API responses may leave out or null each of them) */
export interface TallyRow {
    name?: string | null;
    price?: Array<{ listPrice?: unknown }> | null;
    prices?: unknown[] | null;
    markAsTopseller?: boolean | null;
    shippingFree?: boolean | null;
    deliveryTimeId?: string | null;
    weight?: number | null;
    ean?: string | null;
    metaTitle?: string | null;
    properties?: unknown[] | null;
    media?: unknown[] | null;
    coverId?: string | null;
}

/** No `includes`: filtering the rows made each page slower (~310 instead of ~267 ms on 6.6) */
const TALLY_BODY = { associations: { prices: {}, properties: {}, media: {} } };

export function emptyFieldCounts(): ProductFieldCounts {
    return {
        withListPrice: 0,
        withTopseller: 0,
        withShippingFree: 0,
        withDeliveryTime: 0,
        withWeight: 0,
        withEan: 0,
        withMetaTitle: 0,
        withTieredPricing: 0,
    };
}

const FIELD_CHECKS: Record<keyof ProductFieldCounts, (row: TallyRow) => boolean> = {
    withListPrice: (row) => Boolean(row.price?.[0]?.listPrice),
    withTopseller: (row) => Boolean(row.markAsTopseller),
    withShippingFree: (row) => Boolean(row.shippingFree),
    withDeliveryTime: (row) => Boolean(row.deliveryTimeId),
    withWeight: (row) => (row.weight ?? 0) > 0,
    withEan: (row) => Boolean(row.ean),
    withMetaTitle: (row) => Boolean(row.metaTitle),
    withTieredPricing: (row) => (row.prices?.length ?? 0) > 1,
};

function count(rows: TallyRow[], matches: (row: TallyRow) => boolean): number {
    return rows.filter(matches).length;
}

function addFieldCounts(counts: ProductFieldCounts, rows: TallyRow[]): ProductFieldCounts {
    return {
        withListPrice: counts.withListPrice + count(rows, FIELD_CHECKS.withListPrice),
        withTopseller: counts.withTopseller + count(rows, FIELD_CHECKS.withTopseller),
        withShippingFree: counts.withShippingFree + count(rows, FIELD_CHECKS.withShippingFree),
        withDeliveryTime: counts.withDeliveryTime + count(rows, FIELD_CHECKS.withDeliveryTime),
        withWeight: counts.withWeight + count(rows, FIELD_CHECKS.withWeight),
        withEan: counts.withEan + count(rows, FIELD_CHECKS.withEan),
        withMetaTitle: counts.withMetaTitle + count(rows, FIELD_CHECKS.withMetaTitle),
        withTieredPricing: counts.withTieredPricing + count(rows, FIELD_CHECKS.withTieredPricing),
    };
}

/** Reads every product visible in the SalesChannel once and counts what the checks need */
export async function tallyProducts(
    client: AdminApiClient,
    salesChannelId: string
): Promise<ProductTally> {
    const tally: ProductTally = {
        total: 0,
        placeholders: [],
        fields: emptyFieldCounts(),
        withProperties: 0,
        withImages: 0,
    };
    tally.total = await forEachVisibleProductPage<TallyRow>(
        client,
        salesChannelId,
        TALLY_BODY,
        (rows) => {
            tally.placeholders.push(...rows.map((row) => row.name ?? "").filter(isPlaceholder));
            tally.fields = addFieldCounts(tally.fields, rows);
            tally.withProperties += count(rows, (row) => (row.properties?.length ?? 0) > 0);
            tally.withImages += count(
                rows,
                (row) => (row.media?.length ?? 0) > 0 || Boolean(row.coverId)
            );
        }
    );
    return tally;
}
