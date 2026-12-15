import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import {
    DEFAULT_LOCAL_IMAGE_BASE_URL,
    LocalImageProvider,
    localImageSize,
} from "../../../src/providers/local-image-provider.js";
import { logger } from "../../../src/utils/index.js";

/** 1x1 PNG */
const PNG_BASE64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface Received {
    path: string;
    json?: unknown;
    form?: { prompt: unknown; outputFormat: unknown; imageType: string; size: unknown };
}

let received: Received[] = [];
let reply: () => Response = () => Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
let server: ReturnType<typeof Bun.serve>;

async function readRequest(request: Request): Promise<Received> {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/edits")) {
        const form = await request.formData();
        const image = form.get("image[]");
        return {
            path,
            form: {
                prompt: form.get("prompt"),
                outputFormat: form.get("output_format"),
                imageType: image instanceof Blob ? image.type : "missing",
                size: form.get("size"),
            },
        };
    }
    return { path, json: await request.json() };
}

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        fetch: async (request) => {
            received.push(await readRequest(request));
            return reply();
        },
    });
});

afterAll(() => {
    server.stop(true);
});

beforeEach(() => {
    received = [];
    reply = () => Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
});

function provider(size?: number): LocalImageProvider {
    return new LocalImageProvider({ baseUrl: `http://127.0.0.1:${server.port}/v1/`, size });
}

describe("LocalImageProvider", () => {
    test("runs one image at a time without a key", () => {
        const local = new LocalImageProvider();
        expect(local.name).toBe("local");
        expect(local.maxConcurrency).toBe(1);
        expect(local.isSequential).toBe(true);
        expect(DEFAULT_LOCAL_IMAGE_BASE_URL).toBe("http://127.0.0.1:1234/v1");
    });

    test("generates a WebP image at the configured size", async () => {
        const image = await provider(512).generateImage("a lamp", { width: 1920, height: 1080 });

        expect(image).toBe("aW1hZ2U=");
        expect(received).toEqual([
            {
                path: "/v1/images/generations",
                json: { prompt: "a lamp", n: 1, size: "512x288", output_format: "webp" },
            },
        ]);
    });

    test("edits with the source image and asks for PNG", async () => {
        const image = await provider().editImage("make it green", PNG_BASE64);

        expect(image).toBe("aW1hZ2U=");
        expect(received).toEqual([
            {
                path: "/v1/images/edits",
                form: {
                    prompt: "make it green",
                    outputFormat: "png",
                    imageType: "image/png",
                    size: null,
                },
            },
        ]);
    });

    test("returns null when the server answers with an error", async () => {
        reply = () => new Response("model not loaded", { status: 500 });
        expect(await provider().generateImage("a lamp")).toBeNull();
    });

    test("returns null when the response has no image", async () => {
        reply = () => Response.json({ data: [] });
        expect(await provider().generateImage("a lamp")).toBeNull();
    });

    test("warns once when nothing listens on the port", async () => {
        const warn = spyOn(logger, "warn").mockImplementation(() => {});
        try {
            const closed = Bun.serve({ port: 0, fetch: () => new Response() });
            const baseUrl = `http://127.0.0.1:${closed.port}/v1`;
            closed.stop(true);
            const local = new LocalImageProvider({ baseUrl });

            expect(await local.generateImage("a")).toBeNull();
            expect(await local.generateImage("b")).toBeNull();

            const hints = warn.mock.calls.filter(([message]) =>
                String(message).startsWith("Cannot reach the local image server")
            );
            expect(hints).toHaveLength(1);
            expect(String(hints[0]?.[0])).toContain(baseUrl);
        } finally {
            warn.mockRestore();
        }
    });
});

describe("localImageSize", () => {
    test("is square without a requested size", () => {
        expect(localImageSize(768)).toBe("768x768");
    });

    test("keeps the aspect ratio with the longest side at the size", () => {
        expect(localImageSize(768, { width: 1920, height: 1080 })).toBe("768x432");
        expect(localImageSize(768, { width: 1080, height: 1920 })).toBe("432x768");
        expect(localImageSize(768, { width: 1200, height: 630 })).toBe("768x400");
    });

    test("rounds both sides to multiples of 16", () => {
        expect(localImageSize(1000, { width: 300, height: 100 })).toBe("1008x336");
    });
});
