import { z } from "zod";

import type { ImageGenerationOptions, ImageProvider } from "../types/index.js";

import { detectImageFormat, logger } from "../utils/index.js";

/** stable-diffusion.cpp `sd-server` default address */
export const DEFAULT_LOCAL_IMAGE_BASE_URL = "http://127.0.0.1:1234/v1";

/**
 * Model name for the forecast and generation.json. The server picks the model at start, so this
 * is only a label: set IMAGE_MODEL to record the real one (e.g. flux2-klein-4b).
 */
export const DEFAULT_LOCAL_IMAGE_MODEL = "sd-server";

/** Longest image side in pixels when IMAGE_SIZE is not set */
export const DEFAULT_LOCAL_IMAGE_SIZE = 768;

/** One image takes 15-70 s on Apple Silicon; a queue in front of it can add minutes */
const LOCAL_IMAGE_TIMEOUT_MS = 600_000;

/** Diffusion models need sides that are a multiple of 16 */
const SIDE_STEP = 16;

const ImageResponseSchema = z.object({
    data: z.array(z.object({ b64_json: z.string().min(1) })).min(1),
});

export interface LocalImageProviderOptions {
    /** OpenAI-compatible images API, e.g. http://127.0.0.1:1234/v1 */
    baseUrl?: string;
    /** Longest side in pixels; other sizes keep the requested aspect ratio */
    size?: number;
}

/**
 * Images from a local server with the OpenAI images API (stable-diffusion.cpp `sd-server`).
 * No key and no model field: the server generates with the model it was started with.
 * Uses fetch instead of the OpenAI SDK, whose types only allow OpenAI's fixed sizes.
 */
export class LocalImageProvider implements ImageProvider {
    readonly name = "local";
    readonly isSequential = true;
    readonly maxConcurrency = 1;

    private readonly baseUrl: string;
    private readonly size: number;
    private warnedUnreachable = false;

    constructor(options: LocalImageProviderOptions = {}) {
        this.baseUrl = (options.baseUrl ?? DEFAULT_LOCAL_IMAGE_BASE_URL).replace(/\/+$/, "");
        this.size = options.size ?? DEFAULT_LOCAL_IMAGE_SIZE;
    }

    async generateImage(prompt: string, options?: ImageGenerationOptions): Promise<string | null> {
        return this.request("generations", "generation", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                prompt,
                n: 1,
                size: localImageSize(this.size, options),
                output_format: "webp",
            }),
        });
    }

    /**
     * Edit an image (recolour a product). The source sets the size; the server returns PNG or
     * JPEG for edits, the image cache compresses it to WebP.
     */
    async editImage(prompt: string, sourceBase64: string): Promise<string | null> {
        const buffer = Buffer.from(sourceBase64, "base64");
        const format = detectImageFormat(buffer);
        const form = new FormData();
        form.append("prompt", prompt);
        form.append("n", "1");
        form.append("output_format", "png");
        form.append(
            "image[]",
            new Blob([buffer], { type: format.mimeType }),
            `source.${format.extension}`
        );
        return this.request("edits", "edit", { method: "POST", body: form });
    }

    private async request(
        endpoint: "generations" | "edits",
        label: string,
        init: RequestInit
    ): Promise<string | null> {
        const url = `${this.baseUrl}/images/${endpoint}`;
        try {
            const response = await fetch(url, {
                ...init,
                signal: AbortSignal.timeout(LOCAL_IMAGE_TIMEOUT_MS),
            });
            if (!response.ok) {
                const body = await response.text();
                logger.warn(`Local image ${label} failed: HTTP ${response.status}`, {
                    data: body.slice(0, 500),
                });
                return null;
            }
            const parsed = ImageResponseSchema.safeParse(await response.json());
            if (!parsed.success) {
                logger.warn(`Local image ${label} returned no image`, { data: parsed.error });
                return null;
            }
            return parsed.data.data[0]?.b64_json ?? null;
        } catch (error) {
            this.warnUnreachable(error);
            logger.warn(`Local image ${label} failed at ${url}`, { data: error });
            return null;
        }
    }

    /** Tell the user once when the server is not running (every image fails the same way) */
    private warnUnreachable(error: unknown): void {
        if (this.warnedUnreachable || !isConnectionError(error)) return;
        this.warnedUnreachable = true;
        logger.warn(
            `Cannot reach the local image server at ${this.baseUrl}. Start sd-server ` +
                "(see docs/ollama.md) or set IMAGE_BASE_URL.",
            { cli: true }
        );
    }
}

/**
 * WIDTHxHEIGHT with the longest side at `size`, keeping the requested aspect ratio.
 * Square when no size is requested. Both sides are multiples of 16.
 */
export function localImageSize(size: number, options?: ImageGenerationOptions): string {
    const width = options?.width ?? 1;
    const height = options?.height ?? 1;
    const scale = size / Math.max(width, height);
    const side = (value: number): number =>
        Math.max(SIDE_STEP, Math.round((value * scale) / SIDE_STEP) * SIDE_STEP);
    return `${side(width)}x${side(height)}`;
}

/** Bun's fetch rejects with code ECONNREFUSED when nothing listens on the port */
function isConnectionError(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ECONNREFUSED";
}
