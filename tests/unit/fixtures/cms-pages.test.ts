import { describe, expect, test } from "bun:test";

import type { CmsPageFixture } from "../../../src/fixtures/types.js";

import * as CMS_PAGES from "../../../src/fixtures/cms/index.js";

const PAGES: Array<[string, CmsPageFixture]> = Object.entries(CMS_PAGES);

describe("CMS page fixtures", () => {
    test("exports pages to check", () => {
        expect(PAGES.length).toBeGreaterThan(5);
    });

    // Shopware 6.5 wraps an aligned image in a div that collapses to zero width when the
    // image uses "cover", so the image disappears. 6.6+ ignores the alignment for cover.
    test.each(PAGES)("%s has no cover image with a vertical alignment", (_name, page) => {
        const coverWithAlignment = page.sections
            .flatMap((section) => section.blocks)
            .flatMap((block) => block.slots.map((slot) => ({ block: block.type, slot })))
            .filter(
                ({ slot }) =>
                    slot.config.displayMode?.value === "cover" &&
                    Boolean(slot.config.verticalAlign?.value)
            )
            .map(({ block, slot }) => `${block}/${slot.slot}`);

        expect(coverWithAlignment).toEqual([]);
    });
});
