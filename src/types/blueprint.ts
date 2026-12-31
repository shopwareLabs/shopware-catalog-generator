/**
 * Blueprint types for v2 data generation pipeline
 *
 * The blueprint system generates a complete structure BEFORE any AI calls,
 * then hydrates it with AI-generated content in a separate phase.
 */

import type { ColorFamily } from "./color.js";
import type { VariantSettings } from "./variant-settings.js";

import { DEFAULT_VARIANT_SETTINGS } from "./variant-settings.js";

// =============================================================================
// Blueprint Core Types
// =============================================================================

/** Blueprint version for cache compatibility */
export type BlueprintVersion = "1.0";

/** Complete blueprint structure */
export interface Blueprint {
    /** Version for cache compatibility */
    version: BlueprintVersion;

    /** SalesChannel configuration */
    salesChannel: BlueprintSalesChannel;

    /** Hierarchical category tree */
    categories: BlueprintCategory[];

    /** Flat list of products with category references */
    products: BlueprintProduct[];

    /** Timestamp when blueprint was created */
    createdAt: string;

    /** Variant settings (missing in older blueprints, which use the defaults) */
    variants?: VariantSettings;

    /**
     * Load-test catalog (`blueprint scale`): `products` holds only the first copy of the seed,
     * the other products are built in memory slice by slice at upload time.
     */
    scale?: ScaleRecipe;

    /** Demo customers besides the fixed demo logins (missing in older blueprints, [] = off) */
    customers?: BlueprintCustomer[];

    /** Demo orders, oldest first (missing in older blueprints, [] = off) */
    orders?: BlueprintOrder[];
}

/** Billing or shipping address of a demo customer */
export interface BlueprintCustomerAddress {
    street: string;
    zipcode: string;
    city: string;
    /** ISO 3166-1 alpha-2 code (Shopware `country.iso`) */
    countryIso: string;
}

/** Demo customer, planned by `planCustomers()` (no AI) */
export interface BlueprintCustomer {
    /** Deterministic Shopware ID, unique per store */
    id: string;
    /** Unique address at the reserved domain `{store}.example` */
    email: string;
    firstName: string;
    lastName: string;
    salutationKey: "mr" | "mrs" | "not_specified";
    group: "default" | "b2b";
    /** Company name; set = business account */
    company?: string;
    vatId?: string;
    billingAddress: BlueprintCustomerAddress;
    /** Only when it differs from the billing address */
    shippingAddress?: BlueprintCustomerAddress;
    active: boolean;
    /** Guest checkout: exactly one order, placed on the day of the sign-up */
    guest: boolean;
    tags: string[];
    /** Relative, so a template never gets old */
    signedUpDaysAgo: number;
}

/** Technical names of Shopware's order states (6.6 to trunk) */
export type OrderState = "open" | "in_progress" | "completed" | "cancelled";

/** Technical names of Shopware's order transaction states used by demo orders */
export type PaymentState =
    | "open"
    | "authorized"
    | "paid"
    | "paid_partially"
    | "refunded"
    | "reminded"
    | "failed"
    | "cancelled";

/** Technical names of Shopware's order delivery states used by demo orders */
export type DeliveryState = "open" | "shipped" | "shipped_partially" | "returned" | "cancelled";

/** Line item of a demo order; name and price are resolved at upload */
export interface BlueprintOrderItem {
    /** Blueprint product ID (the parent for variant products) */
    productId: string;
    /** Ordered variant, see `variantOptionsAt()`. Set for every product with variants. */
    variantIndex?: number;
    quantity: number;
}

/**
 * Who placed a demo order: a blueprint customer, or one of the fixed demo logins. Those have
 * random IDs in Shopware, so they are referenced by email.
 */
export type OrderCustomerRef =
    | { type: "customer"; customerId: string }
    | { type: "demo-login"; email: string };

/** Demo order, planned by `planOrders()` (no AI, no prices, names or Shopware IDs) */
export interface BlueprintOrder {
    /** Deterministic Shopware ID, unique per store */
    id: string;
    customer: OrderCustomerRef;
    /** Relative, so a template never gets old. `resolveOrderDate()` gives the date. */
    daysAgo: number;
    /** Time of day in UTC minutes (0-1439) */
    minuteOfDay: number;
    state: OrderState;
    paymentState: PaymentState;
    deliveryState: DeliveryState;
    /** At least one item, every product at most once */
    items: BlueprintOrderItem[];
    /** Code of a promotion in `PROMOTIONS` */
    promotionCode?: string;
    customerComment?: string;
    internalComment?: string;
    tags?: string[];
}

/** How a scaled catalog is built from its first copy (`blueprint scale`, no per-product JSON) */
export interface ScaleRecipe {
    /** Seed store the catalog was copied from */
    seed: string;
    /** Product count of the whole catalog */
    products: number;
    /** Products per upload slice (a multiple of the first copy's size) */
    sliceSize: number;
    /** First-copy product ID → seed product ID (the IDs of later copies derive from it) */
    seedProductIds: Record<string, string>;
}

/** AI-generated brand colors for theme customization (other colors derived via Material Design rules) */
export interface BrandColors {
    /** Primary brand color (headings, links, buy buttons) */
    primary: string;
    /** Secondary brand color (accents, hover states) */
    secondary: string;
}

/** Hydrated blueprint after AI processing */
export interface HydratedBlueprint extends Blueprint {
    /** Property groups derived from product properties */
    propertyGroups: BlueprintPropertyGroup[];

    /** Timestamp when blueprint was hydrated */
    hydratedAt: string;

    /** AI-generated brand colors for theme customization */
    brandColors?: BrandColors;
}

// =============================================================================
// SalesChannel Types
// =============================================================================

/** SalesChannel configuration in blueprint */
export interface BlueprintSalesChannel {
    /** Name of the sales channel (validated for subdomain compatibility) */
    name: string;

    /** Description/context for AI generation (placeholder before hydration) */
    description: string;

    /** Base URL for the sales channel (auto-generated from name) */
    baseUrl?: string;
}

// =============================================================================
// Category Types
// =============================================================================

/** Category node in blueprint */
export interface BlueprintCategory {
    /** Pre-generated UUID */
    id: string;

    /** Category name (placeholder before hydration, e.g., "Category 1") */
    name: string;

    /** Category description (placeholder before hydration) */
    description: string;

    /** Parent category UUID (undefined for top-level) */
    parentId?: string;

    /** Category level (1 = top-level, 2, 3) */
    level: number;

    /** Whether this category should have an image (~40% of categories) */
    hasImage: boolean;

    /** AI-generated image description for image processor (filled during hydration) */
    imageDescription?: string;

    /** Nested child categories */
    children: BlueprintCategory[];
}

// =============================================================================
// Product Types
// =============================================================================

/** Product in blueprint */
export interface BlueprintProduct {
    /** Pre-generated UUID */
    id: string;

    /** Product name (placeholder before hydration, e.g., "Product 1") */
    name: string;

    /** Product description (HTML, filled during hydration) */
    description: string;

    /** Product price (random range 9.99 - 299.99) */
    price: number;

    /** Stock quantity (random range 0-100) */
    stock: number;

    /** Primary category (top-level branch this product belongs to) */
    primaryCategoryId: string;

    /** All assigned category IDs (supports cross-category assignment) */
    categoryIds: string[];

    /** Metadata for post-processors */
    metadata: ProductMetadata;

    /** SEO meta title (derived from product name, max 70 chars) */
    metaTitle?: string;

    /** SEO meta description (derived from product description, max 160 chars) */
    metaDescription?: string;

    /**
     * Index into Shopware's deliveryTimeIds array (deterministic round-robin, set in Phase 1).
     * Phase 3 resolves the actual ID via `deliveryTimeIds[deliveryTimeIndex % deliveryTimeIds.length]`.
     */
    deliveryTimeIndex?: number;

    /**
     * Shopware product type. Older blueprints and templates have no value, which means "physical".
     * Only sent to shops that support it (see the `productType` feature).
     */
    type?: ProductType;
}

/** Shopware product type (`product.type`, Shopware 6.7.7+) */
export type ProductType = "physical" | "digital";

/** Product metadata for post-processors (stored in cache) */
export interface ProductMetadata {
    // Image generation
    /** Number of images to generate (1-3) */
    imageCount: 1 | 2 | 3;

    /** Base image prompt describing the product (for consistent multi-view images) */
    baseImagePrompt?: string;

    /** Image descriptions with views and prompts (filled during hydration) */
    imageDescriptions: ImageDescription[];

    /**
     * Product whose images this product shares (`blueprint scale` copies). The cache holds no
     * images for this product: the image processors upload the source product's images once
     * and link the same media to every copy.
     */
    imageSourceId?: string;

    /** Name of that product (its image texts and file names use it, not the copy's name) */
    imageSourceName?: string;

    // Variant generation
    /** Whether this product should have variants */
    isVariant: boolean;

    /** Variant configuration for 1-3 property groups with partial options */
    variantConfigs?: VariantConfig[];

    /** Shade of the main product image; the first colour variant (colour variants only) */
    defaultColor?: string;

    /** Colour variants with hex and family, set by the colour system (colour variants only) */
    variantColors?: VariantColor[];

    // Properties (filled by AI based on category context)
    /** Product properties (e.g., [{ group: "Color", value: "Oak" }]) */
    properties: ProductProperty[];

    // Manufacturer
    /** Fictional manufacturer name (filled during hydration) */
    manufacturerName?: string;

    // Reviews
    /** Number of reviews to generate (variable distribution) */
    reviewCount: ReviewCount;

    // Pricing
    /** Whether this product has a sale price */
    hasSalesPrice: boolean;

    /** Sale percentage (e.g., 0.2 = 20% off) */
    salePercentage?: number;

    /**
     * How a sale shows in the product box: a struck-through list price ("x% saved"), or the
     * lowest price of the last 30 days ("Previously"), which hides the list price. Set for
     * sale products by `applyPriceDisplay()`; missing in older blueprints (= regulation price).
     */
    salePriceStyle?: SalePriceStyle;

    /** Whether this product has tiered quantity pricing (~10%) */
    hasTieredPricing: boolean;

    /**
     * Price line of the storefront product box this product is set up to show. At least one
     * product per role, set by `applyPriceDisplay()` (see src/blueprint/price-display.ts).
     */
    priceDisplay?: PriceDisplayRole;

    // Storefront flags
    /** Whether this product is marked as topseller (~10%) */
    isTopseller: boolean;

    /** Whether this product should show as "new" (recent releaseDate, ~15%) */
    isNew: boolean;

    /** Whether this product has free shipping (~8%) */
    isShippingFree: boolean;

    // Physical attributes
    /** Weight in kg (0.1 - 25.0) */
    weight: number;

    /** Width in mm (50 - 1500) */
    width: number;

    /** Height in mm (20 - 1200) */
    height: number;

    /** Length in mm (50 - 2000) */
    length: number;

    // Product identifiers
    /** EAN-13 barcode */
    ean: string;

    /** Manufacturer product number */
    manufacturerNumber: string;

    // Purchase constraints
    /** Minimum purchase quantity (undefined = default 1) */
    minPurchase?: number;

    /** Maximum purchase quantity (undefined = unlimited) */
    maxPurchase?: number;

    /** Purchase step size (matches minPurchase when set) */
    purchaseSteps?: number;

    // Packaging / reference price
    /**
     * Unit and packaging data (~15% of products). Drives Shopware's content display
     * and reference price ("6 pc, 1 pc = $4.99"). Undefined = no unit shown.
     */
    packaging?: ProductPackaging;

    // Custom fields
    /** Values for the `catalog_generator` custom field set (see fixtures/custom-fields.ts) */
    customFields?: ProductCustomFieldValues;
}

/** How a sale price shows in the product box */
export type SalePriceStyle = "list-price" | "regulation-price";

/**
 * Price lines of the storefront product box (`component/product/card/price-unit.html.twig`).
 * Some lines hide each other, so each role belongs to its own product:
 * - `reference-price`: content and reference price ("6 Piece ($1.56 / 1 Piece)")
 * - `list-price`: struck-through list price plus "x% saved"
 * - `regulation-price`: "Previously" line with a percentage
 * - `tiered-price`: "From" price via quantity tiers
 * - `variant-parent-price`: "From" price of a variant parent shown in the listing
 * - `variant-cheapest-price`: "Variants from" line of a listed variant with a cheaper sibling
 */
export const PRICE_DISPLAY_ROLES = [
    "reference-price",
    "list-price",
    "regulation-price",
    "tiered-price",
    "variant-parent-price",
    "variant-cheapest-price",
] as const;

export type PriceDisplayRole = (typeof PRICE_DISPLAY_ROLES)[number];

/** Packaging data of a product (mirrors Shopware's unit/purchaseUnit/referenceUnit/packUnit) */
export interface ProductPackaging {
    /** Short code of the Shopware unit (e.g. "pc", "kg"); the unit is created on upload */
    unitShortCode: string;
    /** Unit display name (e.g. "Piece") */
    unitName: string;
    /** Amount of the unit in one sales unit (e.g. 6) */
    purchaseUnit: number;
    /** Base amount for the reference price (e.g. 1) */
    referenceUnit: number;
    /** Packaging label, singular (e.g. "Pack") */
    packUnit: string;
    /** Packaging label, plural (e.g. "Packs") */
    packUnitPlural: string;
}

/** Custom field values stored per product */
export interface ProductCustomFieldValues {
    /** Highlighted in the catalog (switch) */
    cg_featured: boolean;
    /** Year the product was launched (int) */
    cg_launch_year: number;
    /** Free text note, indexed for search on shops that support it */
    cg_internal_note: string;
}

/** One colour variant of a product */
export interface VariantColor {
    /** Shade name, matches the option in the "Color" group */
    name: string;
    /** Hex code of the shade (missing for image colours like "Multicolor") */
    hex?: string;
    /** Colour family of the shade */
    family: ColorFamily;
}

/** Variant configuration for a single property group */
export interface VariantConfig {
    /** Property group name (e.g., "Size", "Color", "Material") */
    group: string;

    /** Selected options, exact count from the variant settings (default colour first) */
    selectedOptions: string[];

    /** Price modifiers per option (e.g., { "XL": 1.2, "S": 0.9 }) */
    priceModifiers: Record<string, number>;
}

/** Allowed review counts for realistic distribution */
export type ReviewCount = 0 | 1 | 2 | 3 | 5 | 8 | 10;

/** Image description for image processor */
export interface ImageDescription {
    /** View type for the image */
    view: ImageView;

    /** AI-generated prompt for image generation */
    prompt: string;
}

/** Supported image view types */
export type ImageView = "front" | "side" | "detail" | "lifestyle" | "packaging";

/** Product property assignment */
export interface ProductProperty {
    /** Property group name (e.g., "Color", "Material", "Size") */
    group: string;

    /** Property value (e.g., "Oak", "Wood", "Large") */
    value: string;

    /** Shopware property group ID (synced after creation) */
    groupId?: string;

    /** Shopware property option ID (synced after creation) */
    optionId?: string;
}

// =============================================================================
// Property Group Types
// =============================================================================

/** Property group derived from products after hydration */
export interface BlueprintPropertyGroup {
    /** UUID (generated during collection) */
    id: string;

    /** Property group name */
    name: string;

    /** Display type */
    displayType: "text" | "color";

    /**
     * Shown in the listing filter. Undefined keeps Shopware's value (default: true).
     * The shade group "Color" is hidden, the family group "Color family" is shown.
     */
    filterable?: boolean;

    /** Unique option values collected from products */
    options: BlueprintPropertyOption[];
}

/** Property option in a blueprint property group */
export interface BlueprintPropertyOption {
    /** UUID (generated during collection) */
    id: string;

    /** Option value */
    name: string;

    /** Hex color code for color-type properties */
    colorHexCode?: string;

    /** Colour family of a shade (options of the "Color" group only) */
    family?: ColorFamily;
}

// =============================================================================
// Generation Configuration
// =============================================================================

/** Configuration for blueprint generation */
export interface BlueprintConfig {
    /** Number of top-level categories (default: 3) */
    topLevelCategories: number;

    /** Maximum category depth (default: 3) */
    maxDepth: number;

    /** Subcategories per level 2 category (default: 3-5) */
    subcategoriesPerCategory: { min: number; max: number };

    /** Total products to generate (default: 90) */
    totalProducts: number;

    /** Products per top-level category branch (default: 30) */
    productsPerBranch: number;

    /** Percentage of categories with images (default: 0.4) */
    categoryImagePercentage: number;

    /** Variant settings (share of variant products, colours, options, cap) */
    variants: VariantSettings;

    /** Percentage of products with sale prices (default: 0.2) */
    salePercentage: number;
}

/** Default blueprint configuration */
export const DEFAULT_BLUEPRINT_CONFIG: BlueprintConfig = {
    topLevelCategories: 3,
    maxDepth: 3,
    subcategoriesPerCategory: { min: 3, max: 5 },
    totalProducts: 90,
    productsPerBranch: 30,
    categoryImagePercentage: 0.4,
    variants: DEFAULT_VARIANT_SETTINGS,
    salePercentage: 0.2,
};

// =============================================================================
// Manufacturer Types (for Shopware integration)
// =============================================================================

// =============================================================================
// CMS Blueprint Types (for AI text hydration)
// =============================================================================

/** Complete CMS blueprint for a SalesChannel */
export interface CmsBlueprint {
    salesChannelName: string;
    pages: CmsBlueprintPage[];
    hydratedAt?: string;
}

/** A single CMS page with its text content */
export interface CmsBlueprintPage {
    /** Page name matching the fixture (e.g., "Text Elements") */
    name: string;
    /** Processor name (e.g., "cms-text") */
    processor: string;
    /** Sections containing blocks and slots */
    sections: CmsBlueprintSection[];
}

export interface CmsBlueprintSection {
    blocks: CmsBlueprintBlock[];
}

export interface CmsBlueprintBlock {
    type: string;
    position: number;
    slots: CmsBlueprintSlot[];
}

export interface CmsBlueprintSlot {
    type: string;
    slot: string;
    /** AI-hydrated HTML text content (only for text-type slots) */
    textContent?: string;
}

/** Manufacturer entity from Shopware */
export interface Manufacturer {
    /** Shopware UUID */
    id: string;

    /** Manufacturer name */
    name: string;

    /** Description */
    description?: string;

    /** Website URL */
    link?: string;

    /** Media ID for logo */
    mediaId?: string;
}
