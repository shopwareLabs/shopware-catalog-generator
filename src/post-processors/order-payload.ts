/**
 * `_action/sync` rows of the demo orders (no API calls).
 *
 * Everything that has to be looked up in the shop comes in as `OrderReferences`. All child rows
 * get IDs derived from the order ID, so the same order always gives the same row IDs.
 */

import type { PromotionDefinition } from "../fixtures/index.js";
import type { ShopwareCapabilities } from "../shopware/index.js";
import type {
    BlueprintOrder,
    BlueprintOrderItem,
    DeliveryState,
    OrderCustomerRef,
    OrderState,
    PaymentState,
} from "../types/index.js";
import type { CalculatedPrice, OrderDiscount, OrderPrices, TaxState } from "./order-prices.js";

import { resolveOrderDate } from "../blueprint/index.js";
import { PROMOTIONS } from "../fixtures/index.js";
import { deterministicUUID, orderNumberFor } from "../utils/index.js";
import { calculateOrderPrices } from "./order-prices.js";

/** Expected delivery, in days after the order */
const DELIVERY_DAYS = { earliest: 2, latest: 4 };
const MS_PER_DAY = 24 * 60 * 60_000;
const ROUNDING = { decimals: 2, interval: 0.01, roundForNet: true };

type Row = Record<string, unknown>;

/** Price in the shop's base currency */
export interface NetGrossPrice {
    net: number;
    gross: number;
}

export interface VariantOption {
    group: string;
    option: string;
}

/** Buyable product in the shop: a product without variants, or one variant */
export interface OrderProduct {
    id: string;
    productNumber: string;
    /** Variants inherit their name, so pass the name of the parent */
    name: string;
    price: NetGrossPrice;
    taxRate: number;
    /** Other rates of the tax, per country the order is shipped to */
    countryTaxRates?: ReadonlyMap<string, number>;
    /** Only for variants */
    parentId?: string;
    options?: VariantOption[];
}

export interface OrderAddress {
    firstName: string;
    lastName: string;
    street: string;
    zipcode: string;
    city: string;
    countryId: string;
    salutationId?: string;
    company?: string;
    phoneNumber?: string;
}

/** Customer or demo login as stored in the shop */
export interface OrderBuyer {
    id: string;
    customerNumber: string;
    email: string;
    firstName: string;
    lastName: string;
    salutationId?: string;
    company?: string;
    /** From the customer group: `displayGross: false` is "net" */
    taxState: TaxState;
    billingAddress: OrderAddress;
    shippingAddress: OrderAddress;
}

export interface OrderPromotion {
    promotionId: string;
    /** `promotion_discount` ID, random in Shopware */
    discountId: string;
}

export interface OrderStateIds {
    order: Record<OrderState, string>;
    payment: Record<PaymentState, string>;
    delivery: Record<DeliveryState, string>;
}

/** What the orders need from the shop. The functions return undefined for a missing entity. */
export interface OrderReferences {
    salesChannelId: string;
    languageId: string;
    currency: { id: string; factor: number };
    states: OrderStateIds;
    shippingMethod: { id: string; price: NetGrossPrice };
    paymentMethodId: string;
    findBuyer: (ref: OrderCustomerRef) => OrderBuyer | undefined;
    findProduct: (item: BlueprintOrderItem) => OrderProduct | undefined;
    findPromotion: (code: string) => OrderPromotion | undefined;
    findTagId: (name: string) => string | undefined;
}

export interface OrderPayloadOptions {
    references: OrderReferences;
    shopware: Pick<ShopwareCapabilities, "supports">;
    /** Time of the upload, planned dates are relative to it */
    now: Date;
    /** Insert a completed order as "in progress", because a transition completes it later */
    completeByTransition?: boolean;
}

interface ResolvedPromotion extends OrderPromotion {
    definition: PromotionDefinition;
}

interface OrderLine {
    product: OrderProduct;
    quantity: number;
}

interface PricedLine extends OrderLine {
    id: string;
    price: CalculatedPrice;
}

/**
 * Sync row of a planned order. Throws when the buyer or a product is not in the shop, so the
 * caller can skip that order. A missing promotion or tag is left out.
 */
export function buildOrderPayload(order: BlueprintOrder, options: OrderPayloadOptions): Row {
    const { references, shopware } = options;
    const buyer = references.findBuyer(order.customer);
    if (!buyer) throw new Error(`Order ${order.id}: customer not found in the shop`);

    const orderLines = order.items.map((item) => resolveLine(order, item, references));
    const promotion = resolvePromotion(order, references);
    const prices = calculatePrices(orderLines, promotion, buyer, references);
    const lines = priceLines(order, orderLines, prices);
    const date = resolveOrderDate(order, options.now);

    return {
        id: order.id,
        orderNumber: orderNumberFor(order.id),
        orderDateTime: date.toISOString(),
        salesChannelId: references.salesChannelId,
        languageId: references.languageId,
        currencyId: references.currency.id,
        currencyFactor: references.currency.factor,
        itemRounding: ROUNDING,
        totalRounding: ROUNDING,
        stateId: references.states.order[insertedState(order, options)],
        deepLinkCode: childId(order, "deep-link"),
        price: prices.total,
        shippingCosts: prices.shippingTotal,
        ...buyerFields(order, buyer),
        lineItems: [
            ...lines.map(productRow),
            ...promotionRows(order, promotion, prices, references.currency.factor),
        ],
        deliveries: deliveryRows(order, lines, prices, references, date),
        transactions: [transactionRow(order, prices, references)],
        ...tagFields(order, references),
        ...commentFields(order, shopware),
        ...primaryFields(order, shopware),
    };
}

/** Variant with exactly these options. Option order, case and outer spaces do not matter. */
export function findVariantByOptions<T extends { options?: readonly VariantOption[] }>(
    variants: readonly T[],
    options: readonly VariantOption[]
): T | undefined {
    const key = optionsKey(options);
    return variants.find((variant) => optionsKey(variant.options ?? []) === key);
}

function optionsKey(options: readonly VariantOption[]): string {
    const pairs = options.map(({ group, option }) =>
        JSON.stringify([group.trim().toLowerCase(), option.trim().toLowerCase()])
    );
    return pairs.sort().join();
}

function childId({ id }: BlueprintOrder, part: string): string {
    return deterministicUUID(`${id}:${part}`);
}

function insertedState(order: BlueprintOrder, options: OrderPayloadOptions): OrderState {
    if (options.completeByTransition && order.state === "completed") return "in_progress";
    return order.state;
}

function resolveLine(
    order: BlueprintOrder,
    item: BlueprintOrderItem,
    references: OrderReferences
): OrderLine {
    const product = references.findProduct(item);
    if (!product) {
        throw new Error(`Order ${order.id}: product ${item.productId} not found in the shop`);
    }
    return { product, quantity: item.quantity };
}

/** Never for a cancelled order: Shopware counts it as a redemption of the code */
function resolvePromotion(
    { promotionCode, state }: BlueprintOrder,
    references: OrderReferences
): ResolvedPromotion | undefined {
    if (!promotionCode || state === "cancelled") return undefined;
    const definition = PROMOTIONS.find(({ code }) => code === promotionCode);
    const promotion = references.findPromotion(promotionCode);
    return definition && promotion ? { ...promotion, definition } : undefined;
}

function calculatePrices(
    lines: readonly OrderLine[],
    promotion: ResolvedPromotion | undefined,
    { taxState, shippingAddress: { countryId } }: OrderBuyer,
    { currency, shippingMethod }: OrderReferences
): OrderPrices {
    return calculateOrderPrices({
        taxState,
        items: lines.map(({ product, quantity }) => ({
            unitPrice: product.price[taxState] * currency.factor,
            quantity,
            taxRate: product.countryTaxRates?.get(countryId) ?? product.taxRate,
        })),
        shippingPrice: shippingMethod.price[taxState] * currency.factor,
        discount: promotion && orderDiscount(promotion.definition, currency.factor),
    });
}

/** Amounts of a promotion are in the base currency, percentages are not converted */
function orderDiscount(definition: PromotionDefinition, factor: number): OrderDiscount {
    const { scope, discountType: type, discountValue, maxValue } = definition;
    return {
        scope,
        type,
        value: type === "absolute" ? discountValue * factor : discountValue,
        ...(maxValue !== undefined && { maxValue: maxValue * factor }),
    };
}

/** The ID comes from the product, which appears once per order */
function priceLines(
    order: BlueprintOrder,
    lines: readonly OrderLine[],
    prices: OrderPrices
): PricedLine[] {
    return prices.items.flatMap((price, index) => {
        const line = lines[index];
        return line ? [{ ...line, price, id: childId(order, `item:${line.product.id}`) }] : [];
    });
}

function buyerFields(order: BlueprintOrder, buyer: OrderBuyer): Row {
    const { id: customerId, taxState: _, billingAddress, shippingAddress, ...person } = buyer;
    const billingAddressId = childId(order, "billing-address");
    return {
        orderCustomer: { ...person, id: childId(order, "customer"), customerId },
        billingAddressId,
        addresses: [
            { ...billingAddress, id: billingAddressId },
            { ...shippingAddress, id: childId(order, "shipping-address") },
        ],
    };
}

function productRow({ id, product, quantity, price }: PricedLine, index: number): Row {
    const { productNumber, parentId, options } = product;
    return {
        id,
        identifier: product.id,
        productId: product.id,
        referencedId: product.id,
        type: "product",
        label: product.name,
        quantity,
        position: index + 1,
        good: true,
        stackable: true,
        removable: true,
        payload: { productNumber, ...(parentId && { parentId, options }) },
        price,
        priceDefinition: {
            type: "quantity",
            price: price.unitPrice,
            quantity,
            isCalculated: true,
            taxRules: price.taxRules,
        },
    };
}

/** Same fields as Shopware's `PromotionItemBuilder`, so a recalculation keeps the discount */
function promotionRows(
    order: BlueprintOrder,
    promotion: ResolvedPromotion | undefined,
    prices: OrderPrices,
    factor: number
): Row[] {
    if (!promotion || !prices.promotion) return [];
    const { promotionId, discountId, definition } = promotion;
    const { type, scope, value, maxValue } = orderDiscount(definition, factor);
    return [
        {
            id: childId(order, "promotion"),
            identifier: discountId,
            referencedId: definition.code,
            promotionId,
            type: "promotion",
            label: definition.name,
            quantity: 1,
            position: order.items.length + 1,
            good: false,
            stackable: false,
            removable: true,
            payload: {
                promotionId,
                priority: 1,
                discountId,
                discountType: type,
                discountScope: scope,
                code: definition.code,
                value: String(value),
                maxValue: maxValue === undefined ? "" : String(maxValue),
                promotionCodeType: "fixed",
                preventCombination: false,
                exclusions: [],
                groupId: "",
                setGroups: [],
                filter: {
                    considerAdvancedRules: false,
                    sorterKey: null,
                    applierKey: null,
                    usageKey: null,
                    pickerKey: null,
                },
            },
            price: prices.promotion,
            priceDefinition: promotionPriceDefinition({ type, scope, value }),
        },
    ];
}

/** The line of a shipping discount is a placeholder of 0, the amount is in the delivery */
function promotionPriceDefinition({ type, scope, value }: OrderDiscount): Row {
    if (scope === "delivery") {
        return { type: "quantity", price: 0, quantity: 1, isCalculated: true, taxRules: [] };
    }
    if (type === "percentage") return { type, percentage: -value, filter: null };
    return { type, price: -value, filter: null };
}

/** Real delivery first. A shipping discount is a second one with negative costs. */
function deliveryRows(
    order: BlueprintOrder,
    lines: readonly PricedLine[],
    prices: OrderPrices,
    { shippingMethod, states }: OrderReferences,
    date: Date
): Row[] {
    const shared = {
        shippingMethodId: shippingMethod.id,
        stateId: states.delivery[order.deliveryState],
        shippingOrderAddressId: childId(order, "shipping-address"),
        trackingCodes: [],
        shippingDateEarliest: dateAfter(date, DELIVERY_DAYS.earliest),
        shippingDateLatest: dateAfter(date, DELIVERY_DAYS.latest),
    };
    const delivery = {
        ...shared,
        id: childId(order, "delivery"),
        shippingCosts: prices.shipping,
        positions: lines.map(({ id, product, price }) => ({
            id: childId(order, `delivery-position:${product.id}`),
            orderLineItemId: id,
            price,
        })),
    };
    if (!prices.shippingDiscount) return [delivery];
    const discount = {
        ...shared,
        id: childId(order, "delivery-discount"),
        shippingCosts: prices.shippingDiscount,
    };
    return [delivery, discount];
}

function dateAfter(date: Date, days: number): string {
    return new Date(date.getTime() + days * MS_PER_DAY).toISOString().slice(0, 10);
}

function transactionRow(
    order: BlueprintOrder,
    { total }: OrderPrices,
    { paymentMethodId, states }: OrderReferences
): Row {
    const { totalPrice, calculatedTaxes, taxRules } = total;
    return {
        id: childId(order, "transaction"),
        paymentMethodId,
        stateId: states.payment[order.paymentState],
        amount: { unitPrice: totalPrice, totalPrice, quantity: 1, calculatedTaxes, taxRules },
    };
}

function tagFields(order: BlueprintOrder, references: OrderReferences): Row {
    const ids = (order.tags ?? []).flatMap((name) => references.findTagId(name) ?? []);
    return ids.length > 0 ? { tags: ids.map((id) => ({ id })) } : {};
}

function commentFields(
    { customerComment, internalComment }: BlueprintOrder,
    shopware: OrderPayloadOptions["shopware"]
): Row {
    return {
        ...(customerComment && { customerComment }),
        ...(internalComment && shopware.supports("orderInternalComment") && { internalComment }),
    };
}

function primaryFields(order: BlueprintOrder, shopware: OrderPayloadOptions["shopware"]): Row {
    if (!shopware.supports("orderPrimaryReferences")) return {};
    return {
        primaryOrderDeliveryId: childId(order, "delivery"),
        primaryOrderTransactionId: childId(order, "transaction"),
    };
}
