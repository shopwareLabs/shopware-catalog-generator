import type {
    AIProviderType,
    ImageProvider,
    ImageProviderType,
    ModelSelection,
    ProviderConfig,
    TextProvider,
} from "../types/index.js";

import {
    AI_PROVIDER_TYPES,
    DEFAULT_POLLINATIONS_IMAGE_MODEL,
    IMAGE_PROVIDER_TYPES,
    PROVIDER_DEFAULTS,
} from "../types/index.js";
import { logger } from "../utils/index.js";
import { DEFAULT_LOCAL_IMAGE_MODEL, LocalImageProvider } from "./local-image-provider.js";
import { NoOpImageProvider } from "./noop-provider.js";
import { OllamaTextProvider } from "./ollama-provider.js";
import { OpenAIImageProvider, OpenAITextProvider } from "./openai-provider.js";
import { PollinationsImageProvider, PollinationsTextProvider } from "./pollinations-provider.js";

/**
 * Create providers from environment variables
 */
export function createProvidersFromEnv(): { text: TextProvider; image: ImageProvider } {
    return createProviders(providerConfigFromEnv());
}

/**
 * Read provider configuration from environment variables
 */
export function providerConfigFromEnv(): ProviderConfig {
    return {
        aiProvider: parseAIProvider(process.env.AI_PROVIDER),
        apiKey: process.env.AI_API_KEY,
        textModel: process.env.AI_MODEL,
        ollamaBaseUrl: process.env.OLLAMA_BASE_URL,
        textConcurrency: parsePositiveInteger(process.env.AI_CONCURRENCY, "AI_CONCURRENCY"),
        textTokenLimit: parsePositiveInteger(process.env.AI_TOKEN_LIMIT, "AI_TOKEN_LIMIT"),
        imageProvider: parseImageProvider(process.env.IMAGE_PROVIDER),
        imageApiKey: process.env.IMAGE_API_KEY,
        imageModel: process.env.IMAGE_MODEL,
        imageQuality: process.env.IMAGE_QUALITY,
        imageBaseUrl: process.env.IMAGE_BASE_URL,
        imageSize: parsePositiveInteger(process.env.IMAGE_SIZE, "IMAGE_SIZE"),
    };
}

/** Validate IMAGE_PROVIDER; undefined when unset (auto-detect from AI_PROVIDER) */
export function parseImageProvider(value: string | undefined): ImageProviderType | undefined {
    if (!value) return undefined;
    const provider = IMAGE_PROVIDER_TYPES.find((type) => type === value);
    if (!provider) {
        throw new Error(
            `Unknown IMAGE_PROVIDER "${value}". Use one of: ${IMAGE_PROVIDER_TYPES.join(", ")}.`
        );
    }
    return provider;
}

/** Whole number >= 1 from an env var, undefined when unset */
export function parsePositiveInteger(
    value: string | undefined,
    envName: string
): number | undefined {
    if (value === undefined || value.trim() === "") return undefined;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1) {
        throw new Error(`${envName} must be a whole number of at least 1, got "${value}".`);
    }
    return number;
}

/**
 * Validate the AI_PROVIDER value. Defaults to Pollinations when unset.
 * Fails loudly for GitHub Models, which was retired on 2026-07-30.
 */
export function parseAIProvider(value: string | undefined): AIProviderType {
    if (!value) return "pollinations";

    if (value === "github-models") {
        throw new Error(
            "GitHub Models was retired on 2026-07-30. Set AI_PROVIDER=pollinations " +
                "(secret key at enter.pollinations.ai), AI_PROVIDER=openai or AI_PROVIDER=ollama " +
                "(local models) in your .env file."
        );
    }

    const provider = AI_PROVIDER_TYPES.find((type) => type === value);
    if (!provider) {
        throw new Error(
            `Unknown AI_PROVIDER "${value}". Use one of: ${AI_PROVIDER_TYPES.join(", ")}.`
        );
    }
    return provider;
}

/**
 * Resolve which providers and models a config will use, without creating providers.
 * Mirrors the defaults applied by createTextProvider/createImageProvider.
 */
export function resolveModelSelection(config: ProviderConfig): ModelSelection {
    const textProvider = config.aiProvider;
    const textModel = config.textModel || PROVIDER_DEFAULTS[textProvider].textModel;
    const imageProvider = resolveImageProviderType(config);

    if (imageProvider === "openai") {
        const hasKey = Boolean(config.imageApiKey || config.apiKey);
        if (!hasKey) {
            return { textProvider, textModel, imageProvider: "none" };
        }
        return {
            textProvider,
            textModel,
            imageProvider,
            imageModel: config.imageModel || "gpt-image-1-mini",
            imageQuality: config.imageQuality || "low",
        };
    }

    if (imageProvider === "local") {
        return {
            textProvider,
            textModel,
            imageProvider,
            imageModel: config.imageModel || DEFAULT_LOCAL_IMAGE_MODEL,
        };
    }

    if (imageProvider === "pollinations" && findPollinationsImageKey(config)) {
        return {
            textProvider,
            textModel,
            imageProvider,
            imageModel: config.imageModel || DEFAULT_POLLINATIONS_IMAGE_MODEL,
        };
    }

    return { textProvider, textModel, imageProvider: "none" };
}

/**
 * Determine the image provider type (explicit override, else the main provider; none when the
 * main provider has no images)
 */
function resolveImageProviderType(config: ProviderConfig): ImageProviderType {
    if (config.imageProvider) return config.imageProvider;
    if (!PROVIDER_DEFAULTS[config.aiProvider].supportsImages) return "none";
    return config.aiProvider === "pollinations" ? "pollinations" : "openai";
}

/**
 * Create text and image providers based on configuration
 */
export function createProviders(config: ProviderConfig): {
    text: TextProvider;
    image: ImageProvider;
} {
    const textProvider = createTextProvider(config);
    const imageProvider = createImageProvider(config);

    logger.info(`Text provider: ${textProvider.name} (sequential: ${textProvider.isSequential})`, {
        cli: true,
    });
    logger.info(
        `Image provider: ${imageProvider.name} (sequential: ${imageProvider.isSequential})`,
        {
            cli: true,
        }
    );

    return { text: textProvider, image: imageProvider };
}

/**
 * Create a text provider based on the AI provider type
 */
function createTextProvider(config: ProviderConfig): TextProvider {
    const defaults = PROVIDER_DEFAULTS[config.aiProvider];
    const model = config.textModel || defaults.textModel;

    // Validate API key for providers that require it
    if (defaults.requiresApiKey && !config.apiKey) {
        throw new Error(
            `API key is required for ${config.aiProvider}. Set AI_API_KEY in your .env file.`
        );
    }

    const apiKey = config.apiKey ?? "";

    switch (config.aiProvider) {
        case "openai":
            return new OpenAITextProvider(apiKey, model, {
                maxConcurrency: config.textConcurrency,
            });

        case "pollinations":
            assertNotAppKey(apiKey, "AI_API_KEY");
            return new PollinationsTextProvider(model, apiKey, config.textConcurrency);

        case "ollama":
            return new OllamaTextProvider(model, {
                baseUrl: config.ollamaBaseUrl,
                maxConcurrency: config.textConcurrency,
                tokenLimit: config.textTokenLimit,
            });

        default:
            throw new Error(`Unknown AI provider: ${config.aiProvider}`);
    }
}

/**
 * OpenAI image provider with the image key (or the main key).
 * Without any key images are disabled.
 */
function createOpenAIImageProvider(config: ProviderConfig): ImageProvider {
    const apiKey = config.imageApiKey || config.apiKey;
    if (!apiKey) {
        logger.warn("No API key for OpenAI image generation. Disabling images.");
        return new NoOpImageProvider();
    }
    const model = config.imageModel || "gpt-image-1-mini";
    const quality = config.imageQuality || "low";
    return new OpenAIImageProvider(apiKey, model, quality);
}

/**
 * Pollinations `pk_` keys are publishable app keys (the OAuth client ID of Pollinations Pay).
 * Requests sent with one fail with 401, so stop before the first AI call.
 */
function assertNotAppKey(key: string | undefined, envName: string): void {
    if (!key?.startsWith("pk_")) return;
    throw new Error(
        `${envName} is a Pollinations app key (pk_). App keys cannot make requests. ` +
            "Create a secret key (sk_) at https://enter.pollinations.ai/keys."
    );
}

/**
 * Key for Pollinations images: IMAGE_API_KEY, else the main key when it is a Pollinations
 * secret key (sk_). Pollinations rejects image requests without a key.
 */
function findPollinationsImageKey(config: ProviderConfig): string | undefined {
    if (config.imageApiKey) return config.imageApiKey;
    const mainKey = config.apiKey ?? "";
    return mainKey.startsWith("sk_") ? mainKey : undefined;
}

function createPollinationsImageProvider(config: ProviderConfig): ImageProvider {
    assertNotAppKey(config.imageApiKey, "IMAGE_API_KEY");
    const apiKey = findPollinationsImageKey(config);
    if (!apiKey) {
        logger.warn(
            "Pollinations images need a secret key (sk_). Set IMAGE_API_KEY or " +
                "IMAGE_PROVIDER=none. Images are disabled.",
            { cli: true }
        );
        return new NoOpImageProvider();
    }
    const model = config.imageModel || DEFAULT_POLLINATIONS_IMAGE_MODEL;
    return new PollinationsImageProvider(apiKey, model);
}

/**
 * Create an image provider based on configuration
 * Disabled when the main provider has no images and IMAGE_PROVIDER is not set
 */
function createImageProvider(config: ProviderConfig): ImageProvider {
    const imageProviderType = resolveImageProviderType(config);

    switch (imageProviderType) {
        case "openai":
            return createOpenAIImageProvider(config);

        case "pollinations":
            return createPollinationsImageProvider(config);

        case "local":
            return new LocalImageProvider({
                baseUrl: config.imageBaseUrl,
                size: config.imageSize,
            });

        case "none":
            return new NoOpImageProvider();

        default:
            throw new Error(`Unknown image provider: ${imageProviderType}`);
    }
}
