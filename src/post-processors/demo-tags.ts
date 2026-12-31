/**
 * Tags of the demo customers and demo orders.
 *
 * Tags are shared by the whole shop, and `tag` has no field to mark a row as ours. A tag we
 * create therefore gets an ID derived from its name, and only tags with such an ID are deleted.
 */

import type { ShopwareFilter } from "../shopware/api-helpers.js";
import type { PostProcessorContext } from "./index.js";

import { searchAllByFilter } from "../shopware/api-helpers.js";
import { deterministicUUID, logger } from "../utils/index.js";
import { syncInChunks } from "./processor-utils.js";

/** Every association of Shopware's `TagDefinition` (the same on 6.6 and trunk) */
const TAG_ASSOCIATIONS = [
    "products",
    "media",
    "categories",
    "customers",
    "orders",
    "shippingMethods",
    "newsletterRecipients",
    "landingPages",
    "rules",
] as const;

/** Rows a cleanup deletes. A tag that only they use counts as unused, also in a dry run. */
export interface LeavingTagUsers {
    entity: "customer" | "order";
    ids: string[];
}

interface TagRow {
    id: string;
    name: string;
}

/** ID of a tag we create, the same in every shop and store */
export function demoTagId(name: string): string {
    return deterministicUUID(`demo-tag:${name}`);
}

/**
 * IDs of the tags by the given names. An existing tag with the same name is reused, a missing
 * one is created with `demoTagId`. Throws when Shopware rejects the new tags.
 */
export async function ensureDemoTags(
    context: PostProcessorContext,
    names: readonly string[]
): Promise<Map<string, string>> {
    const wanted = [...new Set(names)];
    if (wanted.length === 0) return new Map();

    const existing = await findTags(context, [
        {
            type: "multi",
            operator: "or",
            queries: [
                { type: "equalsAny", field: "name", value: wanted },
                { type: "equalsAny", field: "id", value: wanted.map(demoTagId) },
            ],
        },
    ]);
    // Shopware compares names without case, so does the lookup
    const idByName = new Map(existing.map((tag) => [tag.name.toLowerCase(), tag.id]));
    const existingIds = new Set(existing.map((tag) => tag.id));

    const missing = wanted.filter(
        (name) => !idByName.has(name.toLowerCase()) && !existingIds.has(demoTagId(name))
    );
    const created = await syncInChunks(
        context,
        "create-demo-tags",
        "tag",
        "upsert",
        missing.map((name) => ({ id: demoTagId(name), name }))
    );
    if (created.errors.length > 0) throw new Error(created.errors.join("; "));

    return new Map(
        wanted.map((name) => [name, idByName.get(name.toLowerCase()) ?? demoTagId(name)])
    );
}

/**
 * Delete the tags we created that nothing uses any more, except the rows in `leaving`.
 * Returns the number of deleted tags, in a dry run the number that would be deleted.
 */
export async function deleteUnusedDemoTags(
    context: PostProcessorContext,
    names: readonly string[],
    leaving: LeavingTagUsers
): Promise<number> {
    const ids = [...new Set(names)].map(demoTagId);
    if (ids.length === 0) return 0;

    const leavingAssociation = leaving.entity === "customer" ? "customers" : "orders";
    const candidates = await findTags(context, [
        { type: "equalsAny", field: "id", value: ids },
        ...TAG_ASSOCIATIONS.filter((name) => name !== leavingAssociation).map(
            (name): ShopwareFilter => ({ type: "equals", field: `${name}.id`, value: null })
        ),
    ]);

    const unused: TagRow[] = [];
    for (const tag of candidates) {
        if (!(await isUsedByOthers(context, tag.id, leaving))) unused.push(tag);
    }
    if (unused.length === 0) return 0;
    if (context.options.dryRun) return unused.length;

    await context.api.deleteEntities(
        "tag",
        unused.map((tag) => tag.id)
    );
    logger.info(`    ✓ Deleted ${unused.length} unused demo tags`, { cli: true });
    return unused.length;
}

async function findTags(
    context: PostProcessorContext,
    filter: ShopwareFilter[]
): Promise<TagRow[]> {
    return searchAllByFilter<TagRow>(context, "tag", filter, {
        includes: { tag: ["id", "name"] },
        sort: [{ field: "id", order: "ASC" }],
    });
}

/** True if a customer (or order) that stays has the tag */
async function isUsedByOthers(
    context: PostProcessorContext,
    tagId: string,
    leaving: LeavingTagUsers
): Promise<boolean> {
    const users = await context.api.searchEntities<{ id: string }>(
        leaving.entity,
        [{ type: "equals", field: "tags.id", value: tagId }, ...excludeIds(leaving.ids)],
        { limit: 1, includes: { [leaving.entity]: ["id"] } }
    );
    return users.length > 0;
}

/** Filter for rows that are not in `ids` (none for an empty list) */
export function excludeIds(ids: string[]): ShopwareFilter[] {
    if (ids.length === 0) return [];
    return [
        { type: "not", operator: "and", queries: [{ type: "equalsAny", field: "id", value: ids }] },
    ];
}
