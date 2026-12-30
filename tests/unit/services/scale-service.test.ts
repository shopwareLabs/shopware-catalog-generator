import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { scaledCategoryId, scaledProductId } from "../../../src/blueprint/scale.js";
import { DataCache } from "../../../src/cache.js";
import {
    copyRenamedFiles,
    directorySize,
    scaleBlueprint,
} from "../../../src/services/scale-service.js";
import {
    createTestBlueprint,
    createTestCategory,
    createTestProduct,
} from "../../helpers/blueprint-factory.js";

const SEED = "electronics";
const TARGET = "loadtest";

function seedBlueprint() {
    return createTestBlueprint({
        salesChannel: { name: SEED, description: "Consumer electronics" },
        categories: [
            createTestCategory({
                id: "cat-audio",
                name: "Audio",
                hasImage: true,
                imageDescription: "Speakers",
                children: [
                    createTestCategory({
                        id: "cat-speakers",
                        name: "Speakers",
                        level: 2,
                        parentId: "cat-audio",
                    }),
                ],
            }),
        ],
        products: ["p1", "p2"].map((id) =>
            createTestProduct({
                id,
                name: `Speaker ${id.toUpperCase()}x`,
                primaryCategoryId: "cat-speakers",
                categoryIds: ["cat-speakers"],
            })
        ),
    });
}

function writeFile(file: string, content = "x"): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

describe("scaleBlueprint", () => {
    let root: string;
    let cache: DataCache;
    const noTemplate = async (): Promise<boolean> => false;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "scale-service-"));
        cache = new DataCache({ cacheDir: path.join(root, "generated") });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    function seedStore(): string {
        cache.saveHydratedBlueprint(SEED, seedBlueprint());
        const dir = cache.getSalesChannelDir(SEED);
        const products = path.join(dir, "images", "product_media");
        writeFile(path.join(products, "p1-front.webp"));
        writeFile(path.join(products, "p1-front.json"), "{}");
        writeFile(path.join(products, "p1-front--red.webp"));
        writeFile(path.join(products, "p2-side.webp"));
        writeFile(path.join(dir, "images", "category_media", "cat-audio-banner.webp"));
        writeFile(path.join(dir, "images", "cms_media", "img-slider-0.webp"));
        writeFile(path.join(dir, "images", "theme_media", "store-logo.webp"));
        writeFile(path.join(dir, "properties", "size.json"), "{}");
        writeFile(path.join(dir, "cms-blueprint.json"), "{}");
        writeFile(path.join(dir, "color-shades.json"), "{}");
        writeFile(path.join(dir, "translations", "de-DE.json"), "{}");
        return dir;
    }

    test("saves the scaled blueprint and metadata for the new store", async () => {
        seedStore();

        const lines = await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 5 },
            { cache, useTemplate: noTemplate }
        );

        expect(lines.some((l) => l.startsWith("Error:"))).toBe(false);
        expect(lines[0]).toContain(`Scaled "${SEED}" (2 products) to "${TARGET}"`);
        const hydrated = cache.loadHydratedBlueprint(TARGET);
        expect(hydrated?.products).toHaveLength(2);
        expect(hydrated?.scale?.products).toBe(5);
        expect(hydrated?.salesChannel.name).toBe(TARGET);
        expect(cache.loadBlueprint(TARGET)?.scale?.products).toBe(5);
        expect(lines.some((l) => l.includes("Upload: 1 slice(s)"))).toBe(true);
        // Only copy 0 is saved; later copies are built at upload time, without metadata files
        expect(cache.loadProductMetadata(TARGET, scaledProductId(TARGET, "p1", 0))).not.toBeNull();
        expect(cache.loadProductMetadata(TARGET, scaledProductId(TARGET, "p1", 1))).toBeNull();
    });

    test("copies images to the copy-0 IDs and the shared store files", async () => {
        seedStore();
        await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 4 },
            { cache, useTemplate: noTemplate }
        );

        const dir = cache.getSalesChannelDir(TARGET);
        const productDir = path.join(dir, "images", "product_media");
        const p1 = scaledProductId(TARGET, "p1", 0);
        const p2 = scaledProductId(TARGET, "p2", 0);
        expect(fs.readdirSync(productDir).sort()).toEqual(
            [
                `${p1}-front.webp`,
                `${p1}-front.json`,
                `${p1}-front--red.webp`,
                `${p2}-side.webp`,
            ].sort()
        );
        const banner = `${scaledCategoryId(TARGET, "cat-audio", 0)}-banner.webp`;
        expect(fs.existsSync(path.join(dir, "images", "category_media", banner))).toBe(true);
        expect(fs.existsSync(path.join(dir, "images", "cms_media", "img-slider-0.webp"))).toBe(
            true
        );
        expect(fs.existsSync(path.join(dir, "images", "theme_media", "store-logo.webp"))).toBe(
            true
        );
        expect(fs.existsSync(path.join(dir, "properties", "size.json"))).toBe(true);
        expect(fs.existsSync(path.join(dir, "cms-blueprint.json"))).toBe(true);
        expect(fs.existsSync(path.join(dir, "color-shades.json"))).toBe(true);
        expect(fs.existsSync(path.join(dir, "translations"))).toBe(false);
    });

    test("copies only the images of products in a catalog smaller than the seed", async () => {
        seedStore();
        await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 1 },
            { cache, useTemplate: noTemplate }
        );

        const productDir = path.join(cache.getSalesChannelDir(TARGET), "images", "product_media");
        const p1 = scaledProductId(TARGET, "p1", 0);
        const files = fs.readdirSync(productDir);
        expect(files).toHaveLength(3);
        expect(files.every((file) => file.startsWith(`${p1}-`))).toBe(true);
    });

    test("refuses an existing hydrated blueprint without force", async () => {
        seedStore();
        cache.saveHydratedBlueprint(TARGET, seedBlueprint());

        const lines = await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 4 },
            { cache, useTemplate: noTemplate }
        );

        expect(lines[0]).toStartWith(`Error: Hydrated blueprint already exists for "${TARGET}"`);
        expect(cache.loadHydratedBlueprint(TARGET)?.products).toHaveLength(2);
    });

    test("replaces an existing hydrated blueprint with force", async () => {
        seedStore();
        cache.saveHydratedBlueprint(TARGET, seedBlueprint());

        const lines = await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 4, force: true },
            { cache, useTemplate: noTemplate }
        );

        expect(lines.some((l) => l.startsWith("Error:"))).toBe(false);
        expect(cache.loadHydratedBlueprint(TARGET)?.scale?.products).toBe(4);
    });

    test("refuses the seed as target", async () => {
        seedStore();
        const lines = await scaleBlueprint(
            SEED,
            { seed: SEED, products: 4, force: true },
            { cache, useTemplate: noTemplate }
        );
        expect(lines[0]).toStartWith("Error: The new store needs another name");
    });

    test("loads a published template when the seed is not cached", async () => {
        const requested: string[] = [];
        const useTemplate = async (name: string, target: DataCache): Promise<boolean> => {
            requested.push(name);
            target.saveHydratedBlueprint(name, seedBlueprint());
            return true;
        };

        const lines = await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 3 },
            { cache, useTemplate }
        );

        expect(requested).toEqual([SEED]);
        expect(lines.some((l) => l.startsWith("Error:"))).toBe(false);
        expect(cache.loadHydratedBlueprint(TARGET)?.scale?.products).toBe(3);
    });

    test("fails without a cached seed or template", async () => {
        const lines = await scaleBlueprint(
            TARGET,
            { seed: SEED, products: 3 },
            { cache, useTemplate: noTemplate }
        );

        expect(lines[0]).toStartWith(`Error: No hydrated blueprint for seed "${SEED}"`);
        expect(cache.hasHydratedBlueprint(TARGET)).toBe(false);
    });
});

describe("copyRenamedFiles", () => {
    test("returns 0 for a missing source folder", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "scale-copy-"));
        try {
            const copied = copyRenamedFiles(
                path.join(root, "missing"),
                path.join(root, "target"),
                new Map([["a", "b"]])
            );
            expect(copied).toBe(0);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe("directorySize", () => {
    test("sums the file sizes below a folder", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "scale-size-"));
        try {
            writeFile(path.join(root, "a.txt"), "12345");
            writeFile(path.join(root, "sub", "b.txt"), "123");
            expect(directorySize(root)).toBe(8);
            expect(directorySize(path.join(root, "missing"))).toBe(0);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
