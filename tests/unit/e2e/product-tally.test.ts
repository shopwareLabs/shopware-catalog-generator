import { describe, expect, test } from "bun:test";

import type { TallyRow } from "../../e2e/product-tally.js";

import { PAGE_SIZE } from "../../e2e/paging.js";
import { emptyFieldCounts, tallyProducts } from "../../e2e/product-tally.js";
import { createMockAdminClientWithInvoke } from "../../mocks/index.js";

/** Admin client that serves these products as visible in the SalesChannel, page by page */
function clientWithProducts(rows: TallyRow[]): {
    client: ReturnType<typeof createMockAdminClientWithInvoke>;
    productBodies: Array<Record<string, unknown>>;
} {
    const productBodies: Array<Record<string, unknown>> = [];
    const client = createMockAdminClientWithInvoke(async (operation, params) => {
        const body = params.body as Record<string, unknown>;
        if (operation.includes("product-visibility")) {
            const start = (Number(body.page) - 1) * PAGE_SIZE;
            const page = rows.slice(start, start + PAGE_SIZE);
            const data = page.map((_, i) => ({
                id: `v${start + i}`,
                productId: String(start + i),
            }));
            return { data: { data } };
        }
        productBodies.push(body);
        return { data: { data: (body.ids as string[]).map((id) => rows[Number(id)]) } };
    });
    return { client, productBodies };
}

describe("tallyProducts", () => {
    test("counts every field, properties, images and placeholder names", async () => {
        const { client } = clientWithProducts([
            {
                name: "Oak table",
                price: [{ listPrice: { gross: 10 } }],
                prices: [{}, {}],
                markAsTopseller: true,
                shippingFree: true,
                deliveryTimeId: "d1",
                weight: 2,
                ean: "123",
                metaTitle: "Oak",
                properties: [{}],
                media: [{}],
            },
            {
                name: "Product 1",
                prices: [{}],
                weight: 0,
                properties: [],
                media: [],
                coverId: "c1",
            },
            { name: null, price: null, prices: null, properties: null, media: null },
        ]);

        const tally = await tallyProducts(client, "sc-1");

        expect(tally).toEqual({
            total: 3,
            placeholders: ["Product 1"],
            fields: {
                withListPrice: 1,
                withTopseller: 1,
                withShippingFree: 1,
                withDeliveryTime: 1,
                withWeight: 1,
                withEan: 1,
                withMetaTitle: 1,
                withTieredPricing: 1,
            },
            withProperties: 1,
            withImages: 2,
        });
    });

    test("adds up all pages with one product request per page", async () => {
        const rows = Array.from({ length: PAGE_SIZE + 2 }, () => ({ name: "Lamp", ean: "1" }));
        const { client, productBodies } = clientWithProducts(rows);

        const tally = await tallyProducts(client, "sc-1");

        expect(tally.total).toBe(PAGE_SIZE + 2);
        expect(tally.fields.withEan).toBe(PAGE_SIZE + 2);
        expect(productBodies).toHaveLength(2);
        expect(productBodies[0]?.associations).toEqual({ prices: {}, properties: {}, media: {} });
    });

    test("returns zero counts for an empty SalesChannel", async () => {
        const tally = await tallyProducts(clientWithProducts([]).client, "sc-1");

        expect(tally.total).toBe(0);
        expect(tally.fields).toEqual(emptyFieldCounts());
    });
});
