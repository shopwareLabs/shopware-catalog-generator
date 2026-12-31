/**
 * Which payment methods, shipping methods and countries a generated SalesChannel offers.
 * Pure functions, the API calls are in hydrator.ts.
 */

import { capitalizeString } from "../utils/index.js";

/** Countries a generated store ships to, as far as the shop has them active */
export const CHECKOUT_COUNTRY_ISOS = ["US", "DE", "AT", "CH", "FR", "NL", "GB"];

const CORE_PAYMENT_HANDLERS = "Shopware\\Core\\Checkout\\Payment\\Cart\\PaymentHandler\\";
const DEBIT_PAYMENT_HANDLER = `${CORE_PAYMENT_HANDLERS}DebitPayment`;

/** IDs per many-to-many association of the SalesChannel */
export interface CheckoutAssignments {
    paymentMethods: string[];
    shippingMethods: string[];
    countries: string[];
}

interface EntityRef {
    id: string;
}

/** The fields of a SalesChannel that decide which assignments are missing */
export interface AssignedSalesChannel {
    paymentMethodId: string;
    shippingMethodId: string;
    countryId: string;
    paymentMethods?: EntityRef[];
    shippingMethods?: EntityRef[];
    countries?: EntityRef[];
}

/**
 * Whether orders can be placed with a payment method out of the box. Only Shopware's own
 * offline handlers qualify: plugin and app methods need an account or credentials. Direct
 * debit is left out, it never asks for bank data and Shopware 6.8 removes it.
 */
export function worksWithoutSetup(handlerIdentifier: string | null | undefined): boolean {
    if (!handlerIdentifier || handlerIdentifier === DEBIT_PAYMENT_HANDLER) return false;
    return handlerIdentifier.startsWith(CORE_PAYMENT_HANDLERS);
}

/** Name of the root category the generator creates for a store */
export function rootCategoryName(salesChannelName: string): string {
    return `${capitalizeString(salesChannelName)} Demo-Store`;
}

/**
 * Whether the generator created the SalesChannel: its navigation starts at the store's
 * "{Name} Demo-Store" root category. The SalesChannel name alone proves nothing.
 */
export function isGeneratedSalesChannel(
    name: string | undefined,
    navigationCategoryName: string | undefined
): boolean {
    return Boolean(name) && navigationCategoryName === rootCategoryName(name ?? "");
}

function withDefault(defaultId: string, ids: string[]): string[] {
    return [...new Set([defaultId, ...ids])];
}

/** The available assignments plus the SalesChannel's own defaults (first, without duplicates) */
export function withDefaults(
    salesChannel: AssignedSalesChannel,
    available: CheckoutAssignments
): CheckoutAssignments {
    return {
        paymentMethods: withDefault(salesChannel.paymentMethodId, available.paymentMethods),
        shippingMethods: withDefault(salesChannel.shippingMethodId, available.shippingMethods),
        countries: withDefault(salesChannel.countryId, available.countries),
    };
}

function notAssigned(wanted: string[], assigned: EntityRef[] = []): string[] {
    const assignedIds = new Set(assigned.map((entity) => entity.id));
    return wanted.filter((id) => !assignedIds.has(id));
}

/** Wanted assignments the SalesChannel does not have yet */
export function missingAssignments(
    salesChannel: AssignedSalesChannel,
    available: CheckoutAssignments
): CheckoutAssignments {
    const wanted = withDefaults(salesChannel, available);
    return {
        paymentMethods: notAssigned(wanted.paymentMethods, salesChannel.paymentMethods),
        shippingMethods: notAssigned(wanted.shippingMethods, salesChannel.shippingMethods),
        countries: notAssigned(wanted.countries, salesChannel.countries),
    };
}
