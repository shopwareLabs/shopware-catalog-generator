import OpenAI, { toFile } from "openai";

import type { ImageGenerationOptions, ImageProvider } from "../types/index.js";

import { PROVIDER_DEFAULTS } from "../types/index.js";
import { detectImageFormat, logger } from "../utils/index.js";
import { OpenAICompatibleTextProvider } from "./openai-compatible-provider.js";

const OPENAI_TEXT_CONCURRENCY = 5;

/** OpenAI text generation provider (parallel, high rate limits) */
export class OpenAITextProvider extends OpenAICompatibleTextProvider {
    constructor(
        apiKey: string,
        model: string = PROVIDER_DEFAULTS.openai.textModel,
        options: { baseUrl?: string; maxConcurrency?: number } = {}
    ) {
        super({
            name: "openai",
            apiKey,
            baseUrl: options.baseUrl,
            model,
            maxConcurrency: options.maxConcurrency ?? OPENAI_TEXT_CONCURRENCY,
            tokenLimit: PROVIDER_DEFAULTS.openai.tokenLimit,
            // Catalog copy does not need reasoning. Keep legacy/custom models' parameters unchanged.
            requestParams: model === "gpt-6-luna" ? { reasoning_effort: "none" } : {},
        });
    }
}

/**
 * OpenAI image generation provider (GPT Image models)
 * Supports parallel processing with high rate limits
 * Concurrency is not a rate limit: image quotas depend on the account's usage tier.
 */
/** Per-request timeout for image edits (low quality edits normally take well under a minute) */
const IMAGE_EDIT_TIMEOUT_MS = 180_000;

export class OpenAIImageProvider implements ImageProvider {
    private readonly client: OpenAI;
    private readonly model: string;
    private readonly quality: "low" | "medium" | "high" | "auto";

    readonly isSequential = false;
    readonly maxConcurrency = 10;
    readonly name = "openai";

    constructor(apiKey: string, model: string = "gpt-image-1-mini", quality: string = "low") {
        this.client = new OpenAI({
            apiKey,
        });
        this.model = model;
        this.quality = this.parseQuality(quality);
    }

    async generateImage(prompt: string, options?: ImageGenerationOptions): Promise<string | null> {
        try {
            const size = this.mapToOpenAISize(options);
            const response = await this.client.images.generate({
                model: this.model,
                prompt,
                size,
                quality: this.quality,
                output_format: "webp",
                n: 1,
            });

            return await this.readImageData(response.data?.[0]);
        } catch (error) {
            logger.warn(`OpenAI image generation failed:`, { data: error });
            return null;
        }
    }

    /**
     * Edit an image (e.g. recolour a product). Sends the source as WebP or PNG,
     * returns WebP like generateImage.
     */
    async editImage(
        prompt: string,
        sourceBase64: string,
        options?: ImageGenerationOptions
    ): Promise<string | null> {
        try {
            const buffer = Buffer.from(sourceBase64, "base64");
            const format = detectImageFormat(buffer);
            const image = await toFile(buffer, `source.${format.extension}`, {
                type: format.mimeType,
            });
            const response = await this.client.images.edit(
                {
                    model: this.model,
                    image,
                    prompt,
                    size: this.mapToOpenAISize(options),
                    quality: this.quality,
                    output_format: "webp",
                    n: 1,
                },
                // The caller retries; without a timeout a stuck edit blocks for 10 min x 3 SDK attempts
                { timeout: IMAGE_EDIT_TIMEOUT_MS, maxRetries: 0 }
            );
            return await this.readImageData(response.data?.[0]);
        } catch (error) {
            logger.warn(`OpenAI image edit failed:`, { data: error });
            return null;
        }
    }

    private async readImageData(
        imageData: { b64_json?: string; url?: string } | undefined
    ): Promise<string | null> {
        if (!imageData) return null;
        if (imageData.b64_json) return imageData.b64_json;
        if (!imageData.url) return null;

        const imageResponse = await fetch(imageData.url);
        const buffer = await imageResponse.arrayBuffer();
        return Buffer.from(buffer).toString("base64");
    }

    private parseQuality(quality: string): "low" | "medium" | "high" | "auto" {
        const valid = ["low", "medium", "high", "auto"] as const;
        const normalized = quality.toLowerCase();
        if (valid.includes(normalized as (typeof valid)[number])) {
            return normalized as "low" | "medium" | "high" | "auto";
        }
        return "low";
    }

    /**
     * Map width/height to closest supported OpenAI size.
     * Supported: 1024x1024, 1536x1024 (landscape), 1024x1536 (portrait)
     */
    private mapToOpenAISize(
        options?: ImageGenerationOptions
    ): "1024x1024" | "1536x1024" | "1024x1536" {
        if (!options?.width || !options?.height) return "1536x1024";

        const ratio = options.width / options.height;
        if (ratio > 1.2) return "1536x1024";
        if (ratio < 0.8) return "1024x1536";
        return "1024x1024";
    }
}
