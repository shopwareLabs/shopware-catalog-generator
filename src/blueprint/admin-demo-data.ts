/**
 * Demo data for the administration: customers and orders (no AI, no Shopware calls).
 *
 * `generate` calls it for every blueprint, so older blueprints and templates get the data too.
 */

import type { Blueprint, BlueprintCustomer, BlueprintOrder } from "../types/index.js";

import { DEMO_CUSTOMERS } from "../fixtures/index.js";
import { planCustomers } from "./customers.js";
import { uploadedVariantCount } from "./order-stock.js";
import { planOrders } from "./orders.js";
import { blueprintVariantSettings } from "./variant-settings.js";

export const DEFAULT_DEMO_CUSTOMERS = 50;
export const DEFAULT_DEMO_ORDERS = 300;
/** Largest amount for customers and for orders (they are stored in the blueprint JSON) */
export const MAX_DEMO_RECORDS = 10_000;

/** Requested amounts. Undefined keeps existing data, else uses the default; 0 = none. */
export interface AdminDemoDataAmounts {
    customers?: number;
    orders?: number;
}

export interface AdminDemoDataResult {
    customers: number;
    orders: number;
    /** Requested orders; more than `orders` when the products have too little stock */
    requestedOrders: number;
    /** False when the existing data was kept */
    changed: boolean;
}

/**
 * Fill `blueprint.customers` and `blueprint.orders`. Existing data stays as it is unless other
 * amounts are requested or orders point to products, variants or customers that are gone. Then
 * both are planned again, because orders depend on the customers. Scaled catalogs get data only
 * for amounts given explicitly.
 */
export function applyAdminDemoData(
    blueprint: Blueprint,
    amounts: AdminDemoDataAmounts = {}
): AdminDemoDataResult {
    const defaults = defaultAmounts(blueprint);
    const customerCount = amounts.customers ?? blueprint.customers?.length ?? defaults.customers;
    const orderCount = amounts.orders ?? blueprint.orders?.length ?? defaults.orders;

    const untouchedScale =
        blueprint.scale !== undefined &&
        amounts.customers === undefined &&
        amounts.orders === undefined;
    const changed = !untouchedScale && !isUpToDate(blueprint, customerCount, orderCount);
    if (changed) planDemoData(blueprint, customerCount, orderCount);
    return {
        customers: blueprint.customers?.length ?? 0,
        orders: blueprint.orders?.length ?? 0,
        requestedOrders: orderCount,
        changed,
    };
}

function defaultAmounts(blueprint: Blueprint): Required<AdminDemoDataAmounts> {
    if (blueprint.scale) return { customers: 0, orders: 0 };
    return { customers: DEFAULT_DEMO_CUSTOMERS, orders: DEFAULT_DEMO_ORDERS };
}

/** Lines for the generate output */
export function formatAdminDemoData(result: AdminDemoDataResult): string[] {
    if (!result.changed) return [];
    const missing = result.requestedOrders - result.orders;
    return [
        `  Demo data: ${result.customers} customers, ${result.orders} orders`,
        ...(missing > 0
            ? [`  ⚠ ${missing} orders left out: the products do not have enough stock`]
            : []),
    ];
}

function planDemoData(blueprint: Blueprint, customerCount: number, orderCount: number): void {
    const storeName = blueprint.salesChannel.name;
    const customers = planCustomers(storeName, customerCount);
    const orders = planOrders({
        storeName,
        products: blueprint.products,
        customers,
        maxVariants: blueprintVariantSettings(blueprint).maxVariants,
        count: orderCount,
    });
    blueprint.customers = withoutIdleGuests(customers, orders);
    blueprint.orders = orders;
}

/** A guest exists only because of an order, so guests without one become normal accounts */
function withoutIdleGuests(
    customers: BlueprintCustomer[],
    orders: readonly BlueprintOrder[]
): BlueprintCustomer[] {
    const buyers = new Set(
        orders.flatMap(({ customer }) =>
            customer.type === "customer" ? [customer.customerId] : []
        )
    );
    return customers.map((customer) =>
        customer.guest && !buyers.has(customer.id) ? { ...customer, guest: false } : customer
    );
}

function isUpToDate(blueprint: Blueprint, customerCount: number, orderCount: number): boolean {
    return (
        blueprint.customers?.length === customerCount &&
        blueprint.orders?.length === orderCount &&
        !hasBrokenReference(blueprint, blueprint.customers, blueprint.orders)
    );
}

/** True when an order points to a product, variant or buyer that no longer exists */
function hasBrokenReference(
    blueprint: Blueprint,
    customers: readonly BlueprintCustomer[],
    orders: readonly BlueprintOrder[]
): boolean {
    const { maxVariants } = blueprintVariantSettings(blueprint);
    const variantCounts = new Map(
        blueprint.products.map((product) => [
            product.id,
            uploadedVariantCount(product, maxVariants),
        ])
    );
    const customerIds = new Set(customers.map((customer) => customer.id));
    const loginEmails = new Set(DEMO_CUSTOMERS.map((login) => login.email));

    const buyerExists = ({ customer }: BlueprintOrder): boolean =>
        customer.type === "customer"
            ? customerIds.has(customer.customerId)
            : loginEmails.has(customer.email);
    const itemExists = (item: BlueprintOrder["items"][number]): boolean => {
        const variants = variantCounts.get(item.productId);
        if (variants === undefined) return false;
        return variants === 0
            ? item.variantIndex === undefined
            : item.variantIndex !== undefined && item.variantIndex < variants;
    };
    return !orders.every((order) => buyerExists(order) && order.items.every(itemExists));
}
