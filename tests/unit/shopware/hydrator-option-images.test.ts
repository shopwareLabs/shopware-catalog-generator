/** Unit tests for ShopwareHydrator.findOptionIdsWithImage. */

import { describe, expect, mock, test } from "bun:test";

import { ShopwareHydrator } from "../../../src/shopware/hydrator.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

describe("ShopwareHydrator.findOptionIdsWithImage", () => {
    test("returns the options whose image has a file", async () => {
        const bodies: unknown[] = [];
        const client = createMockAdminClientWithInvoke(async (_operation, params) => {
            bodies.push(params.body);
            return { data: { data: [{ id: "opt-1" }] } };
        });

        const ids = await new ShopwareHydrator(client).findOptionIdsWithImage(["opt-1", "opt-2"]);

        expect([...ids]).toEqual(["opt-1"]);
        expect(bodies).toEqual([
            {
                filter: [
                    { type: "equalsAny", field: "id", value: "opt-1|opt-2" },
                    {
                        type: "not",
                        operator: "and",
                        queries: [{ type: "equals", field: "media.fileName", value: null }],
                    },
                ],
                limit: 2,
            },
        ]);
    });

    test("asks nothing without options", async () => {
        const invoke = mock(async () => ({ data: { data: [] } }));
        const hydrator = new ShopwareHydrator(createMockAdminClientWithInvoke(invoke));

        expect((await hydrator.findOptionIdsWithImage([])).size).toBe(0);
        expect(invoke).not.toHaveBeenCalled();
    });
});
