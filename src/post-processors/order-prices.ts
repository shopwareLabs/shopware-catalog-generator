/**
 * Prices of the demo orders, calculated like Shopware's cart (no API calls).
 *
 * The administration recalculates an order when it is saved, so the amounts have to match
 * Shopware to the cent. Mirrors `Checkout/Cart/Price`, `Checkout/Cart/Tax` and
 * `Checkout/Promotion/Cart` with the default settings: horizontal tax calculation, two decimals,
 * and shipping taxes in proportion to the products ("auto").
 */

import type { DiscountScope, DiscountType } from "../fixtures/index.js";

/** Tax display of a customer group: "net" customers see and pay prices plus tax */
export type TaxState = "gross" | "net";

export interface TaxRule {
    taxRate: number;
    /** Share of the price with this tax rate, 0-100 */
    percentage: number;
}

interface CalculatedTax {
    taxRate: number;
    tax: number;
    /** Part of the price this tax belongs to: gross for gross customers, else net */
    price: number;
}

export interface CalculatedPrice {
    unitPrice: number;
    totalPrice: number;
    quantity: number;
    calculatedTaxes: CalculatedTax[];
    taxRules: TaxRule[];
}

/** Price of the whole order (Shopware `CartPrice`) */
export interface OrderTotal {
    totalPrice: number;
    netPrice: number;
    /** Line items without shipping */
    positionPrice: number;
    rawTotal: number;
    taxStatus: TaxState;
    calculatedTaxes: CalculatedTax[];
    taxRules: TaxRule[];
}

export interface OrderPriceItem {
    /** In the order currency; gross for gross customers, else net */
    unitPrice: number;
    quantity: number;
    taxRate: number;
}

/** One promotion discount. Amounts are positive and in the order currency. */
export interface OrderDiscount {
    scope: DiscountScope;
    type: DiscountType;
    value: number;
    /** Limit of a percentage discount */
    maxValue?: number;
}

export interface OrderPriceInput {
    taxState: TaxState;
    items: readonly OrderPriceItem[];
    /** In the order currency; gross for gross customers, else net */
    shippingPrice: number;
    discount?: OrderDiscount;
}

export interface OrderPrices {
    /** Same order as the input items */
    items: CalculatedPrice[];
    /** Price of the promotion line item. 0 for a shipping discount, see `shippingDiscount`. */
    promotion?: CalculatedPrice;
    shipping: CalculatedPrice;
    /** Negative shipping costs. Shopware stores them as a second delivery. */
    shippingDiscount?: CalculatedPrice;
    /** Shipping costs of the order: `shipping` plus `shippingDiscount` */
    shippingTotal: CalculatedPrice;
    total: OrderTotal;
}

/** Calculate every price of an order */
export function calculateOrderPrices(input: OrderPriceInput): OrderPrices {
    const { taxState, discount } = input;
    const items = input.items.map(({ unitPrice, quantity, taxRate }) =>
        calculatePrice(unitPrice, quantity, [{ taxRate, percentage: 100 }], taxState)
    );
    const shipping = calculatePrice(input.shippingPrice, 1, proportionalTaxRules(items), taxState);
    const discounts = discount ? calculateDiscount(discount, items, shipping, taxState) : {};

    const positions = [...items, ...present(discounts.promotion)];
    const shippingCosts = [shipping, ...present(discounts.shippingDiscount)];
    return {
        items,
        ...discounts,
        shipping,
        shippingTotal: sumPrices(shippingCosts),
        total: calculateTotal(positions, shippingCosts, taxState),
    };
}

/**
 * Round to cents like PHP's `round()`: half away from zero, and 1.005 (stored as 1.00499...)
 * gives 1.01.
 */
export function roundMoney(amount: number): number {
    const cents = Math.round(Number((Math.abs(amount) * 100).toPrecision(15)));
    return cents === 0 ? 0 : (Math.sign(amount) * cents) / 100;
}

/** The tax per unit stays unrounded until it is multiplied, like in Shopware */
function calculatePrice(
    price: number,
    quantity: number,
    taxRules: TaxRule[],
    taxState: TaxState
): CalculatedPrice {
    const unitPrice = roundMoney(price);
    const calculatedTaxes = taxRules.map(({ taxRate, percentage }) => {
        const taxedPrice = (unitPrice * percentage) / 100;
        const divisor = taxState === "gross" ? 100 + taxRate : 100;
        return {
            taxRate,
            tax: roundMoney(((taxedPrice * taxRate) / divisor) * quantity),
            price: roundMoney(taxedPrice * quantity),
        };
    });
    return {
        unitPrice,
        totalPrice: roundMoney(unitPrice * quantity),
        quantity,
        calculatedTaxes,
        taxRules,
    };
}

/** Tax rules that split an amount over the tax rates in proportion to the given prices */
function proportionalTaxRules(prices: readonly CalculatedPrice[]): TaxRule[] {
    const total = sumBy(prices, (price) => price.totalPrice);
    const taxes = mergeTaxes(prices);
    return taxes.map(({ taxRate, price }) => ({
        taxRate,
        percentage: total === 0 ? 100 / taxes.length : (price / total) * 100,
    }));
}

function calculateDiscount(
    discount: OrderDiscount,
    items: readonly CalculatedPrice[],
    shipping: CalculatedPrice,
    taxState: TaxState
): Pick<OrderPrices, "promotion" | "shippingDiscount"> {
    if (discount.scope === "cart") {
        const amount = discountAmount(
            discount,
            sumBy(items, (item) => item.totalPrice)
        );
        if (amount === 0) return {};
        return { promotion: calculatePrice(-amount, 1, proportionalTaxRules(items), taxState) };
    }

    const amount = discountAmount(discount, shipping.totalPrice);
    if (amount === 0) return {};
    return {
        promotion: calculatePrice(0, 1, [], taxState),
        shippingDiscount: calculatePrice(-amount, 1, shipping.taxRules, taxState),
    };
}

/** Never more than the discounted amount itself */
function discountAmount({ type, value, maxValue }: OrderDiscount, basis: number): number {
    const amount = type === "percentage" ? roundMoney((basis / 100) * value) : value;
    const limit = type === "percentage" ? (maxValue ?? basis) : basis;
    return roundMoney(Math.min(amount, limit, basis));
}

function calculateTotal(
    positions: readonly CalculatedPrice[],
    shippingCosts: readonly CalculatedPrice[],
    taxState: TaxState
): OrderTotal {
    const all = [...positions, ...shippingCosts];
    const sum = sumBy(all, (price) => price.totalPrice);
    const calculatedTaxes = mergeTaxes(all);
    const taxAmount = sumBy(calculatedTaxes, ({ tax }) => tax);
    const totalPrice = taxState === "gross" ? sum : roundMoney(sum + taxAmount);
    return {
        totalPrice,
        netPrice: taxState === "gross" ? roundMoney(sum - taxAmount) : sum,
        positionPrice: sumBy(positions, (price) => price.totalPrice),
        rawTotal: totalPrice,
        taxStatus: taxState,
        calculatedTaxes,
        taxRules: mergeTaxRules(all),
    };
}

function sumPrices(prices: readonly CalculatedPrice[]): CalculatedPrice {
    return {
        unitPrice: sumBy(prices, (price) => price.unitPrice),
        totalPrice: sumBy(prices, (price) => price.totalPrice),
        quantity: 1,
        calculatedTaxes: mergeTaxes(prices),
        taxRules: mergeTaxRules(prices),
    };
}

/** One entry per tax rate with the summed amounts */
function mergeTaxes(prices: readonly CalculatedPrice[]): CalculatedTax[] {
    const all = prices.flatMap((price) => price.calculatedTaxes);
    return [...new Set(all.map(({ taxRate }) => taxRate))].map((taxRate) => {
        const ofRate = all.filter((entry) => entry.taxRate === taxRate);
        return {
            taxRate,
            tax: sumBy(ofRate, ({ tax }) => tax),
            price: sumBy(ofRate, ({ price }) => price),
        };
    });
}

/** The first rule of every tax rate, like `PriceCollection::getTaxRules()` */
function mergeTaxRules(prices: readonly CalculatedPrice[]): TaxRule[] {
    const byRate = new Map<number, TaxRule>();
    for (const rule of prices.flatMap((price) => price.taxRules)) {
        if (!byRate.has(rule.taxRate)) byRate.set(rule.taxRate, rule);
    }
    return [...byRate.values()];
}

function sumBy<T>(values: readonly T[], amount: (value: T) => number): number {
    return roundMoney(values.reduce((sum, value) => sum + amount(value), 0));
}

function present<T>(value: T | undefined): T[] {
    return value === undefined ? [] : [value];
}
