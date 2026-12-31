import { describe, expect, test } from "bun:test";

import { deleteOrders } from "../../../src/shopware/order-deletion.js";
import { createFakeOrderShop, type FakeOrderShop } from "../../helpers/fake-order-shop.js";

const LIVE_VERSION_ID = "0fa91ce3e96a4bc2be4bd9ce752c3425";
const WRITE = { dryRun: false };

/** o1 has an invoice (v1) with a storno (v2) and a live delivery note, o2 has no documents */
function shopWithDocuments(): FakeOrderShop {
    return createFakeOrderShop({
        order: [
            { id: "o1", deliveries: [{ id: "del1" }], transactions: [{ id: "tx1" }] },
            { id: "o2", deliveries: null },
            { id: "foreign" },
        ],
        document: [
            { id: "invoice", orderId: "o1", orderVersionId: "v1", documentMediaFileId: "m1" },
            {
                id: "storno",
                orderId: "o1",
                orderVersionId: "v2",
                referencedDocumentId: "invoice",
                documentMediaFileId: "m2",
                documentA11yMediaFileId: "m2-a11y",
            },
            { id: "note", orderId: "o1", orderVersionId: LIVE_VERSION_ID },
        ],
        "state-machine-history": [
            { id: "h1", referencedId: "o1" },
            { id: "h2", referencedId: "del1" },
            { id: "h3", referencedId: "tx1" },
            { id: "h4", referencedId: "foreign" },
        ],
    });
}

describe("deleteOrders", () => {
    test("deletes documents, files, versions, orders and history in this order", async () => {
        const shop = shopWithDocuments();

        const result = await deleteOrders(shop.api, ["o1", "o2", "o1", "missing"], WRITE);

        expect(result).toEqual({ deleted: 2, errors: [] });
        expect(shop.writes).toEqual([
            "document:storno,note",
            "document:invoice",
            "media:m2,m2-a11y,m1",
            "version:v2:o1",
            "version:v1:o1",
            "order:o1,o2",
            "state-machine-history:h1,h2,h3",
        ]);
        expect(shop.skippedFlows.every(Boolean)).toBe(true);
    });

    test("a dry run counts the existing orders and writes nothing", async () => {
        const shop = shopWithDocuments();

        const result = await deleteOrders(shop.api, ["o1", "missing"], { dryRun: true });

        expect(result).toEqual({ deleted: 1, errors: [] });
        expect(shop.writes).toEqual([]);
    });

    test("does nothing without orders", async () => {
        const shop = shopWithDocuments();

        expect(await deleteOrders(shop.api, [], WRITE)).toEqual({ deleted: 0, errors: [] });
        expect(await deleteOrders(shop.api, ["missing"], WRITE)).toEqual({
            deleted: 0,
            errors: [],
        });
        expect(shop.writes).toEqual([]);
    });

    test.each(["order", "document", "state-machine-history", "version-commit-data"])(
        "deletes nothing when the %s search fails",
        async (entity) => {
            const shop = shopWithDocuments();
            shop.failing.push(`search:${entity}`);

            const result = await deleteOrders(shop.api, ["o1"], WRITE);

            expect(result).toEqual({
                deleted: 0,
                errors: [`1 order(s) not deleted: search ${entity} failed`],
            });
            expect(shop.writes).toEqual([]);
        }
    );

    test("cleans up after deleted documents when a later document fails", async () => {
        const shop = shopWithDocuments();
        shop.failing.push("document:invoice");

        const result = await deleteOrders(shop.api, ["o1"], WRITE);

        expect(result.deleted).toBe(0);
        expect(result.errors).toEqual([
            "1 document(s) not deleted: document:invoice failed",
            "1 order(s) were kept",
        ]);
        expect(shop.writes).toEqual(["document:storno,note", "media:m2,m2-a11y", "version:v2:o1"]);
    });

    test("keeps an order version a remaining document still uses", async () => {
        const shop = shopWithDocuments();
        shop.rows.document = [
            { id: "invoice", orderId: "o1", orderVersionId: "v1" },
            {
                id: "credit",
                orderId: "o1",
                orderVersionId: "v1",
                referencedDocumentId: "invoice",
            },
        ];
        shop.failing.push("document:invoice");

        await deleteOrders(shop.api, ["o1"], WRITE);

        expect(shop.writes).toEqual(["document:credit"]);
    });

    test("names files and versions nobody can find again and keeps the order", async () => {
        const shop = shopWithDocuments();
        shop.failing.push("media:", "version:v1");

        const result = await deleteOrders(shop.api, ["o1"], WRITE);

        expect(result.deleted).toBe(0);
        expect(result.errors).toEqual([
            "Files of deleted documents not deleted (media m2, m2-a11y, m1): media:m2,m2-a11y,m1 failed",
            "Version v1 of order o1 not deleted: version:v1:o1 failed",
            "1 order(s) were kept",
        ]);
        expect(shop.writes).toContain("version:v2:o1");
        expect(shop.writes.some((write) => write.startsWith("order:"))).toBe(false);
    });

    test("deletes the versions the administration left behind", async () => {
        const shop = shopWithDocuments();
        const logged = (id: string, orderId: string, versionId: string, action = "clone") => ({
            id,
            entityName: "order",
            action,
            entityId: { id: orderId, versionId },
        });
        shop.rows["version-commit-data"] = [
            logged("c1", "o1", "v1"),
            logged("c2", "o2", "draft"),
            logged("c3", "o2", LIVE_VERSION_ID, "update"),
            logged("c4", "foreign", "foreign-draft"),
        ];

        await deleteOrders(shop.api, ["o1", "o2"], WRITE);

        expect(shop.writes.filter((write) => write.startsWith("version:"))).toEqual([
            "version:v2:o1",
            "version:v1:o1",
            "version:draft:o2",
        ]);
    });

    test("reports history rows that stay after their order", async () => {
        const shop = shopWithDocuments();
        shop.failing.push("state-machine-history:");

        const result = await deleteOrders(shop.api, ["o1"], WRITE);

        expect(result.deleted).toBe(1);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toContain("state_machine_history h1, h2, h3");
    });

    test("deletes documents that reference each other", async () => {
        const shop = createFakeOrderShop({
            order: [{ id: "o1" }],
            document: [
                { id: "a", orderId: "o1", referencedDocumentId: "b" },
                { id: "b", orderId: "o1", referencedDocumentId: "a" },
            ],
        });

        const result = await deleteOrders(shop.api, ["o1"], WRITE);

        expect(result.deleted).toBe(1);
        expect(shop.writes).toEqual(["document:a,b", "order:o1"]);
    });

    test("a failing chunk does not stop the next one", async () => {
        const ids = Array.from({ length: 150 }, (_, i) => `o${i}`);
        const shop = createFakeOrderShop({ order: ids.map((id) => ({ id })) });
        shop.failing.push("order:o0,");

        const result = await deleteOrders(shop.api, ids, WRITE);

        expect(result.deleted).toBe(50);
        expect(result.errors).toHaveLength(1);
    });
});
