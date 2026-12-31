/**
 * Output of the cleanup for the orders and customers that go with a SalesChannel: the generated
 * ones as a count, the ones somebody added by hand one by one.
 */

import type { StoreCustomer, StoreDependents, StoreOrder } from "../shopware/index.js";
import type { HydratedBlueprint } from "../types/index.js";

import { DEMO_CUSTOMERS } from "../fixtures/index.js";

/** Prefix of every generated order and customer number */
const DEMO_NUMBER_PREFIX = "DEMO-";
/** A shop with real customers must not flood the output */
const MAX_LISTED = 50;

const DEMO_EMAILS = new Set(DEMO_CUSTOMERS.map((customer) => customer.email.toLowerCase()));

const isDemoNumber = (number: string | null | undefined): boolean =>
    number?.startsWith(DEMO_NUMBER_PREFIX) ?? false;

const isDemoEmail = (email: string | null | undefined): boolean =>
    DEMO_EMAILS.has(email?.toLowerCase() ?? "");

function listed(title: string, names: string[]): string[] {
    if (names.length === 0) return [];
    const hidden = names.length - MAX_LISTED;
    return [
        `  ${title}:`,
        ...names.slice(0, MAX_LISTED).map((name) => `    - ${name}`),
        ...(hidden > 0 ? [`    ... and ${hidden} more`] : []),
    ];
}

const orderName = (order: StoreOrder): string => order.orderNumber ?? order.id;

const customerName = (customer: StoreCustomer): string =>
    `${customer.customerNumber ?? customer.id} (${customer.email ?? "no email"})`;

/** What deleting the SalesChannel takes along, with hand-added orders and customers by name */
export function storeDependentLines(
    found: StoreDependents,
    blueprint: HydratedBlueprint | null
): string[] {
    const plannedOrders = new Set(blueprint?.orders?.map((order) => order.id));
    const plannedCustomers = new Set(blueprint?.customers?.map((customer) => customer.id));
    const addedOrders = found.orders.filter(
        (order) => !isDemoNumber(order.orderNumber) && !plannedOrders.has(order.id)
    );
    const addedCustomers = found.customers.filter(
        (customer) =>
            !isDemoNumber(customer.customerNumber) &&
            !isDemoEmail(customer.email) &&
            !plannedCustomers.has(customer.id)
    );
    return [
        "Deleted with the SalesChannel:",
        `  Orders: ${found.orders.length} (${addedOrders.length} added by hand)`,
        `  Customers: ${found.customers.length} (${addedCustomers.length} added by hand)`,
        `  Newsletter recipients: ${found.newsletterRecipientIds.length}`,
        `  Reviews: ${found.reviewIds.length}`,
        ...listed("Orders added by hand", addedOrders.map(orderName)),
        ...listed("Customers added by hand", addedCustomers.map(customerName)),
    ];
}
