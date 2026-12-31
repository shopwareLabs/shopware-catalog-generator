/**
 * Order Processor - uploads the demo orders planned in the blueprint (`blueprint.orders`).
 *
 * An order is written once and never sent again: a second write would lower the stock twice,
 * and Shopware rejects a sync that sets the state of an existing order.
 */

import type { ShopwareFilter } from "../shopware/api-helpers.js";
import type { BlueprintOrder } from "../types/index.js";
import type {
    PostProcessor,
    PostProcessorCleanupResult,
    PostProcessorContext,
    PostProcessorResult,
} from "./index.js";
import type { LoadedOrderReferences } from "./order-references.js";

import { ORDER_TAGS } from "../fixtures/order-data.js";
import { searchAllByEqualsAny, searchAllByFilter } from "../shopware/api-helpers.js";
import { deleteOrders } from "../shopware/order-deletion.js";
import { chunkArray, ConcurrencyLimiter, logger, ORDER_NUMBER_PREFIX } from "../utils/index.js";
import { deleteUnusedDemoTags } from "./demo-tags.js";
import { buildOrderPayload } from "./order-payload.js";
import { hasAllReferences, loadOrderReferences, referencesForOrder } from "./order-references.js";
import { errorMessage, syncInChunks } from "./processor-utils.js";

/** Parallel state transitions, one request per customer */
const TRANSITION_CONCURRENCY = 5;
const LOOKUP_CHUNK_SIZE = 100;

interface OrderUpload {
    created: number;
    /** Orders whose customer or products are not in the shop */
    unavailable: number;
    /** Written orders that still have to be completed */
    toComplete: string[];
    errors: string[];
}

interface InProgressOrder {
    id: string;
    deliveries?: Array<{ id: string }> | null;
    transactions?: Array<{ id: string }> | null;
}

class OrderProcessorImpl implements PostProcessor {
    readonly name = "orders";
    readonly description = "Upload demo orders of the last 12 months";
    readonly dependsOn: string[] = ["customers", "variants", "promotions"];

    async process(context: PostProcessorContext): Promise<PostProcessorResult> {
        const result: PostProcessorResult = {
            name: this.name,
            processed: 0,
            skipped: 0,
            errors: [],
            durationMs: 0,
        };
        if (!context.api) {
            result.errors.push("API helpers not available");
            return result;
        }
        const orders = context.blueprint.orders;
        if (!orders) {
            logger.info("    ⊘ No demo orders planned", { cli: true });
            return result;
        }

        try {
            await this.uploadPlan(context, orders, result);
        } catch (error) {
            result.errors.push(`Order upload failed: ${errorMessage(error)}`);
        }
        return result;
    }

    private async uploadPlan(
        context: PostProcessorContext,
        orders: BlueprintOrder[],
        result: PostProcessorResult
    ): Promise<void> {
        // First, so the stock of the old orders is back before new ones take it
        result.errors.push(...(await deleteUnplannedOrders(context, orders)));

        const existingIds = await findExistingIds(context, orders);
        const existing = orders.filter((order) => existingIds.has(order.id));
        const missing = orders.filter((order) => !existingIds.has(order.id));
        if (existing.length > 0) {
            logger.info(`    ⊘ ${existing.length} demo orders already exist`, { cli: true });
        }

        const interrupted = await findInterruptedOrders(context, existing);
        const upload = await uploadOrders(context, missing);
        result.processed = upload.created;
        result.skipped = existing.length + upload.unavailable;
        result.errors.push(...upload.errors);
        result.errors.push(
            ...(await completeOrders(context, [...interrupted, ...upload.toComplete]))
        );
    }

    async cleanup(context: PostProcessorContext): Promise<PostProcessorCleanupResult> {
        const result: PostProcessorCleanupResult = {
            name: this.name,
            deleted: 0,
            errors: [],
            durationMs: 0,
        };
        if (!context.api) {
            result.errors.push("API helpers not available - cannot perform cleanup");
            return result;
        }

        try {
            await this.deleteOwnData(context, result);
        } catch (error) {
            result.errors.push(`Order cleanup failed: ${errorMessage(error)}`);
        }
        return result;
    }

    private async deleteOwnData(
        context: PostProcessorContext,
        result: PostProcessorCleanupResult
    ): Promise<void> {
        const { dryRun } = context.options;
        const planned = context.blueprint.orders ?? [];
        const plannedIds = planned.map((order) => order.id);

        const ids = await findOwnOrderIds(context, plannedIds);
        const orders = await deleteOrders(context.api, ids, { dryRun });
        result.deleted = orders.deleted;
        result.errors.push(...orders.errors);

        // Orders that could not be deleted still use their tags
        const kept = new Set(
            orders.deleted < ids.length ? await findOwnOrderIds(context, plannedIds) : []
        );
        const tags = await deleteUnusedDemoTags(
            context,
            [...ORDER_TAGS, ...planned.flatMap((order) => order.tags ?? [])],
            { entity: "order", ids: ids.filter((id) => !kept.has(id)) }
        );
        result.deleted += tags;
        const action = dryRun ? "[DRY RUN] Would delete" : "✓ Deleted";
        logger.info(`    ${action} ${orders.deleted} demo orders and ${tags} tags`, { cli: true });
    }
}

/**
 * Orders we created in this SalesChannel. The number has no store name in it, so the SalesChannel
 * is always part of the filter. `plannedIds` also finds orders whose number was edited.
 */
async function findOwnOrderIds(
    context: PostProcessorContext,
    plannedIds: string[] = []
): Promise<string[]> {
    const ours: ShopwareFilter[] = [
        { type: "prefix", field: "orderNumber", value: ORDER_NUMBER_PREFIX },
        ...(plannedIds.length > 0
            ? [{ type: "equalsAny" as const, field: "id", value: plannedIds }]
            : []),
    ];
    const orders = await searchAllByFilter<{ id: string }>(
        context,
        "order",
        [
            { type: "equals", field: "salesChannelId", value: context.salesChannelId },
            { type: "multi", operator: "or", queries: ours },
        ],
        { includes: { order: ["id"] }, sort: [{ field: "id", order: "ASC" }] }
    );
    return orders.map((order) => order.id);
}

/** Delete our orders that a changed plan no longer has. Returns the errors. */
async function deleteUnplannedOrders(
    context: PostProcessorContext,
    planned: readonly BlueprintOrder[]
): Promise<string[]> {
    const plannedIds = new Set(planned.map((order) => order.id));
    const stale = (await findOwnOrderIds(context)).filter((id) => !plannedIds.has(id));
    if (stale.length === 0) return [];

    const { dryRun } = context.options;
    const { deleted, errors } = await deleteOrders(context.api, stale, { dryRun });
    const action = dryRun ? "[DRY RUN] Would delete" : "✓ Deleted";
    logger.info(`    ${action} ${deleted} demo orders that are no longer planned`, { cli: true });
    return errors;
}

async function findExistingIds(
    context: PostProcessorContext,
    orders: readonly BlueprintOrder[]
): Promise<Set<string>> {
    const rows = await searchAllByEqualsAny<{ id: string }>(
        context,
        "order",
        "id",
        orders.map((order) => order.id),
        { includes: { order: ["id"] } }
    );
    return new Set(rows.map((row) => row.id));
}

async function uploadOrders(
    context: PostProcessorContext,
    missing: readonly BlueprintOrder[]
): Promise<OrderUpload> {
    if (missing.length === 0) return { created: 0, unavailable: 0, toComplete: [], errors: [] };

    const references = await loadOrderReferences(context, missing);
    const orders = missing.filter((order) => hasAllReferences(order, references));
    const unavailable = missing.length - orders.length;
    if (unavailable > 0) {
        logger.warn(
            `    ⚠ Skipped ${unavailable} demo orders: their customer or a product is not in this SalesChannel`,
            { cli: true }
        );
    }
    if (context.options.dryRun) {
        logger.info(`    [DRY RUN] Would create ${orders.length} demo orders`, { cli: true });
        return { created: 0, unavailable, toComplete: [], errors: [] };
    }

    const completeLater = firstCompletedPerCustomer(orders, references);
    const now = new Date();
    const rows = orders.map((order) =>
        buildOrderPayload(order, {
            references: referencesForOrder(order, references),
            shopware: context.shopware,
            now,
            completeByTransition: completeLater.has(order.id),
        })
    );
    const sync = await syncInChunks(context, "create-demo-orders", "order", "upsert", rows, {
        skipFlows: true,
    });
    logger.info(`    ✓ Created ${sync.written} demo orders`, { cli: true });

    const failed = new Set(sync.failedRows.map((row) => row.id));
    const toComplete = [...completeLater].filter((id) => !failed.has(id));
    return { created: sync.written, unavailable, toComplete, errors: sync.errors };
}

/**
 * One transition makes Shopware count all completed orders of the customer, so one per customer
 * is enough. It has to be a new order, because the orders that exist are not written again.
 */
function firstCompletedPerCustomer(
    orders: readonly BlueprintOrder[],
    { shared }: LoadedOrderReferences
): Set<string> {
    const firstByCustomer = new Map<string, string>();
    for (const order of orders) {
        const customerId = shared.findBuyer(order.customer)?.id;
        if (order.state !== "completed" || !customerId || firstByCustomer.has(customerId)) continue;
        firstByCustomer.set(customerId, order.id);
    }
    return new Set(firstByCustomer.values());
}

/**
 * Orders an interrupted run inserted as "in progress" but did not complete. An order a user has
 * worked on is left alone: every state change (also of its delivery or payment) writes a history
 * row, and every edit sets `updatedAt`. A fresh insert has neither.
 */
async function findInterruptedOrders(
    context: PostProcessorContext,
    existing: readonly BlueprintOrder[]
): Promise<string[]> {
    const completed = existing.filter((order) => order.state === "completed");
    const interrupted: string[] = [];
    for (const chunk of chunkArray(completed, LOOKUP_CHUNK_SIZE)) {
        const candidates = await searchAllByFilter<InProgressOrder>(
            context,
            "order",
            [
                { type: "equalsAny", field: "id", value: chunk.map((order) => order.id) },
                {
                    type: "equals",
                    field: "stateMachineState.technicalName",
                    value: "in_progress",
                },
                { type: "equals", field: "updatedAt", value: null },
            ],
            { associations: { deliveries: {}, transactions: {} } }
        );
        interrupted.push(...(await withoutStateHistory(context, candidates)));
    }
    return interrupted;
}

async function withoutStateHistory(
    context: PostProcessorContext,
    orders: readonly InProgressOrder[]
): Promise<string[]> {
    const idsOf = ({ id, deliveries, transactions }: InProgressOrder): string[] => [
        id,
        ...[...(deliveries ?? []), ...(transactions ?? [])].map((row) => row.id),
    ];
    const history = await searchAllByEqualsAny<{ referencedId: string }>(
        context,
        "state-machine-history",
        "referencedId",
        orders.flatMap(idsOf),
        { sort: [{ field: "id", order: "ASC" }] }
    );
    const changed = new Set(history.map((row) => row.referencedId));
    return orders
        .filter((order) => !idsOf(order).some((id) => changed.has(id)))
        .map((order) => order.id);
}

/** Complete orders without mails and flows. Returns one error for all failed ones. */
async function completeOrders(context: PostProcessorContext, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    if (context.options.dryRun) {
        logger.info(`    [DRY RUN] Would complete ${ids.length} demo orders`, { cli: true });
        return [];
    }

    const failures: string[] = [];
    await new ConcurrencyLimiter(TRANSITION_CONCURRENCY).all(
        ids.map((id) => async () => {
            try {
                await context.api.post(
                    `_action/order/${id}/state/complete`,
                    { sendMail: false },
                    { skipFlows: true }
                );
            } catch (error) {
                failures.push(errorMessage(error));
            }
        })
    );
    logger.info(`    ✓ Completed ${ids.length - failures.length} demo orders`, { cli: true });
    if (failures.length === 0) return [];
    return [
        `${failures.length} of ${ids.length} demo orders not completed, the next run tries again: ${failures[0]}`,
    ];
}

export const OrderProcessor = new OrderProcessorImpl();
