/**
 * Looks up in bulk what the demo orders need from the shop (`OrderReferences`).
 *
 * Every lookup covers all orders of the run, there is never one request per order.
 */

import type {
    BlueprintOrder,
    BlueprintOrderItem,
    BlueprintProduct,
    OrderCustomerRef,
} from "../types/index.js";
import type { PostProcessorContext } from "./index.js";
import type {
    NetGrossPrice,
    OrderAddress,
    OrderBuyer,
    OrderProduct,
    OrderPromotion,
    OrderReferences,
    OrderStateIds,
    VariantOption,
} from "./order-payload.js";

import { variantOptionsAt } from "../blueprint/index.js";
import { blueprintVariantSettings } from "../blueprint/variant-settings.js";
import { searchAllByEqualsAny, searchAllByFilter } from "../shopware/api-helpers.js";
import { worksWithoutSetup } from "../shopware/checkout-assignments.js";
import { createSeededRandom, seededPick } from "../utils/index.js";
import { ensureDemoTags } from "./demo-tags.js";
import { findVariantByOptions } from "./order-payload.js";

const BY_ID = [{ field: "id", order: "ASC" as const }];

interface CurrencyPrice extends NetGrossPrice {
    currencyId: string;
}

interface ShippingMethodRow {
    id: string;
    active?: boolean;
    prices?: Array<{ quantityStart?: number | null; currencyPrice?: CurrencyPrice[] | null }>;
}

interface PaymentMethodRow {
    id: string;
    active?: boolean;
    handlerIdentifier?: string | null;
}

interface SalesChannelRow {
    languageId: string;
    currencyId: string;
    paymentMethodId: string;
    shippingMethodId: string;
    currency?: { factor: number } | null;
    paymentMethods?: PaymentMethodRow[];
    shippingMethods?: ShippingMethodRow[];
}

type Nullable<T> = { [Key in keyof T]: T[Key] | null };

type AddressRow = Pick<
    OrderAddress,
    "firstName" | "lastName" | "street" | "zipcode" | "city" | "countryId"
> &
    Partial<Nullable<Pick<OrderAddress, "salutationId" | "company" | "phoneNumber">>>;

interface CustomerRow {
    id: string;
    customerNumber: string;
    email: string;
    firstName: string;
    lastName: string;
    salutationId?: string | null;
    company?: string | null;
    group?: { displayGross?: boolean } | null;
    defaultBillingAddress?: AddressRow | null;
    defaultShippingAddress?: AddressRow | null;
}

interface ProductRow {
    id: string;
    parentId?: string | null;
    productNumber: string;
    name?: string | null;
    price?: CurrencyPrice[] | null;
    taxId?: string | null;
    options?: Array<{ name?: string | null; group?: { name?: string | null } | null }>;
}

interface TaxRow {
    id: string;
    taxRate: number;
    rules?: Array<{
        taxRate: number;
        countryId: string;
        activeFrom?: string | null;
        type?: { technicalName: string } | null;
    }>;
}

type TaxRates = Pick<OrderProduct, "taxRate" | "countryTaxRates">;

type ShippingMethod = OrderReferences["shippingMethod"];
type CheckoutReferences = Pick<OrderReferences, "languageId" | "currency">;

/** References shared by all orders, plus the methods each order picks from */
export interface LoadedOrderReferences {
    shared: Omit<OrderReferences, "paymentMethodId" | "shippingMethod">;
    paymentMethodIds: string[];
    shippingMethods: ShippingMethod[];
}

/** Load everything `orders` need. Throws when the SalesChannel or an order state is missing. */
export async function loadOrderReferences(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[]
): Promise<LoadedOrderReferences> {
    const baseCurrencyId = await context.api.getDefaultCurrencyId();
    const [checkout, states, findBuyer, findProduct, findPromotion, tags] = await Promise.all([
        loadCheckout(context, baseCurrencyId),
        loadStates(context),
        loadBuyers(context, orders),
        loadProducts(context, orders, baseCurrencyId),
        loadPromotions(context, orders),
        loadTags(context, orders),
    ]);
    const { languageId, currency, paymentMethodIds, shippingMethods } = checkout;
    return {
        shared: {
            salesChannelId: context.salesChannelId,
            languageId,
            currency,
            states,
            findBuyer,
            findProduct,
            findPromotion,
            findTagId: (name) => tags.get(name),
        },
        paymentMethodIds,
        shippingMethods,
    };
}

/** References of one order: its payment and shipping method are picked by the order ID */
export function referencesForOrder(
    order: BlueprintOrder,
    { shared, paymentMethodIds, shippingMethods }: LoadedOrderReferences
): OrderReferences {
    const random = createSeededRandom(`order-methods:${order.id}`);
    return {
        ...shared,
        paymentMethodId: seededPick(paymentMethodIds, random),
        shippingMethod: seededPick(shippingMethods, random),
    };
}

/** False when the customer or a product of the order is not in the shop */
export function hasAllReferences(
    order: BlueprintOrder,
    { shared }: LoadedOrderReferences
): boolean {
    return (
        shared.findBuyer(order.customer) !== undefined &&
        order.items.every((item) => shared.findProduct(item) !== undefined)
    );
}

/** A dry run must not create tags, and nothing reads them there */
async function loadTags(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[]
): Promise<Map<string, string>> {
    if (context.options.dryRun) return new Map();
    return ensureDemoTags(
        context,
        orders.flatMap((order) => order.tags ?? [])
    );
}

async function loadCheckout(
    context: PostProcessorContext,
    baseCurrencyId: string
): Promise<CheckoutReferences & Omit<LoadedOrderReferences, "shared">> {
    const [salesChannel] = await context.api.searchEntities<SalesChannelRow>(
        "sales-channel",
        [{ type: "equals", field: "id", value: context.salesChannelId }],
        {
            limit: 1,
            associations: {
                currency: {},
                paymentMethods: {},
                shippingMethods: { associations: { prices: {} } },
            },
        }
    );
    if (!salesChannel) throw new Error(`SalesChannel ${context.salesChannelId} not found`);

    return {
        languageId: salesChannel.languageId,
        currency: { id: salesChannel.currencyId, factor: salesChannel.currency?.factor ?? 1 },
        paymentMethodIds: usablePaymentMethods(salesChannel),
        shippingMethods: usableShippingMethods(salesChannel, baseCurrencyId),
    };
}

/** Active methods that need no setup, else the default of the SalesChannel */
function usablePaymentMethods({ paymentMethods, paymentMethodId }: SalesChannelRow): string[] {
    const ids = (paymentMethods ?? [])
        .filter((method) => method.active && worksWithoutSetup(method.handlerIdentifier))
        .map((method) => method.id)
        .sort();
    return ids.length > 0 ? ids : [paymentMethodId];
}

function usableShippingMethods(
    { shippingMethods, shippingMethodId }: SalesChannelRow,
    baseCurrencyId: string
): ShippingMethod[] {
    const methods = (shippingMethods ?? [])
        .filter((method) => method.active)
        .map((method) => ({ id: method.id, price: shippingPrice(method, baseCurrencyId) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    return methods.length > 0 ? methods : [{ id: shippingMethodId, price: { net: 0, gross: 0 } }];
}

/** Price of the lowest tier in the base currency, free when the method has none */
function shippingPrice({ prices }: ShippingMethodRow, baseCurrencyId: string): NetGrossPrice {
    const [lowest] = [...(prices ?? [])].sort(
        (a, b) => (a.quantityStart ?? 0) - (b.quantityStart ?? 0)
    );
    return basePrice(lowest?.currencyPrice, baseCurrencyId) ?? { net: 0, gross: 0 };
}

function basePrice(
    prices: CurrencyPrice[] | null | undefined,
    baseCurrencyId: string
): NetGrossPrice | undefined {
    const price = prices?.find(({ currencyId }) => currencyId === baseCurrencyId);
    return price && { net: price.net, gross: price.gross };
}

async function loadStates(context: PostProcessorContext): Promise<OrderStateIds> {
    const machines = ["order.state", "order_transaction.state", "order_delivery.state"];
    const rows = await searchAllByEqualsAny<{
        id: string;
        technicalName: string;
        stateMachine?: { technicalName: string } | null;
    }>(context, "state-machine-state", "stateMachine.technicalName", machines, {
        associations: { stateMachine: {} },
        sort: BY_ID,
    });
    const ids = new Map(
        rows.map((row) => [`${row.stateMachine?.technicalName}:${row.technicalName}`, row.id])
    );
    const idOf = (machine: string, state: string): string => {
        const id = ids.get(`${machine}:${state}`);
        if (!id) throw new Error(`State "${state}" of "${machine}" not found in the shop`);
        return id;
    };
    const order = (state: string): string => idOf("order.state", state);
    const payment = (state: string): string => idOf("order_transaction.state", state);
    const delivery = (state: string): string => idOf("order_delivery.state", state);
    return {
        order: {
            open: order("open"),
            in_progress: order("in_progress"),
            completed: order("completed"),
            cancelled: order("cancelled"),
        },
        payment: {
            open: payment("open"),
            authorized: payment("authorized"),
            paid: payment("paid"),
            paid_partially: payment("paid_partially"),
            refunded: payment("refunded"),
            reminded: payment("reminded"),
            failed: payment("failed"),
            cancelled: payment("cancelled"),
        },
        delivery: {
            open: delivery("open"),
            shipped: delivery("shipped"),
            shipped_partially: delivery("shipped_partially"),
            returned: delivery("returned"),
            cancelled: delivery("cancelled"),
        },
    };
}

/**
 * Planned customers are found by ID, demo logins by email. Both only within this SalesChannel:
 * the logins exist once per shop, so in a second store they belong to the first one.
 */
async function loadBuyers(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[]
): Promise<OrderReferences["findBuyer"]> {
    const refs = orders.map((order) => order.customer);
    const ids = refs.flatMap((ref) => (ref.type === "customer" ? [ref.customerId] : []));
    const emails = refs.flatMap((ref) => (ref.type === "demo-login" ? [ref.email] : []));
    const rows = [
        ...(await searchCustomers(context, "id", ids)),
        ...(await searchCustomers(context, "email", emails)),
    ];
    const buyers = rows.flatMap((row) => toBuyer(row) ?? []);
    const byId = new Map(buyers.map((buyer) => [buyer.id, buyer]));
    const byEmail = new Map(buyers.map((buyer) => [buyer.email.toLowerCase(), buyer]));
    return (ref: OrderCustomerRef) =>
        ref.type === "customer" ? byId.get(ref.customerId) : byEmail.get(ref.email.toLowerCase());
}

async function searchCustomers(
    context: PostProcessorContext,
    field: "id" | "email",
    values: string[]
): Promise<CustomerRow[]> {
    const rows = await searchAllByEqualsAny<CustomerRow & { salesChannelId: string }>(
        context,
        "customer",
        field,
        [...new Set(values)],
        {
            associations: { group: {}, defaultBillingAddress: {}, defaultShippingAddress: {} },
            sort: BY_ID,
        }
    );
    return rows.filter((row) => row.salesChannelId === context.salesChannelId);
}

function toBuyer(row: CustomerRow): OrderBuyer | undefined {
    const billing = row.defaultBillingAddress;
    if (!billing) return undefined;
    return {
        id: row.id,
        customerNumber: row.customerNumber,
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName,
        ...(row.salutationId && { salutationId: row.salutationId }),
        ...(row.company && { company: row.company }),
        taxState: row.group?.displayGross === false ? "net" : "gross",
        billingAddress: toAddress(billing),
        shippingAddress: toAddress(row.defaultShippingAddress ?? billing),
    };
}

/** Only these fields: the row also has the ID and the customer of the address */
function toAddress(row: AddressRow): OrderAddress {
    return {
        firstName: row.firstName,
        lastName: row.lastName,
        street: row.street,
        zipcode: row.zipcode,
        city: row.city,
        countryId: row.countryId,
        ...(row.salutationId && { salutationId: row.salutationId }),
        ...(row.company && { company: row.company }),
        ...(row.phoneNumber && { phoneNumber: row.phoneNumber }),
    };
}

async function loadProducts(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[],
    baseCurrencyId: string
): Promise<OrderReferences["findProduct"]> {
    const ids = [...new Set(orders.flatMap((order) => order.items.map((item) => item.productId)))];
    const parents = await searchProducts(context, "id", ids);
    const variants = await searchProducts(context, "parentId", ids);
    const taxes = await loadTaxes(context);

    const planned = new Map(context.blueprint.products.map((product) => [product.id, product]));
    const parentById = new Map(parents.map((row) => [row.id, row]));
    const variantsByParent = new Map<string, ProductRow[]>();
    for (const row of variants) {
        const parentId = row.parentId ?? "";
        variantsByParent.set(parentId, [...(variantsByParent.get(parentId) ?? []), row]);
    }
    const { maxVariants } = blueprintVariantSettings(context.blueprint);

    return (item: BlueprintOrderItem) => {
        const product = planned.get(item.productId);
        const parent = parentById.get(item.productId);
        if (!product || !parent) return undefined;

        const children = variantsByParent.get(parent.id) ?? [];
        if (item.variantIndex === undefined) {
            // The parent of variants cannot be bought
            if (children.length > 0) return undefined;
            return toOrderProduct(parent, undefined, product, { baseCurrencyId, taxes });
        }
        const options = variantOptionsAt(product, item.variantIndex, maxVariants);
        const variant = options && findVariant(children, options);
        return variant && toOrderProduct(parent, variant, product, { baseCurrencyId, taxes });
    };
}

/**
 * Rates per tax, like Shopware's cart: a rule for the whole country beats the rate of the tax.
 * Rules for single zip codes or states are ignored.
 */
async function loadTaxes(context: PostProcessorContext): Promise<Map<string, TaxRates>> {
    const rows = await searchAllByFilter<TaxRow>(context, "tax", [], {
        associations: { rules: { associations: { type: {} } } },
        sort: BY_ID,
    });
    return new Map(
        rows.map((row) => [
            row.id,
            { taxRate: row.taxRate, countryTaxRates: countryRates(row, Date.now()) },
        ])
    );
}

/** The latest active rule of a country wins */
function countryRates({ rules }: TaxRow, now: number): Map<string, number> {
    const activeSince = (activeFrom?: string | null): number =>
        activeFrom ? new Date(activeFrom).getTime() : 0;
    return new Map(
        (rules ?? [])
            .filter(({ type }) => type?.technicalName === "entire_country")
            .filter(({ activeFrom }) => activeSince(activeFrom) <= now)
            .sort((a, b) => activeSince(a.activeFrom) - activeSince(b.activeFrom))
            .map(({ countryId, taxRate }) => [countryId, taxRate])
    );
}

async function searchProducts(
    context: PostProcessorContext,
    field: "id" | "parentId",
    ids: string[]
): Promise<ProductRow[]> {
    return searchAllByEqualsAny<ProductRow>(context, "product", field, ids, {
        associations: { options: { associations: { group: {} } } },
        includes: {
            product: ["id", "parentId", "productNumber", "name", "price", "taxId", "options"],
            property_group_option: ["name", "group"],
            property_group: ["name"],
        },
        sort: BY_ID,
    });
}

/**
 * The upload reuses property groups of the shop, so a group can have another name there. Then the
 * option names alone decide, but only when they fit exactly one variant.
 */
function findVariant(
    rows: readonly ProductRow[],
    planned: readonly VariantOption[]
): ProductRow | undefined {
    const variants = rows.map((row) => ({ row, options: variantOptions(row) }));
    const exact = findVariantByOptions(variants, planned);
    if (exact) return exact.row;

    const key = optionNamesKey(planned);
    const matches = variants.filter(({ options }) => optionNamesKey(options) === key);
    return matches.length === 1 ? matches[0]?.row : undefined;
}

function variantOptions(row: ProductRow): VariantOption[] {
    return (row.options ?? []).map((option) => ({
        group: option.group?.name ?? "",
        option: option.name ?? "",
    }));
}

function optionNamesKey(options: readonly VariantOption[]): string {
    return JSON.stringify(options.map(({ option }) => option.trim().toLowerCase()).sort());
}

/** A variant without its own price or tax inherits both from the parent */
function toOrderProduct(
    parent: ProductRow,
    variant: ProductRow | undefined,
    planned: BlueprintProduct,
    { baseCurrencyId, taxes }: { baseCurrencyId: string; taxes: ReadonlyMap<string, TaxRates> }
): OrderProduct | undefined {
    const row = variant ?? parent;
    const price = basePrice(row.price, baseCurrencyId) ?? basePrice(parent.price, baseCurrencyId);
    const tax = taxes.get(row.taxId ?? parent.taxId ?? "");
    if (!price || !tax) return undefined;
    return {
        id: row.id,
        productNumber: row.productNumber,
        name: parent.name ?? planned.name,
        price,
        ...tax,
        ...(variant && { parentId: parent.id, options: variantOptions(variant) }),
    };
}

async function loadPromotions(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[]
): Promise<OrderReferences["findPromotion"]> {
    const codes = [...new Set(orders.flatMap((order) => order.promotionCode ?? []))];
    if (codes.length === 0) return () => undefined;

    const rows = await searchAllByFilter<{
        id: string;
        code: string;
        discounts?: Array<{ id: string }>;
    }>(context, "promotion", [{ type: "equalsAny", field: "code", value: codes }], {
        associations: { discounts: {} },
        sort: BY_ID,
    });
    const promotions = new Map<string, OrderPromotion>(
        rows.flatMap(({ id, code, discounts }) => {
            const discountId = discounts?.[0]?.id;
            return discountId ? [[code, { promotionId: id, discountId }] as const] : [];
        })
    );
    return (code) => promotions.get(code);
}
