/**
 * Fixtures - Reusable data configurations for Shopware entities
 *
 * This module contains static fixture data that can be used to create
 * test content in Shopware. Separating fixtures from code makes them
 * easier to maintain and extend.
 *
 * @example
 * import { VIDEO_ELEMENTS_PAGE, REVIEWER_NAMES } from "./fixtures/index.js";
 */

// CMS Pages (organized by block category)
export {
    COMMERCE_ELEMENTS_PAGE,
    FORM_ELEMENTS_PAGE,
    HOME_LISTING_PAGE,
    IMAGES_ELEMENTS_PAGE,
    TESTING_PLACEHOLDER_PAGE,
    TEXT_ELEMENTS_PAGE,
    TEXT_IMAGES_ELEMENTS_PAGE,
    VIDEO_ELEMENTS_PAGE,
    WELCOME_PAGE,
} from "./cms/index.js";
// Custom Fields (product custom field set)
export { buildCustomFieldConfig, PRODUCT_CUSTOM_FIELD_SET } from "./custom-fields.js";
export type {
    CustomFieldDefinition,
    CustomFieldSetDefinition,
    CustomFieldType,
} from "./custom-fields.js";
// Demo customers and orders of the blueprint
export { COMPANY_WORDS, CUSTOMER_COUNTRIES, CUSTOMER_TAGS } from "./customer-data.js";
export type { CustomerCountryData } from "./customer-data.js";
export {
    CUSTOMER_COMMENTS,
    INTERNAL_COMMENTS,
    ORDER_HOUR_WEIGHTS,
    ORDER_STATE_COMBINATIONS,
    ORDER_TAGS,
} from "./order-data.js";
export type { OrderAge, OrderStateCombination } from "./order-data.js";
// Demo Customers
export { B2B_CUSTOMER_GROUP, DEMO_CUSTOMERS, DEMO_PASSWORD } from "./demo-customers.js";
export type { CustomerGroupKey, DemoAddress, DemoCustomer } from "./demo-customers.js";
// Digital Products
export { GIFT_CARD_50 } from "./digital-products.js";
// Media showcase (3D models + videos)
export {
    MEDIA_FIXTURE_DIR,
    MEDIA_SHOWCASE_FILES,
    MEDIA_SHOWCASE_PRODUCT,
} from "./media-showcase.js";
export type { MediaShowcaseFile } from "./media-showcase.js";
// Shopware feature list (version gating)
export { MIN_SUPPORTED_SHOPWARE_VERSION, SHOPWARE_FEATURES } from "./shopware-features.js";
export type { ShopwareFeature } from "./shopware-features.js";
// Model pricing (hydration cost forecast)
export { OPENAI_IMAGE_PRICES, OPENAI_TEXT_PRICES, PRICING_AS_OF } from "./model-pricing.js";
// Packaging units (unit entities + packaging options for reference prices)
export {
    findPackagingUnit,
    PACKAGING_OPTIONS,
    PACKAGING_SHARE,
    PACKAGING_UNITS,
} from "./packaging-units.js";
export type { PackagingOption, UnitDefinition } from "./packaging-units.js";
// Promotions
export { PROMOTIONS } from "./promotions.js";
export type { DiscountScope, DiscountType, PromotionDefinition } from "./promotions.js";
// Property Groups (universal groups for seeding generated/properties/)
export {
    COLOR_ALIASES,
    COLOR_OPTIONS,
    colorHasImage,
    getColorImagePath,
    getCuratedShade,
    getUniversalPropertyGroups,
    IMAGE_COLOR_OPTIONS,
    UNIVERSAL_PROPERTY_GROUPS,
} from "./property-groups.js";
// Colour families (filterable colour level)
export {
    COLOR_FAMILIES,
    COLOR_FAMILY_GROUP_ID,
    COLOR_FAMILY_GROUP_NAME,
    COLOR_FAMILY_GROUP_TRANSLATIONS,
    COLOR_SHADE_GROUP_NAME,
    colorFamilyOptionId,
    colorFamilyTranslation,
    getColorFamily,
} from "./color-families.js";
export type { ColorFamilyFixture } from "./color-families.js";
// Review Data
export {
    buildProductReviews,
    REVIEW_CONTENT_TEMPLATES,
    REVIEW_TEMPLATES,
    REVIEWER_NAMES,
} from "./review-data.js";
// Translatable texts
export {
    fillFixtureText,
    footerTextKey,
    localizedFixtureText,
    packagingTextKey,
    PRODUCT_IMAGE_VIEWS,
    productImageTextKey,
    productMediaTexts,
    variantMediaTexts,
    TRANSLATABLE_FIXTURE_TEXTS,
} from "./translatable-texts.js";
// Footer navigation
export type { LegalCategoryConfig } from "./footer-navigation.js";
export {
    CUSTOMER_SERVICES_CATEGORY,
    FOOTER_CATEGORY_NAMES,
    FOOTER_NAVIGATION_ROOT,
    FOOTER_SERVICE_NAVIGATION_ROOT,
    LEGAL_CATEGORIES,
} from "./footer-navigation.js";
// Types
export type {
    CmsBlockConfig,
    CmsConfigValue,
    CmsPageFixture,
    CmsSectionConfig,
    CmsSlotConfig,
    GeneratedReview,
    ReviewerNames,
    ReviewTemplates,
} from "./types.js";
export {
    currencyForLocale,
    DEFAULT_DOMAIN_LOCALES,
    LOCALE_CURRENCIES,
} from "./locale-currencies.js";
