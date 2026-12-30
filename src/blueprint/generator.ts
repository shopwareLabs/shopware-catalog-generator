/**
 * Blueprint Generator - Creates a complete blueprint structure without AI calls
 *
 * This generator creates the "skeleton" of a webshop with:
 * - SalesChannel configuration
 * - Category tree (3 top-level, 3 levels deep)
 * - Products with random metadata (90 total, 30 per top-level branch)
 * - Cross-category assignments for realistic distribution
 */

import type {
    Blueprint,
    BlueprintCategory,
    BlueprintConfig,
    BlueprintProduct,
    ImageView,
    ProductCustomFieldValues,
    ProductMetadata,
    ProductPackaging,
    ReviewCount,
} from "../types/index.js";

import { findPackagingUnit, PACKAGING_OPTIONS, PACKAGING_SHARE } from "../fixtures/index.js";
import { DEFAULT_BLUEPRINT_CONFIG } from "../types/index.js";
import { createShortHash, generateNumericHash, generateUUID, randomPick } from "../utils/index.js";
import { assignVariantProducts } from "./variant-settings.js";

/** Assumed number of delivery time slots in Shopware (round-robin index). */
const DELIVERY_TIME_SLOTS = 5;

/**
 * Generate a random number in a range
 */
function randomInRange(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Generate a random price between min and max
 */
function randomPrice(min: number = 9.99, max: number = 299.99): number {
    const price = min + Math.random() * (max - min);
    return Math.round(price * 100) / 100;
}

/**
 * Generate a random decimal in a range with 2 decimal places
 */
function randomDecimal(min: number, max: number): number {
    return Math.round((min + Math.random() * (max - min)) * 100) / 100;
}

/**
 * Calculate EAN-13 check digit from 12-digit string
 */
function calculateEanCheckDigit(digits: string): string {
    const sum = [...digits].reduce((acc, d, i) => acc + parseInt(d, 10) * (i % 2 === 0 ? 1 : 3), 0);
    return String((10 - (sum % 10)) % 10);
}

/**
 * Generate a fake EAN-13 barcode deterministically from a seed string
 */
export function generateEan13(seed: string): string {
    const digits = generateNumericHash(seed + "-ean", 12);
    return digits + calculateEanCheckDigit(digits);
}

/**
 * Shuffle an array (Fisher-Yates)
 */
function shuffle<T>(arr: readonly T[]): T[] {
    const result = [...arr];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const temp = result[i];
        result[i] = result[j] as T;
        result[j] = temp as T;
    }
    return result;
}

/**
 * Blueprint Generator class
 */
export class BlueprintGenerator {
    private readonly config: BlueprintConfig;

    constructor(config: Partial<BlueprintConfig> = {}) {
        this.config = { ...DEFAULT_BLUEPRINT_CONFIG, ...config };
    }

    /**
     * Generate a complete blueprint for a sales channel
     */
    generateBlueprint(salesChannelName: string, description: string): Blueprint {
        // Generate category tree
        const categories = this.generateCategoryTree();

        // Generate products for each top-level branch
        // AI will assign appropriate subcategories during hydration
        const products = this.generateProducts(categories);

        return {
            version: "1.0",
            salesChannel: {
                name: salesChannelName,
                description: description || `${salesChannelName} webshop`,
                baseUrl: `http://${salesChannelName.toLowerCase()}.localhost:8000`,
            },
            categories,
            products,
            createdAt: new Date().toISOString(),
            variants: { ...this.config.variants },
        };
    }

    /**
     * Generate the category tree structure
     */
    private generateCategoryTree(): BlueprintCategory[] {
        const topLevelCategories: BlueprintCategory[] = [];

        for (let i = 0; i < this.config.topLevelCategories; i++) {
            const topCategory = this.createCategory(1, `Top Category ${i + 1}`);
            topCategory.children = this.generateSubcategories(topCategory.id, 2);
            topLevelCategories.push(topCategory);
        }

        return topLevelCategories;
    }

    /**
     * Recursively generate subcategories
     */
    private generateSubcategories(parentId: string, level: number): BlueprintCategory[] {
        if (level > this.config.maxDepth) {
            return [];
        }

        const { min, max } = this.config.subcategoriesPerCategory;
        const count = randomInRange(min, max);
        const subcategories: BlueprintCategory[] = [];

        for (let i = 0; i < count; i++) {
            const category = this.createCategory(level, `Category L${level}-${i + 1}`, parentId);

            // Only add children if not at max depth
            if (level < this.config.maxDepth) {
                category.children = this.generateSubcategories(category.id, level + 1);
            }

            subcategories.push(category);
        }

        return subcategories;
    }

    /**
     * Create a single category
     */
    private createCategory(
        level: number,
        placeholderName: string,
        parentId?: string
    ): BlueprintCategory {
        return {
            id: generateUUID(),
            name: placeholderName,
            description: `Placeholder description for ${placeholderName}`,
            parentId,
            level,
            hasImage: Math.random() < this.config.categoryImagePercentage,
            imageDescription: undefined, // Filled during hydration
            children: [],
        };
    }

    /**
     * Generate products for each top-level branch.
     * AI will assign appropriate subcategories during hydration.
     * Respects totalProducts as a limit, distributing evenly across categories.
     */
    private generateProducts(topLevelCategories: BlueprintCategory[]): BlueprintProduct[] {
        const products: BlueprintProduct[] = [];
        let remaining = this.config.totalProducts;

        for (const topCategory of topLevelCategories) {
            if (remaining <= 0) break;
            const branchProducts = this.generateBranchProducts(topCategory, remaining);
            products.push(...branchProducts);
            remaining -= branchProducts.length;
        }

        this.ensureMinimumFlags(products);
        assignVariantProducts(products, this.config.variants.share);

        return products;
    }

    /**
     * Ensure at least one product has each storefront flag.
     * Prevents E2E tests from failing due to random distribution with small product counts.
     */
    private ensureMinimumFlags(products: BlueprintProduct[]): void {
        if (products.length < 3) return;

        let idx = 0;
        const pick = (): BlueprintProduct => products[idx++ % products.length]!;

        if (!products.some((p) => p.metadata.hasSalesPrice)) {
            const p = pick();
            p.metadata.hasSalesPrice = true;
            p.metadata.salePercentage = 0.2;
        }
        if (!products.some((p) => p.metadata.isTopseller)) {
            pick().metadata.isTopseller = true;
        }
        if (!products.some((p) => p.metadata.isNew)) {
            pick().metadata.isNew = true;
        }
        if (!products.some((p) => p.metadata.isShippingFree)) {
            pick().metadata.isShippingFree = true;
        }
        if (!products.some((p) => p.metadata.hasTieredPricing)) {
            const p = pick();
            p.metadata.hasTieredPricing = true;
            p.stock = randomInRange(500, 1000);
            p.metadata.maxPurchase = undefined;
        }
    }

    /**
     * Generate products for a single branch (top-level category)
     */
    private generateBranchProducts(
        topCategory: BlueprintCategory,
        maxProducts: number
    ): BlueprintProduct[] {
        const products: BlueprintProduct[] = [];
        const count = Math.min(this.config.productsPerBranch, maxProducts);

        for (let i = 0; i < count; i++) {
            const product = this.createProduct(i + 1, topCategory);
            products.push(product);
        }

        return products;
    }

    /**
     * Create a single product with initial branch assignment.
     * AI will assign appropriate subcategories during hydration based on product name.
     */
    private createProduct(index: number, topCategory: BlueprintCategory): BlueprintProduct {
        const id = generateUUID();
        const metadata = this.generateProductMetadata(id);
        const stock = metadata.hasTieredPricing ? randomInRange(500, 1000) : randomInRange(0, 100);

        // Deterministic delivery time: round-robin across assumed slots
        const deliveryTimeIndex = index % DELIVERY_TIME_SLOTS;

        return {
            id,
            name: `Product ${index}`,
            description: `Placeholder description for Product ${index}`,
            price: randomPrice(),
            stock,
            primaryCategoryId: topCategory.id,
            categoryIds: [topCategory.id],
            metadata,
            deliveryTimeIndex,
            type: "physical",
        };
    }

    /**
     * Generate random product metadata
     *
     * Note: variantConfigs is intentionally left undefined here.
     * The AI suggests appropriate property groups during hydration,
     * and the PropertyCache + variant processor handle the actual options.
     */
    private generateProductMetadata(productId: string): ProductMetadata {
        const imageCount = randomPick([1, 2, 3]) as 1 | 2 | 3;
        const hasSalesPrice = Math.random() < this.config.salePercentage;

        // Long tail like a real store: 0 (50%), 1-2 (25%), 3-5 (15%), 8-10 (10%)
        const reviewCountOptions: ReviewCount[] = [
            ...Array(50).fill(0),
            ...Array(13).fill(1),
            ...Array(12).fill(2),
            ...Array(8).fill(3),
            ...Array(7).fill(5),
            ...Array(5).fill(8),
            ...Array(5).fill(10),
        ] as ReviewCount[];
        const reviewCount = randomPick(reviewCountOptions);

        // Image placeholders: the front view is always first (the cover, like a packshot in
        // a real shop), the other views are picked at random
        const otherViews: ImageView[] = ["lifestyle", "detail", "side", "packaging"];
        const orderedViews: ImageView[] = ["front", ...shuffle(otherViews)];
        const selectedViews = orderedViews.slice(0, imageCount);
        const imageDescriptions = selectedViews.map((view) => ({
            view,
            prompt: "", // Filled during hydration
        }));

        // Storefront flags
        const isTopseller = Math.random() < 0.1;
        const isNew = Math.random() < 0.15;
        const isShippingFree = Math.random() < 0.08;

        // Tiered pricing (~10% of products)
        const hasTieredPricing = Math.random() < 0.1;

        // Purchase constraints (~5% bulk min, ~10% max purchase)
        const hasBulkMin = Math.random() < 0.05;
        const minPurchase = hasBulkMin ? (randomPick([2, 3, 5, 10]) as number) : undefined;
        const hasMaxPurchase = !hasTieredPricing && Math.random() < 0.1;
        const maxPurchase = hasMaxPurchase ? (randomPick([3, 5, 10, 20, 50]) as number) : undefined;

        // Packaging / reference price (~15% of products)
        const packaging = Math.random() < PACKAGING_SHARE ? generatePackaging() : undefined;

        return {
            imageCount,
            imageDescriptions,
            isVariant: false, // Set for exactly share × products in assignVariantProducts()
            variantConfigs: undefined,
            properties: [],
            manufacturerName: undefined,
            reviewCount,
            hasSalesPrice,
            salePercentage: hasSalesPrice ? randomPick([0.1, 0.15, 0.2, 0.25, 0.3]) : undefined,
            hasTieredPricing,
            isTopseller,
            isNew,
            isShippingFree,
            weight: randomDecimal(0.1, 25.0),
            width: randomInRange(50, 1500),
            height: randomInRange(20, 1200),
            length: randomInRange(50, 2000),
            ean: generateEan13(productId),
            manufacturerNumber: `MPN-${createShortHash(productId + "-mpn", 8).toUpperCase()}`,
            ...(minPurchase && { minPurchase, purchaseSteps: minPurchase }),
            ...(maxPurchase && { maxPurchase }),
            ...(packaging && { packaging }),
            customFields: generateCustomFields(productId, isTopseller),
        };
    }
}

/**
 * Pick a packaging option and resolve its unit so the blueprint is self-contained.
 */
function generatePackaging(): ProductPackaging {
    const option = randomPick([...PACKAGING_OPTIONS]);
    const unit = findPackagingUnit(option.unitShortCode);
    return {
        unitShortCode: option.unitShortCode,
        unitName: unit?.name ?? option.unitShortCode,
        purchaseUnit: option.purchaseUnit,
        referenceUnit: option.referenceUnit,
        packUnit: option.packUnit,
        packUnitPlural: option.packUnitPlural,
    };
}

/**
 * Values for the `catalog_generator` custom field set.
 * Topsellers are always featured; the rest with a small chance.
 */
function generateCustomFields(productId: string, isTopseller: boolean): ProductCustomFieldValues {
    const currentYear = new Date().getFullYear();
    return {
        cg_featured: isTopseller || Math.random() < 0.1,
        cg_launch_year: currentYear - randomInRange(0, 7),
        cg_internal_note: `Demo batch ${createShortHash(productId + "-batch", 4).toUpperCase()}`,
    };
}
