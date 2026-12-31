/**
 * Demo orders of the blueprint (no AI, no Shopware calls).
 *
 * Planned after hydration, because they need the final products and variants. The plan holds no
 * prices, names or Shopware IDs, and all dates are relative to the upload.
 */

import type { OrderAge, OrderStateCombination, PromotionDefinition } from "../fixtures/index.js";
import type {
    BlueprintCustomer,
    BlueprintOrder,
    BlueprintOrderItem,
    BlueprintProduct,
    OrderCustomerRef,
    OrderState,
} from "../types/index.js";
import type { ItemPicker } from "./order-stock.js";

import {
    CUSTOMER_COMMENTS,
    DEMO_CUSTOMERS,
    INTERNAL_COMMENTS,
    ORDER_HOUR_WEIGHTS,
    ORDER_STATE_COMBINATIONS,
    ORDER_TAGS,
    PROMOTIONS,
} from "../fixtures/index.js";
import {
    createSeededRandom,
    createWeightedPicker,
    deterministicUUID,
    seededPick,
} from "../utils/index.js";
import { startOfDayUtc } from "./customers.js";
import { createItemPicker, variantOptionsAt } from "./order-stock.js";

/** Orders are spread over this many days, including today */
export const ORDER_PERIOD_DAYS = 365;

/** Guaranteed orders per demo login, so every login has an order history */
const ORDERS_PER_DEMO_LOGIN = 3;
const TODAY_SHARE = 0.02;
const MAX_GUARANTEED_TODAY = 10;
const MAX_GUEST_ORDER_SHARE = 0.5;
const PROMOTION_SHARE = 0.15;
const MIN_VALUE_PER_FIXED_DISCOUNT = 3;
const CUSTOMER_COMMENT_SHARE = 0.12;
const INTERNAL_COMMENT_SHARE = 0.1;
const TAG_SHARE = 0.15;
const RECENT_DAYS = 3;
const CURRENT_DAYS = 21;
/** Share of the weekend orders that move to Monday */
const WEEKEND_SHIFT_SHARE = 0.4;
const MAX_CUSTOMER_ATTEMPTS = 50;
/** Relative frequency of orders with 1, 2, 3, 4 and 5 line items */
const ITEM_COUNT_WEIGHTS = [48, 27, 14, 7, 4];
const MINUTES_PER_DAY = 24 * 60;

type Random = () => number;

type OrderDraft = Omit<BlueprintOrder, "id">;

/** Order before its items and state are known */
interface OrderSlot {
    buyer: Buyer;
    daysAgo: number;
}

interface Buyer {
    ref: OrderCustomerRef;
    business: boolean;
    /** Orders have to be younger than this */
    signedUpDaysAgo: number;
}

export interface OrderPlanInput {
    storeName: string;
    products: readonly BlueprintProduct[];
    customers: readonly BlueprintCustomer[];
    /** Variant limit of the blueprint (`blueprintVariantSettings().maxVariants`) */
    maxVariants: number;
    count: number;
}

/**
 * Plan the demo orders of a store, oldest first. Returns fewer orders than requested when the
 * products do not have enough stock, and none without any stock.
 */
export function planOrders(input: OrderPlanInput): BlueprintOrder[] {
    const random = createSeededRandom(`demo-orders:${input.storeName}`);
    const pickItems = createItemPicker(input.products, input.maxVariants, random);
    const planDetails = createDetailPlanner(pickItems, input.products, random);

    const drafts: OrderDraft[] = [];
    for (const slot of planSlots(input.customers, input.count, random)) {
        const draft = planDetails(slot);
        if (draft.items.length === 0) break;
        drafts.push(draft);
    }

    return drafts
        .sort((a, b) => b.daysAgo - a.daysAgo || a.minuteOfDay - b.minuteOfDay)
        .map(createIdAssigner(input));
}

/**
 * IDs come from the content, not from the position: the upload skips orders that already exist,
 * so a changed order needs another ID. Orders with the same content are numbered.
 */
function createIdAssigner({
    storeName,
    products,
    maxVariants,
}: OrderPlanInput): (draft: OrderDraft) => BlueprintOrder {
    const productsById = new Map(products.map((product) => [product.id, product]));
    const itemContent = ({ productId, variantIndex, quantity }: BlueprintOrderItem): unknown[] => {
        const product = productsById.get(productId);
        if (!product || variantIndex === undefined) return [productId, quantity];
        return [productId, quantity, variantOptionsAt(product, variantIndex, maxVariants)];
    };
    const seen = new Map<string, number>();
    return (draft) => {
        const content = orderContent(draft, draft.items.map(itemContent));
        const occurrence = seen.get(content) ?? 0;
        seen.set(content, occurrence + 1);
        const id = deterministicUUID(
            JSON.stringify(["demo-order", storeName, content, occurrence])
        );
        return { id, ...draft };
    };
}

/** Every field that ends up in the shop, independent of the key order of the objects */
function orderContent(draft: OrderDraft, items: unknown[]): string {
    const { customer } = draft;
    return JSON.stringify([
        customer.type === "customer" ? customer.customerId : customer.email,
        [draft.daysAgo, draft.minuteOfDay],
        [draft.state, draft.paymentState, draft.deliveryState],
        items,
        [draft.promotionCode, draft.customerComment, draft.internalComment],
        draft.tags ?? [],
    ]);
}

/**
 * Date of an order for an upload at `now`. Never in the future: today's orders are squeezed into
 * the time that has passed. Some weekend orders move to Monday, the busiest day of most shops
 * (the weekday depends on the upload date, so it cannot be planned in the blueprint).
 */
export function resolveOrderDate(
    order: Pick<BlueprintOrder, "id" | "daysAgo" | "minuteOfDay">,
    now: Date
): Date {
    const startOfToday = startOfDayUtc(now, 0).getTime();
    if (order.daysAgo === 0) {
        const passed = now.getTime() - startOfToday;
        return new Date(startOfToday + Math.floor((passed * order.minuteOfDay) / MINUTES_PER_DAY));
    }
    const daysAgo = order.daysAgo - weekendShift(order, now);
    return new Date(startOfDayUtc(now, daysAgo).getTime() + order.minuteOfDay * 60_000);
}

/** Days until Monday for weekend orders that move, else 0. Never moves an order to today. */
function weekendShift(order: Pick<BlueprintOrder, "id" | "daysAgo">, now: Date): number {
    const weekday = startOfDayUtc(now, order.daysAgo).getUTCDay();
    if (weekday !== 0 && weekday !== 6) return 0;
    const days = weekday === 6 ? 2 : 1;
    if (order.daysAgo <= days) return 0;
    return createSeededRandom(`weekday:${order.id}`)() < WEEKEND_SHIFT_SHARE ? days : 0;
}

/** Age group of an order, decides which state combinations are likely */
export function orderAge(daysAgo: number): OrderAge {
    if (daysAgo <= RECENT_DAYS) return "recent";
    return daysAgo <= CURRENT_DAYS ? "current" : "old";
}

/** Who orders when: guests once, some orders today, a history per demo login, then the rest */
function planSlots(
    customers: readonly BlueprintCustomer[],
    count: number,
    random: Random
): OrderSlot[] {
    if (count === 0) return [];
    const logins = DEMO_CUSTOMERS.map(demoLoginBuyer);
    const pickBuyer = createBuyerPicker(
        [...logins, ...customers.filter((customer) => !customer.guest).map(customerBuyer)],
        logins,
        random
    );

    const guestSlots = customers
        .filter((customer) => customer.guest)
        .slice(0, Math.floor(count * MAX_GUEST_ORDER_SHARE))
        .map((guest) => ({ buyer: customerBuyer(guest), daysAgo: guest.signedUpDaysAgo }));
    const todaySlots = Array.from(
        { length: Math.min(Math.ceil(count * TODAY_SHARE), MAX_GUARANTEED_TODAY) },
        () => ({ buyer: pickBuyer(0), daysAgo: 0 })
    );
    const loginSlots = Array.from({ length: ORDERS_PER_DEMO_LOGIN }, () => logins)
        .flat()
        .map((buyer) => ({ buyer, daysAgo: pickDaysAgo(random) }));

    const planned = [...todaySlots, ...guestSlots, ...loginSlots].slice(0, count);
    const rest = Array.from({ length: count - planned.length }, () => {
        const daysAgo = pickDaysAgo(random);
        return { buyer: pickBuyer(daysAgo), daysAgo };
    });
    return [...planned, ...rest];
}

/** More recent days are more frequent, like in a growing shop */
function pickDaysAgo(random: Random): number {
    return Math.floor(random() ** 1.4 * ORDER_PERIOD_DAYS);
}

function demoLoginBuyer(login: (typeof DEMO_CUSTOMERS)[number]): Buyer {
    return {
        ref: { type: "demo-login", email: login.email },
        business: login.company !== undefined,
        signedUpDaysAgo: ORDER_PERIOD_DAYS,
    };
}

function customerBuyer(customer: BlueprintCustomer): Buyer {
    return {
        ref: { type: "customer", customerId: customer.id },
        business: customer.company !== undefined,
        signedUpDaysAgo: customer.signedUpDaysAgo,
    };
}

/** Long tail: a few regulars order often, most buyers rarely. Only buyers signed up by then. */
function createBuyerPicker(
    buyers: readonly Buyer[],
    fallback: readonly Buyer[],
    random: Random
): (daysAgo: number) => Buyer {
    const pickIndex = createWeightedPicker(
        buyers.map(() => 0.01 + random() ** 3),
        random
    );
    return (daysAgo) => {
        for (let attempt = 0; attempt < MAX_CUSTOMER_ATTEMPTS; attempt++) {
            const buyer = buyers[pickIndex()];
            if (buyer && buyer.signedUpDaysAgo > daysAgo) return buyer;
        }
        return seededPick(fallback, random);
    };
}

function createDetailPlanner(
    pickItems: ItemPicker,
    products: readonly BlueprintProduct[],
    random: Random
): (slot: OrderSlot) => OrderDraft {
    const pickStates = createStatePicker(random);
    const pickHour = createWeightedPicker(ORDER_HOUR_WEIGHTS, random);
    const pickItemCount = createWeightedPicker(ITEM_COUNT_WEIGHTS, random);

    const prices = new Map(products.map(({ id, price }) => [id, price]));
    const valueOf = (items: readonly BlueprintOrderItem[]): number =>
        items.reduce((sum, item) => sum + (prices.get(item.productId) ?? 0) * item.quantity, 0);

    return ({ buyer, daysAgo }) => {
        const { state, paymentState, deliveryState } = pickStates(orderAge(daysAgo));
        const minuteOfDay = pickHour() * 60 + Math.floor(random() * 60);
        const items = pickItems({
            items: 1 + pickItemCount(),
            maxExtraSteps: buyer.business ? 5 : 2,
            reserve: state !== "cancelled",
        });
        return {
            customer: buyer.ref,
            daysAgo,
            minuteOfDay,
            state,
            paymentState,
            deliveryState,
            items,
            ...planExtras(state, valueOf(items), random),
        };
    };
}

function createStatePicker(random: Random): (age: OrderAge) => OrderStateCombination {
    const pickerFor = (age: OrderAge): (() => number) =>
        createWeightedPicker(
            ORDER_STATE_COMBINATIONS.map((combination) => combination.weights[age]),
            random
        );
    const pickers = {
        recent: pickerFor("recent"),
        current: pickerFor("current"),
        old: pickerFor("old"),
    };
    return (age) => ORDER_STATE_COMBINATIONS[pickers[age]()] as OrderStateCombination;
}

type OrderExtras = Pick<
    BlueprintOrder,
    "promotionCode" | "customerComment" | "internalComment" | "tags"
>;

/** A fixed discount only on orders worth clearly more, else the order would be free */
function promotionsFor(itemValue: number): PromotionDefinition[] {
    return PROMOTIONS.filter(
        ({ discountType, discountValue }) =>
            discountType !== "absolute" || itemValue >= discountValue * MIN_VALUE_PER_FIXED_DISCOUNT
    );
}

/** No promotion for cancelled orders: Shopware counts them as redemptions of the code */
function planExtras(state: OrderState, itemValue: number, random: Random): OrderExtras {
    const extras: OrderExtras = {};
    if (state !== "cancelled" && random() < PROMOTION_SHARE) {
        extras.promotionCode = seededPick(promotionsFor(itemValue), random).code;
    }
    if (random() < CUSTOMER_COMMENT_SHARE) {
        extras.customerComment = seededPick(CUSTOMER_COMMENTS, random);
    }
    if (random() < INTERNAL_COMMENT_SHARE) {
        extras.internalComment = seededPick(INTERNAL_COMMENTS, random);
    }
    if (random() < TAG_SHARE) extras.tags = [seededPick(ORDER_TAGS, random)];
    return extras;
}
