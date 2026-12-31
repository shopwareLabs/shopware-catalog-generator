import { describe, expect, test } from "bun:test";

import {
    deleteUnusedDemoTags,
    demoTagId,
    ensureDemoTags,
} from "../../../src/post-processors/demo-tags.js";
import { createTestContext } from "../../helpers/post-processor-context.js";

const NOBODY = { entity: "customer" as const, ids: [] };

describe("ensureDemoTags", () => {
    test("reuses tags with the same name and creates the others with our ID", async () => {
        const { context, mockApi } = createTestContext();
        mockApi.mockSearchResponse("tag", [{ id: "shop-tag", name: "vip" }]);

        const tags = await ensureDemoTags(context, ["VIP", "Wholesale", "VIP"]);

        expect([...tags]).toEqual([
            ["VIP", "shop-tag"],
            ["Wholesale", demoTagId("Wholesale")],
        ]);
        expect(mockApi.getCallsByEndpoint("_action/sync")[0]?.body).toEqual({
            "create-demo-tags": {
                entity: "tag",
                action: "upsert",
                payload: [{ id: demoTagId("Wholesale"), name: "Wholesale" }],
            },
        });
    });

    test("does not rename our tag back after somebody renamed it", async () => {
        const { context, mockApi } = createTestContext();
        mockApi.mockSearchResponse("tag", [{ id: demoTagId("VIP"), name: "Top customer" }]);

        const tags = await ensureDemoTags(context, ["VIP"]);

        expect(tags.get("VIP")).toBe(demoTagId("VIP"));
        expect(mockApi.getCallsByEndpoint("_action/sync")).toHaveLength(0);
    });

    test("sends nothing without names", async () => {
        const { context, mockApi } = createTestContext();

        expect((await ensureDemoTags(context, [])).size).toBe(0);
        expect(mockApi.getCalls()).toHaveLength(0);
    });

    test("throws when Shopware rejects the tags", async () => {
        const { context, mockApi } = createTestContext();
        mockApi.mockPostFailure("_action/sync", new Error("no permission"));

        await expect(ensureDemoTags(context, ["VIP"])).rejects.toThrow("no permission");
    });
});

describe("deleteUnusedDemoTags", () => {
    test("only asks for tags with our IDs that no other association uses", async () => {
        const { context, mockApi } = createTestContext();

        await deleteUnusedDemoTags(context, ["VIP"], { entity: "order", ids: ["o1"] });

        const body = mockApi.getCallsByEndpoint("search/tag")[0]?.body;
        expect(body).toMatchObject({
            _filters: [
                { type: "equalsAny", field: "id", value: [demoTagId("VIP")] },
                ...[
                    "products",
                    "media",
                    "categories",
                    "customers",
                    "shippingMethods",
                    "newsletterRecipients",
                    "landingPages",
                    "rules",
                ].map((name) => ({ type: "equals", field: `${name}.id`, value: null })),
            ],
        });
    });

    test("deletes a tag nobody else has and keeps one a staying customer has", async () => {
        const { context, mockApi } = createTestContext();
        mockApi.mockSearchResponse("tag", [
            { id: demoTagId("VIP"), name: "VIP" },
            { id: demoTagId("Wholesale"), name: "Wholesale" },
        ]);
        mockApi.mockSearchResponseSequence("customer", [[{ id: "real-customer" }], []]);

        const deleted = await deleteUnusedDemoTags(context, ["VIP", "Wholesale"], NOBODY);

        expect(deleted).toBe(1);
        expect(mockApi.getCallsByEndpoint("_action/sync")[0]?.body).toMatchObject({
            "delete-tag": { payload: [{ id: demoTagId("Wholesale") }] },
        });
    });

    test("leaves the rows of this cleanup out of the usage check, and only counts in a dry run", async () => {
        const { context, mockApi } = createTestContext({ dryRun: true });
        mockApi.mockSearchResponse("tag", [{ id: demoTagId("VIP"), name: "VIP" }]);

        const leaving = { entity: "customer" as const, ids: ["c1"] };
        expect(await deleteUnusedDemoTags(context, ["VIP"], leaving)).toBe(1);

        expect(mockApi.getCallsByEndpoint("_action/sync")).toHaveLength(0);
        expect(mockApi.getCallsByEndpoint("search/customer")[0]?.body).toMatchObject({
            _filters: [
                { field: "tags.id", value: demoTagId("VIP") },
                { type: "not", queries: [{ type: "equalsAny", field: "id", value: ["c1"] }] },
            ],
        });
    });
});
