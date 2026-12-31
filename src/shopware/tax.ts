/**
 * Which tax the generated products get, and the net price that belongs to a gross price.
 * Pure functions apart from the two injected lookups.
 */

export const TAX_CONFIG_DOMAIN = "core.tax";
const DEFAULT_TAX_KEY = "core.tax.defaultTaxRate";

export interface StandardTax {
    id: string;
    /** In percent, 19 for 19% */
    taxRate: number;
}

export interface TaxRow extends StandardTax {
    position?: number;
}

export interface TaxLookups {
    searchTaxes: () => Promise<TaxRow[]>;
    /** System config values of `TAX_CONFIG_DOMAIN` */
    readConfig: () => Promise<unknown>;
}

/**
 * The shop's default tax (Settings > Tax), which the administration preselects for new products.
 * Without that setting, the first tax by position ("Standard rate" in a fresh shop). An unsorted
 * search returned any tax, for example a reduced rate of 0%.
 */
export async function loadStandardTax(lookups: TaxLookups): Promise<StandardTax> {
    const [taxes, config] = await Promise.all([
        lookups.searchTaxes(),
        lookups.readConfig().catch(() => null),
    ]);
    const byPosition = [...taxes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const defaultId = defaultTaxId(config);
    const tax = byPosition.find(({ id }) => id === defaultId) ?? byPosition[0];
    if (!tax) throw new Error("No tax rate found");
    return { id: tax.id, taxRate: tax.taxRate };
}

/** An empty config is an array in Shopware's response */
function defaultTaxId(config: unknown): unknown {
    if (typeof config !== "object" || config === null) return undefined;
    return Object.entries(config).find(([key]) => key === DEFAULT_TAX_KEY)?.[1];
}

export function netFromGross(gross: number, taxRate: number): number {
    return Math.round((gross / (1 + taxRate / 100)) * 100) / 100;
}
