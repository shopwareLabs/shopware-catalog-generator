/**
 * Checks for the administration demo data planned in the blueprint: customers, orders and the
 * order totals Shopware keeps per customer.
 */

import type { BlueprintOrder } from "../../../src/types/index.js";
import type { FeatureCheck, FeatureCheckContext, FeatureCheckOutcome } from "./types.js";

import { roundMoney } from "../../../src/post-processors/order-prices.js";
import { chunkArray } from "../../../src/utils/index.js";
import { fail, pass, skip } from "./types.js";

/** Below the 500 rows searchEntities returns at most */
const LOOKUP_CHUNK_SIZE = 250;
const MAX_LISTED = 3;

export interface OrderRow {
    id: string;
    orderNumber?: string | null;
    amountTotal: number;
    currencyFactor: number;
    amountNet: number;
    positionPrice: number;
    shippingTotal: number;
    taxStatus?: string | null;
    stateMachineState?: { technicalName?: string | null } | null;
    lineItems?: Array<{ totalPrice: number }> | null;
}

interface CustomerRow {
    id: string;
    orderCount?: number | null;
    orderTotalAmount?: number | null;
}

async function findByIds<T>(
    { api, salesChannelId }: FeatureCheckContext,
    entity: string,
    ids: string[],
    associations: Record<string, unknown> = {}
): Promise<T[]> {
    const rows: T[] = [];
    for (const chunk of chunkArray(ids, LOOKUP_CHUNK_SIZE)) {
        const found = await api.searchEntities<T>(
            entity,
            [
                { type: "equalsAny", field: "id", value: chunk },
                { type: "equals", field: "salesChannelId", value: salesChannelId },
            ],
            { associations }
        );
        rows.push(...found);
    }
    return rows;
}

const findOrders = (context: FeatureCheckContext): Promise<OrderRow[]> =>
    findByIds<OrderRow>(
        context,
        "order",
        (context.blueprint.orders ?? []).map((order) => order.id),
        { lineItems: {}, stateMachineState: {} }
    );

const sameMoney = (a: number, b: number): boolean => roundMoney(Math.abs(a - b)) === 0;

/** What is wrong with an uploaded order, or null. Tax comes on top of net positions. */
export function orderProblem(row: OrderRow, planned: BlueprintOrder): string | null {
    const name = row.orderNumber ?? row.id;
    const state = row.stateMachineState?.technicalName;
    if (state !== planned.state) return `${name} is ${state}, planned ${planned.state}`;

    const items = (row.lineItems ?? []).reduce((sum, item) => sum + item.totalPrice, 0);
    if (!sameMoney(items, row.positionPrice)) {
        return `${name}: items add up to ${roundMoney(items)}, not ${row.positionPrice}`;
    }
    const expected = row.positionPrice + row.shippingTotal;
    const total = row.taxStatus === "net" ? row.amountNet : row.amountTotal;
    if (!sameMoney(expected, total)) {
        return `${name}: items and shipping are ${roundMoney(expected)}, not ${total}`;
    }
    return null;
}

function failWith(problems: string[]): FeatureCheckOutcome {
    const more = problems.length - MAX_LISTED;
    const suffix = more > 0 ? ` (and ${more} more)` : "";
    return fail(`${problems.slice(0, MAX_LISTED).join("; ")}${suffix}`);
}

const plannedCustomers: FeatureCheck = {
    name: "planned-customers",
    async run(context): Promise<FeatureCheckOutcome> {
        const ids = (context.blueprint.customers ?? []).map((customer) => customer.id);
        if (ids.length === 0) return skip("no customers planned");

        const rows = await findByIds<CustomerRow>(context, "customer", ids);
        if (rows.length < ids.length) return fail(`${rows.length} of ${ids.length} customers`);
        return pass(`${ids.length} customers`);
    },
};

const orders: FeatureCheck = {
    name: "orders",
    async run(context): Promise<FeatureCheckOutcome> {
        const planned = context.blueprint.orders ?? [];
        if (planned.length === 0) return skip("no orders planned");

        const rows = new Map((await findOrders(context)).map((row) => [row.id, row]));
        const missing = planned.filter((order) => !rows.has(order.id));
        // The demo logins exist once per shop, so their orders can only be in one store
        const lost = missing.filter((order) => order.customer.type === "customer");
        if (lost.length > 0) return fail(`${lost.length} of ${planned.length} orders missing`);

        const problems = planned.flatMap((order) => {
            const row = rows.get(order.id);
            return (row && orderProblem(row, order)) ?? [];
        });
        if (problems.length > 0) return failWith(problems);
        const note = missing.length > 0 ? `, ${missing.length} of demo logins left out` : "";
        return pass(`${rows.size} orders, states and amounts correct${note}`);
    },
};

/**
 * Shopware counts completed orders only and sums them in the default currency.
 * Fails when an order was not completed by a transition.
 */
const customerTotals: FeatureCheck = {
    name: "customer-totals",
    async run(context): Promise<FeatureCheckOutcome> {
        const customers = context.blueprint.customers ?? [];
        const planned = context.blueprint.orders ?? [];
        if (customers.length === 0 || planned.length === 0) return skip("no orders planned");

        const amounts = new Map(
            (await findOrders(context)).map((row) => [row.id, row.amountTotal / row.currencyFactor])
        );
        const expected = new Map<string, { count: number; total: number }>();
        for (const { id, customer, state } of planned) {
            const amount = amounts.get(id);
            if (customer.type !== "customer" || state !== "completed" || amount === undefined) {
                continue;
            }
            const { count, total } = expected.get(customer.customerId) ?? { count: 0, total: 0 };
            expected.set(customer.customerId, { count: count + 1, total: total + amount });
        }

        const ids = customers.map((customer) => customer.id);
        const rows = await findByIds<CustomerRow>(context, "customer", ids);
        const problems = rows.flatMap((row) => {
            const { count, total } = expected.get(row.id) ?? { count: 0, total: 0 };
            const actualCount = row.orderCount ?? 0;
            const actualTotal = row.orderTotalAmount ?? 0;
            if (actualCount === count && sameMoney(actualTotal, total)) return [];
            return [
                `customer ${row.id} has ${actualCount} orders for ${actualTotal}, expected ${count} for ${roundMoney(total)}`,
            ];
        });
        if (problems.length > 0) return failWith(problems);
        return pass(`${expected.size} customers with completed orders`);
    },
};

export const DEMO_DATA_CHECKS: readonly FeatureCheck[] = [plannedCustomers, orders, customerTotals];
