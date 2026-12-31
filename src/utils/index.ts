// Array utilities
export { cloneDeep } from "./clone.js";
export {
    chunkArray,
    cartesianProduct,
    randomPick,
    randomSample,
    randomSamplePercent,
    uniqueById,
    weightedRandomPick,
} from "./arrays.js";
// Blueprint validation
export type {
    BlueprintValidationIssue,
    BlueprintValidationOptions,
    BlueprintValidationResult,
} from "./blueprint-validation.js";
export {
    hasValidationIssues,
    isIncompleteHydration,
    isPlaceholder,
    PLACEHOLDER_PATTERNS,
    validateBlueprint,
} from "./blueprint-validation.js";
// Category tree utilities
export type { FlatCategory, FlatCategoryWithPath } from "./category-tree.js";
export {
    buildBlueprintCategoryPathMap,
    buildCategoryPath,
    CATEGORY_PATH_SEPARATOR,
    collectCategoryIdsByPath,
    convertBlueprintCategories,
    hideEmptyCategories,
    countCategories,
    countProducts,
    findCategoryByName,
    buildCategoryPathById,
    findCategoryPathById,
    flattenCategoryTree,
    flattenCategoryTreeWithPath,
    getLeafCategories,
    getLeafCategoriesWithProducts,
    getTreeDepth,
    redistributeProductsToTree,
} from "./category-tree.js";
// Color palette utilities
export type { ColorMatch } from "./color-palette.js";
export {
    buildImagePrompt,
    COLOR_PALETTE,
    findClosestColor,
    getColorHex,
    getContrastTextColor,
    getViewSuffix,
    VIEW_SUFFIXES,
} from "./color-palette.js";
// Colour normalisation (shade names, families)
export {
    estimateShade,
    familyFromHex,
    isHexColor,
    MULTICOLOR_NAME,
    normalizeColorName,
    resolveOrEstimateShade,
    resolveShade,
} from "./color-normalize.js";
// Concurrency utilities
export { ConcurrencyLimiter } from "./concurrency.js";
// Image compression
export { compressImage, IMAGE_WEBP_QUALITY } from "./image-compress.js";
// Image prompt utilities
export type { ImageFormat } from "./image-format.js";
export { detectImageFormat } from "./image-format.js";
export {
    buildBaseImagePrompt,
    FICTIONAL_BRANDING_INSTRUCTION,
    withFictionalBranding,
} from "./image-prompt.js";
// Logger utilities
export type { LogLevel, LogOptions } from "./logger.js";
export { logger } from "./logger.js";
export type { ExistingProperty, ExistingPropertyOption } from "./property-collector.js";
// Property collector (v2)
export { formatExistingPropertiesForPrompt, PropertyCollector } from "./property-collector.js";
// Retry utilities
export type { RetryOptions } from "./retry.js";
export {
    DEFAULT_BASE_DELAY_MS,
    DEFAULT_MAX_RETRIES,
    DEFAULT_TIMEOUT_MS,
    executeWithRetry,
    getRetryAfterMs,
    isConnectionError,
    isRateLimitError,
    isTransientShopwareSyncError,
    retryOnConnectionError,
    sleep,
    TimeoutError,
    withTimeout,
} from "./retry.js";
// Seeded random utilities
export { createSeededRandom, createWeightedPicker, seededPick } from "./seeded-random.js";
// Shopware request utilities
export type { ShopwareRequestContext } from "./shopware-request.js";
export { apiPatch, apiPost, apiUpload, ShopwareApiError } from "./shopware-request.js";
// String utilities
export {
    capitalizeString,
    createShortHash,
    decodeHtmlEntities,
    deriveProductSeoMeta,
    generateCategoryPlaceholder,
    generateNumericHash,
    generateProductPlaceholder,
    generatePropertyGroupPlaceholder,
    normalizeDescription,
    normalizeString,
    stripHtml,
    toFixtureUrlSlug,
    toKebabCase,
    toStoreScopedName,
    toStoreThemeName,
} from "./strings.js";
// UUID utilities
export {
    deterministicUUID,
    generateAccessKey,
    generateUUID,
    ORDER_NUMBER_PREFIX,
    orderNumberFor,
    productNumberFor,
} from "./uuid.js";
export type { SubdomainValidationResult } from "./validation.js";
export { generateSubdomainUrl, isValidSubdomain, validateSubdomainName } from "./validation.js";
