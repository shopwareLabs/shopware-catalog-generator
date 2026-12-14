import { describe, expect, mock, test } from "bun:test";

import {
    uploadImageWithRetry,
    viewFromFileName,
} from "../../../src/post-processors/image-utils.js";
import { apiUpload, ShopwareApiError } from "../../../src/utils/index.js";
import { createMockApiHelpers } from "../../mocks/index.js";

describe("viewFromFileName", () => {
    test("reads the view from the file name suffix", () => {
        expect(viewFromFileName("oak-desk-front")).toBe("front");
        expect(viewFromFileName("oak-desk-lifestyle")).toBe("lifestyle");
    });

    test("returns null for unknown or missing names", () => {
        expect(viewFromFileName("oak-desk")).toBeNull();
        expect(viewFromFileName(null)).toBeNull();
    });
});

/** Request context whose raw upload runs `postRaw` */
function uploadContext(postRaw: () => Promise<void>): Parameters<typeof apiUpload>[0] {
    const api = createMockApiHelpers();
    api.postRaw = mock(postRaw);
    return { api };
}

const WEBP = { extension: "webp", mimeType: "image/webp" };

describe("apiUpload", () => {
    test("keeps the status of a Shopware error response", async () => {
        const context = uploadContext(async () => {
            throw new ShopwareApiError("API POST upload failed: 400 - duplicate", 400);
        });

        const response = await apiUpload(
            context,
            "_action/media/m/upload",
            Buffer.from("x"),
            "image/webp"
        );

        expect(response.status).toBe(400);
        expect(await response.text()).toContain("duplicate");
    });

    test("uses 500 for errors without a response", async () => {
        const context = uploadContext(async () => {
            throw new Error("ECONNRESET");
        });

        const response = await apiUpload(
            context,
            "_action/media/m/upload",
            Buffer.from("x"),
            "image/webp"
        );

        expect(response.status).toBe(500);
    });
});

describe("uploadImageWithRetry", () => {
    test("returns a 4xx response without retrying", async () => {
        const postRaw = mock(async () => {
            throw new ShopwareApiError(
                "API POST upload failed: 400 - MEDIA_DUPLICATED_FILE_NAME",
                400
            );
        });
        const context = uploadContext(postRaw);

        const response = await uploadImageWithRetry(
            context,
            "m",
            "lamp-front",
            Buffer.from("x"),
            WEBP
        );

        expect(response.status).toBe(400);
        expect(await response.text()).toContain("MEDIA_DUPLICATED_FILE_NAME");
        expect(context.api.postRaw).toHaveBeenCalledTimes(1);
    });

    test("retries a rate-limited upload (429)", async () => {
        let calls = 0;
        const postRaw = mock(async () => {
            calls++;
            if (calls === 1) {
                throw new ShopwareApiError("API POST upload failed: 429 - Too Many Requests", 429);
            }
        });
        const context = uploadContext(postRaw);

        const response = await uploadImageWithRetry(
            context,
            "m",
            "lamp-front",
            Buffer.from("x"),
            WEBP
        );

        expect(response.status).toBe(204);
        expect(context.api.postRaw).toHaveBeenCalledTimes(2);
    }, 10_000);
});
