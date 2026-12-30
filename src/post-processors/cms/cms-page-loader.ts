/**
 * Read one CMS page of a store from Shopware (sections > blocks > slots), shared by the
 * homepage processor (rewrites its text slots) and the translations processor.
 */

import type { CmsPageStructure } from "../../shopware/index.js";
import type { PostProcessorContext } from "../index.js";

import { toStoreScopedName } from "../../utils/index.js";

interface CmsPageRow {
    sections?: Array<{
        position: number;
        blocks?: Array<{
            position: number;
            slots?: Array<{ id: string; slot: string; config?: Record<string, unknown> | null }>;
        }>;
    }>;
}

const CMS_PAGE_ASSOCIATIONS = {
    sections: { associations: { blocks: { associations: { slots: {} } } } },
};

/** Read one CMS page of this store (sections > blocks > slots) by its fixture name */
export async function loadCmsPage(
    context: PostProcessorContext,
    pageName: string
): Promise<CmsPageStructure | null> {
    const rows = await context.api.searchEntities<CmsPageRow>(
        "cms-page",
        [
            {
                type: "equals",
                field: "name",
                value: toStoreScopedName(pageName, context.salesChannelName),
            },
        ],
        { limit: 1, associations: CMS_PAGE_ASSOCIATIONS }
    );
    const row = rows[0];
    if (!row) return null;
    return {
        pageName,
        sections: (row.sections ?? []).map((section) => ({
            position: section.position,
            blocks: (section.blocks ?? []).map((block) => ({
                position: block.position,
                slots: block.slots ?? [],
            })),
        })),
    };
}

/** Slot key "<section>.<block>.<slot>", as used by buildHomeSlotTexts and cms-blueprint.json */
export function cmsSlotKey(sectionPosition: number, blockPosition: number, slot: string): string {
    return `${sectionPosition}.${blockPosition}.${slot}`;
}
