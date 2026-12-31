/**
 * Order data - state combinations, comments and tags for the demo orders of the blueprint.
 * Neutral for every store type.
 */

import type { DeliveryState, OrderState, PaymentState } from "../types/index.js";

/** Age groups of an order: up to 3 days, up to 3 weeks, older */
export type OrderAge = "recent" | "current" | "old";

export interface OrderStateCombination {
    state: OrderState;
    paymentState: PaymentState;
    deliveryState: DeliveryState;
    /** Relative frequency per age group (0 = never) */
    weights: Record<OrderAge, number>;
}

function combination(
    state: OrderState,
    paymentState: PaymentState,
    deliveryState: DeliveryState,
    [recent, current, old]: [number, number, number]
): OrderStateCombination {
    return { state, paymentState, deliveryState, weights: { recent, current, old } };
}

/** Every state combination a demo order can have. Weights: recent, current, old. */
export const ORDER_STATE_COMBINATIONS: readonly OrderStateCombination[] = [
    combination("open", "open", "open", [30, 6, 0]),
    combination("open", "authorized", "open", [12, 2, 0]),
    combination("open", "paid", "open", [15, 4, 0]),
    combination("open", "failed", "open", [3, 2, 0]),
    combination("open", "reminded", "open", [0, 5, 2]),
    combination("in_progress", "paid", "open", [22, 12, 0]),
    combination("in_progress", "paid_partially", "open", [3, 4, 1]),
    combination("in_progress", "paid", "shipped_partially", [2, 6, 1]),
    combination("in_progress", "paid", "shipped", [6, 18, 1]),
    combination("in_progress", "reminded", "shipped", [0, 4, 2]),
    combination("completed", "paid", "shipped", [2, 32, 82]),
    combination("completed", "refunded", "returned", [0, 2, 5]),
    combination("cancelled", "cancelled", "cancelled", [4, 3, 4]),
    combination("cancelled", "failed", "cancelled", [1, 1, 1]),
    combination("cancelled", "refunded", "cancelled", [0, 1, 2]),
];

/** Relative number of orders per hour of the day (0-23): quiet nights, lunch and evening peaks */
export const ORDER_HOUR_WEIGHTS: readonly number[] = [
    2, 1, 1, 1, 1, 2, 4, 7, 10, 12, 13, 13, 14, 12, 11, 11, 12, 14, 17, 20, 21, 18, 11, 5,
];

/** Comments customers leave at the checkout */
export const CUSTOMER_COMMENTS: readonly string[] = [
    "Please leave the parcel with a neighbour if I am not at home.",
    "Please ring twice, the doorbell is quiet.",
    "This is a gift. Please do not put the invoice into the parcel.",
    "Delivery after 4 pm would be great, thank you!",
    "Please send everything in one parcel if possible.",
    "The entrance is at the back of the building.",
    "Please let me know as soon as the order has been shipped.",
    "Reorder, the last delivery was perfect.",
];

/** Notes of the shop team (Shopware `order.internalComment`, 6.7+) */
export const INTERNAL_COMMENTS: readonly string[] = [
    "Customer called, delivery address confirmed.",
    "Checked by accounting.",
    "Customer asked for an earlier delivery.",
    "Pack with extra padding.",
    "Goodwill agreed for the next order.",
    "Waiting for feedback from the customer.",
];

export const ORDER_TAGS: readonly string[] = [
    "Gift",
    "Priority",
    "Phone order",
    "Check address",
    "Repeat order",
];
