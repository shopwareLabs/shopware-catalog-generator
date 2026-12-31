/**
 * Split orders into batches so that Shopware resets the totals of their customers.
 *
 * Shopware recalculates order count and turnover of the customers of each delete request. 6.6 and
 * 6.8 set customers without a completed order back to 0 only when no customer of the request has
 * one left. Totals are write protected, so a wrong value cannot be corrected over the API. So all
 * orders of a customer go into one batch, apart from the customers who keep completed orders.
 */

import type { OrderDeletionApi } from "./order-deletion.js";

import { chunkArray } from "../utils/index.js";
import { searchAll } from "./store-media.js";

interface OrderCustomerRow {
    id: string;
    orderCustomer?: { customerId?: string | null } | null;
}

const LOOKUP_CHUNK_SIZE = 250;
const INCLUDES = { order: ["id", "orderCustomer"], order_customer: ["customerId"] };

/** Existing orders of `orderIds` in batches of at most `size` */
export async function planOrderBatches(
    api: OrderDeletionApi,
    orderIds: string[],
    size: number
): Promise<string[][]> {
    const orders = await searchOrders(api, "id", orderIds);
    const customerIds = [...new Set(orders.map(customerIdOf).filter((id) => id !== null))];
    const keeping = await findCustomersKeepingOrders(api, customerIds, new Set(orderIds));

    const independent: string[] = [];
    const idsByCustomer = new Map<string, string[]>();
    for (const order of orders) {
        const customerId = customerIdOf(order);
        if (customerId === null || keeping.has(customerId)) {
            independent.push(order.id);
            continue;
        }
        idsByCustomer.set(customerId, [...(idsByCustomer.get(customerId) ?? []), order.id]);
    }
    return [...packWhole([...idsByCustomer.values()], size), ...chunkArray(independent, size)];
}

const customerIdOf = (order: OrderCustomerRow): string | null =>
    order.orderCustomer?.customerId ?? null;

async function findCustomersKeepingOrders(
    api: OrderDeletionApi,
    customerIds: string[],
    deletedIds: Set<string>
): Promise<Set<string | null>> {
    const completed = await searchOrders(api, "orderCustomer.customerId", customerIds, [
        { type: "equals", field: "stateMachineState.technicalName", value: "completed" },
    ]);
    return new Set(completed.filter((order) => !deletedIds.has(order.id)).map(customerIdOf));
}

async function searchOrders(
    api: OrderDeletionApi,
    field: string,
    values: string[],
    filter: object[] = []
): Promise<OrderCustomerRow[]> {
    const rows: OrderCustomerRow[] = [];
    for (const value of chunkArray(values, LOOKUP_CHUNK_SIZE)) {
        const found = await searchAll<OrderCustomerRow>(api, "order", {
            filter: [{ type: "equalsAny", field, value }, ...filter],
            associations: { orderCustomer: {} },
            includes: INCLUDES,
            sort: [{ field: "id" }],
        });
        rows.push(...found);
    }
    return rows;
}

/** Fill batches with whole groups. A group larger than a batch gets batches of its own. */
function packWhole(groups: string[][], size: number): string[][] {
    const batches: string[][] = [];
    let current: string[] = [];
    for (const group of groups) {
        if (group.length > size) {
            batches.push(...chunkArray(group, size));
            continue;
        }
        if (current.length + group.length > size) {
            batches.push(current);
            current = [];
        }
        current.push(...group);
    }
    return current.length > 0 ? [...batches, current] : batches;
}
