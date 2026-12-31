/**
 * Orders, customers, newsletter recipients and reviews of one SalesChannel. Shopware refuses to
 * delete a SalesChannel that still has any of them (foreign keys without a cascade).
 *
 * Everything is found by `salesChannelId` only, so other SalesChannels are never touched.
 */

import { logger } from "../utils/index.js";
import { deleteOrders, deleteRows, type OrderDeletionApi } from "./order-deletion.js";
import { searchAll } from "./store-media.js";

export interface StoreOrder {
    id: string;
    orderNumber?: string | null;
}

export interface StoreCustomer {
    id: string;
    customerNumber?: string | null;
    email?: string | null;
}

export interface StoreDependents {
    orders: StoreOrder[];
    customers: StoreCustomer[];
    newsletterRecipientIds: string[];
    reviewIds: string[];
}

export interface StoreDependentsResult {
    orders: number;
    customers: number;
    newsletterRecipients: number;
    reviews: number;
    errors: string[];
}

async function findRows<T>(
    api: OrderDeletionApi,
    entity: string,
    salesChannelId: string,
    fields: string[]
): Promise<T[]> {
    return searchAll<T>(api, entity, {
        filter: [{ type: "equals", field: "salesChannelId", value: salesChannelId }],
        includes: { [entity.replace(/-/g, "_")]: fields },
        sort: [{ field: "id" }],
    });
}

/** What blocks deleting the SalesChannel. Throws when a search has no answer. */
export async function findStoreDependents(
    api: OrderDeletionApi,
    salesChannelId: string
): Promise<StoreDependents> {
    const idsOf = async (entity: string): Promise<string[]> =>
        (await findRows<{ id: string }>(api, entity, salesChannelId, ["id"])).map((row) => row.id);

    const [orders, customers, newsletterRecipientIds, reviewIds] = await Promise.all([
        findRows<StoreOrder>(api, "order", salesChannelId, ["id", "orderNumber"]),
        findRows<StoreCustomer>(api, "customer", salesChannelId, ["id", "customerNumber", "email"]),
        idsOf("newsletter-recipient"),
        idsOf("product-review"),
    ]);
    return { orders, customers, newsletterRecipientIds, reviewIds };
}

/**
 * Delete everything that blocks deleting the SalesChannel: orders first, then customers. When
 * orders stay, the rest stays too, so no order is left without its customer.
 */
export async function deleteStoreDependents(
    api: OrderDeletionApi,
    salesChannelId: string
): Promise<StoreDependentsResult> {
    const result: StoreDependentsResult = {
        orders: 0,
        customers: 0,
        newsletterRecipients: 0,
        reviews: 0,
        errors: [],
    };
    const found = await findStoreDependents(api, salesChannelId);

    logger.info(`Deleting ${found.orders.length} orders of the SalesChannel`);
    const orderIds = found.orders.map((order) => order.id);
    const orders = await deleteOrders(api, orderIds, { dryRun: false });
    result.orders = orders.deleted;
    result.errors.push(...orders.errors);
    if (orders.errors.length > 0) return result;

    const deleteAll = async (label: string, entity: string, ids: string[]): Promise<number> => {
        try {
            await deleteRows(api, entity, ids);
            return ids.length;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result.errors.push(`${label} not deleted: ${message}`);
            return 0;
        }
    };
    const customerIds = found.customers.map((customer) => customer.id);
    result.customers = await deleteAll("Customers", "customer", customerIds);
    result.newsletterRecipients = await deleteAll(
        "Newsletter recipients",
        "newsletter_recipient",
        found.newsletterRecipientIds
    );
    result.reviews = await deleteAll("Reviews", "product_review", found.reviewIds);
    return result;
}
