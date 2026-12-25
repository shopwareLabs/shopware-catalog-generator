/** Unit tests for ShopwareHydrator.hydrateEnvWithPropertyGroups: failed syncs. */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { PropertyGroup } from "../../../src/types/index.js";

import { ShopwareHydrator } from "../../../src/shopware/hydrator.js";
import { logger } from "../../../src/utils/index.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

const COLOR: PropertyGroup = {
    id: "pg-color",
    name: "Color",
    description: "",
    displayType: "color",
    filterable: false,
    options: [{ id: "opt-teal", name: "Teal", colorHexCode: "#008080" }],
};

const SAVED_COLOR = {
    id: "pg-color",
    name: "Color",
    displayType: "color",
    filterable: false,
    options: [{ id: "opt-teal", name: "Teal", colorHexCode: "#008080" }],
};

/** Shop whose sync fails and that then lists `afterSync` (an error: the search fails too) */
function failingShop(afterSync: unknown[] | Error): ShopwareHydrator {
    let synced = false;
    return new ShopwareHydrator(
        createMockAdminClientWithInvoke(async (operation) => {
            if (operation.includes("_action/sync")) {
                synced = true;
                throw new Error("Allowed memory size exhausted");
            }
            if (!synced) return { data: { data: [] } };
            if (afterSync instanceof Error) throw afterSync;
            return { data: { data: afterSync } };
        })
    );
}

beforeEach(() => logger.setMcpMode(true));
afterEach(() => logger.setMcpMode(false));

describe("ShopwareHydrator.hydrateEnvWithPropertyGroups with a failed sync", () => {
    test("continues when Shopware saved the groups before it failed", async () => {
        const groups = await failingShop([SAVED_COLOR]).hydrateEnvWithPropertyGroups([COLOR]);

        expect(groups.map((g) => g.id)).toEqual(["pg-color"]);
    });

    const notSaved: Array<[string, unknown[] | Error]> = [
        ["the group is missing", []],
        ["an option is missing", [{ ...SAVED_COLOR, options: [] }]],
        [
            "a colour was not updated",
            [{ ...SAVED_COLOR, options: [{ id: "opt-teal", name: "Teal", colorHexCode: null }] }],
        ],
        ["the filter setting was not updated", [{ ...SAVED_COLOR, filterable: true }]],
        ["the display type was not updated", [{ ...SAVED_COLOR, displayType: "text" }]],
        ["the groups cannot be read back", new Error("search failed")],
    ];
    test.each(notSaved)("throws when %s", async (_reason, afterSync) => {
        const run = failingShop(afterSync).hydrateEnvWithPropertyGroups([COLOR]);

        await expect(run).rejects.toThrow("Property groups could not be saved: Color");
    });
});
