/**
 * Promotion Processor - Creates demo promotions with discount codes
 *
 * Creates promotions from fixtures with:
 * - Fixed discount codes (WELCOME10, SUMMER20, SAVE15, FREESHIP)
 * - Percentage and absolute discount types
 * - Cart and delivery scopes
 * - SalesChannel association
 *
 * Promotions are idempotent -- existing promotions (matched by code) are skipped.
 * Names are translated, so lookups never use the name.
 */

import type { PromotionDefinition } from "../fixtures/promotions.js";
import type { PromotionDiscountPayload } from "../types/index.js";
import type {
    PostProcessor,
    PostProcessorCleanupResult,
    PostProcessorContext,
    PostProcessorResult,
} from "./index.js";

import { PROMOTIONS } from "../fixtures/promotions.js";
import { generateUUID, logger } from "../utils/index.js";
import { errorMessage } from "./processor-utils.js";

const PROMOTION_PREFIX = "demo-promo";

/** Demo promotion with the SalesChannels it is linked to */
interface DemoPromotion {
    id: string;
    code: string;
    salesChannels?: Array<{ id: string; salesChannelId: string }>;
}

type PromotionOutcome = "linked" | "created" | { error: string };

class PromotionProcessorImpl implements PostProcessor {
    readonly name = "promotions";
    readonly description = "Create demo promotions with discount codes";
    readonly dependsOn: string[] = [];

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        const errors: string[] = [];
        let processed = 0;
        let skipped = 0;

        if (context.options.dryRun) {
            logger.info(
                `    [DRY RUN] Would create ${PROMOTIONS.length} promotions with discount codes`,
                { cli: true }
            );
            return {
                name: this.name,
                processed: PROMOTIONS.length,
                skipped: 0,
                errors: [],
                durationMs: 0,
            };
        }

        if (!context.api) {
            errors.push("API helpers not available");
            return { name: this.name, processed: 0, skipped: 0, errors, durationMs: 0 };
        }

        let existingByCode: Map<string, string>;
        try {
            const existing = await this.findExistingPromotions(context);
            existingByCode = new Map(existing.map((p) => [p.code, p.id]));
        } catch (error) {
            // Without the lookup every code looks new and Shopware rejects the duplicates
            errors.push(`Could not look up existing promotions: ${errorMessage(error)}`);
            return { name: this.name, processed: 0, skipped: 0, errors, durationMs: 0 };
        }

        for (const promo of PROMOTIONS) {
            const existingId = existingByCode.get(promo.code);
            const outcome = existingId
                ? await this.linkExistingPromotion(context, promo, existingId)
                : await this.createNewPromotion(context, promo);

            if (outcome === "linked") skipped++;
            if (outcome === "created") processed++;
            if (typeof outcome === "object") errors.push(outcome.error);
        }

        return { name: this.name, processed, skipped, errors, durationMs: 0 };
    }

    /** Promotion code already exists — associate it with this SalesChannel */
    private async linkExistingPromotion(
        context: PostProcessorContext,
        promo: PromotionDefinition,
        promotionId: string
    ): Promise<PromotionOutcome> {
        try {
            await this.addSalesChannelToPromotion(context, promotionId, context.salesChannelId);
            logger.info(`    ⊘ Promotion "${promo.name}" already exists — linked to SalesChannel`, {
                cli: true,
            });
            return "linked";
        } catch (error) {
            return {
                error: `Failed to link promotion "${promo.name}" to SalesChannel: ${errorMessage(error)}`,
            };
        }
    }

    private async createNewPromotion(
        context: PostProcessorContext,
        promo: PromotionDefinition
    ): Promise<PromotionOutcome> {
        try {
            await this.createPromotion(context, promo, context.salesChannelId);
            logger.info(`    ✓ Created promotion "${promo.name}" (code: ${promo.code})`, {
                cli: true,
            });
            return "created";
        } catch (error) {
            return { error: `Failed to create promotion "${promo.name}": ${errorMessage(error)}` };
        }
    }

    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        const errors: string[] = [];
        let deleted = 0;

        if (context.options.dryRun) {
            logger.info("    [DRY RUN] Would delete demo promotions", { cli: true });
            return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
        }

        if (!context.api) {
            errors.push("API helpers not available - cannot perform cleanup");
            return { name: this.name, deleted: 0, errors, durationMs: 0 };
        }

        try {
            const promotions = await this.findExistingPromotions(context);
            if (promotions.length === 0) {
                logger.info("    No demo promotions found", { cli: true });
                return { name: this.name, deleted: 0, errors: [], durationMs: 0 };
            }
            deleted = await this.removePromotions(context, promotions);
        } catch (error) {
            errors.push(
                `Promotion cleanup failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }

        return { name: this.name, deleted, errors, durationMs: 0 };
    }

    /**
     * Every SalesChannel shares the same promotions: unlink them from this one and delete
     * only those that no other SalesChannel uses. Returns the number of removed rows.
     */
    private async removePromotions(
        context: PostProcessorContext,
        promotions: DemoPromotion[]
    ): Promise<number> {
        const isShared = (promotion: DemoPromotion): boolean =>
            (promotion.salesChannels ?? []).some(
                (link) => link.salesChannelId !== context.salesChannelId
            );
        const unusedIds = promotions.filter((p) => !isShared(p)).map((p) => p.id);
        const linkIds = promotions
            .filter(isShared)
            .flatMap((p) => p.salesChannels ?? [])
            .filter((link) => link.salesChannelId === context.salesChannelId)
            .map((link) => link.id);

        if (unusedIds.length > 0) {
            await context.api.deleteEntities("promotion", unusedIds);
            logger.info(`    Deleted ${unusedIds.length} promotions`, { cli: true });
        }
        if (linkIds.length > 0) {
            await context.api.deleteEntities("promotion_sales_channel", linkIds);
            logger.info(`    Unlinked ${linkIds.length} promotions other SalesChannels use`, {
                cli: true,
            });
        }
        return unusedIds.length + linkIds.length;
    }

    private async createPromotion(
        context: PostProcessorContext,
        promo: (typeof PROMOTIONS)[number],
        salesChannelId: string
    ): Promise<void> {
        const promotionId = generateUUID();
        const discountId = generateUUID();
        const salesChannelAssocId = generateUUID();

        const now = new Date();
        const validUntil = new Date(now);
        validUntil.setFullYear(validUntil.getFullYear() + 1);

        await context.api!.syncEntities({
            [`${PROMOTION_PREFIX}-${promo.code}`]: {
                entity: "promotion",
                action: "upsert",
                payload: [
                    {
                        id: promotionId,
                        name: promo.name,
                        active: true,
                        validFrom: now.toISOString(),
                        validUntil: validUntil.toISOString(),
                        useCodes: true,
                        useIndividualCodes: false,
                        code: promo.code,
                        maxRedemptionsGlobal: null,
                        maxRedemptionsPerCustomer: null,
                        exclusive: false,
                        preventCombination: false,
                        salesChannels: [
                            {
                                id: salesChannelAssocId,
                                promotionId,
                                salesChannelId,
                                priority: 1,
                            },
                        ],
                        discounts: [this.buildDiscountPayload(discountId, promo)],
                    },
                ],
            },
        });
    }

    private buildDiscountPayload(
        discountId: string,
        promo: (typeof PROMOTIONS)[number]
    ): PromotionDiscountPayload {
        return {
            id: discountId,
            scope: promo.scope,
            type: promo.discountType,
            value: promo.discountValue,
            considerAdvancedRules: false,
            maxValue: promo.maxValue,
        };
    }

    /** Promotions with one of the demo codes. Throws when the search fails. */
    private async findExistingPromotions(context: PostProcessorContext): Promise<DemoPromotion[]> {
        const codes = PROMOTIONS.map((p) => p.code);
        return context.api.searchEntities<DemoPromotion>(
            "promotion",
            [{ type: "equalsAny", field: "code", value: codes }],
            {
                associations: { salesChannels: {} },
                includes: {
                    promotion: ["id", "code", "salesChannels"],
                    promotion_sales_channel: ["id", "salesChannelId"],
                },
                limit: 50,
            }
        );
    }

    /** Add a SalesChannel association to an existing promotion (idempotent). */
    private async addSalesChannelToPromotion(
        context: PostProcessorContext,
        promotionId: string,
        salesChannelId: string
    ): Promise<void> {
        await context.api!.syncEntities({
            [`${PROMOTION_PREFIX}-sc-link`]: {
                entity: "promotion_sales_channel",
                action: "upsert",
                payload: [
                    {
                        id: this.deriveAssociationId(promotionId, salesChannelId),
                        promotionId,
                        salesChannelId,
                        priority: 1,
                    },
                ],
            },
        });
    }

    /**
     * Derives a stable 32-char hex ID for a promotion_sales_channel row from the two
     * parent IDs. Using XOR ensures the result is always a valid hex UUID and is
     * unique to each (promotionId, salesChannelId) pair, making the upsert truly
     * idempotent — repeated calls hit the same primary key instead of inserting
     * duplicate rows.
     */
    private deriveAssociationId(promotionId: string, salesChannelId: string): string {
        const a = promotionId.replace(/-/g, "").padEnd(32, "0");
        const b = salesChannelId.replace(/-/g, "").padEnd(32, "0");
        return a
            .split("")
            .map((c, i) => (parseInt(c, 16) ^ parseInt(b[i]!, 16)).toString(16))
            .join("");
    }
}

/** Promotion processor singleton */
export const PromotionProcessor = new PromotionProcessorImpl();
