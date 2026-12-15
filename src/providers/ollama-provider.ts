import OpenAI from "openai";

import { PROVIDER_DEFAULTS } from "../types/index.js";
import { OpenAICompatibleTextProvider } from "./openai-compatible-provider.js";

/** Ollama answers one request at a time unless OLLAMA_NUM_PARALLEL is raised */
const OLLAMA_DEFAULT_CONCURRENCY = 1;

export interface OllamaOptions {
    /** OpenAI-compatible endpoint of the Ollama server (OLLAMA_BASE_URL) */
    baseUrl?: string;
    /** Parallel requests (AI_CONCURRENCY), should match OLLAMA_NUM_PARALLEL */
    maxConcurrency?: number;
    /** Batching budget (AI_TOKEN_LIMIT), must fit the model's context size */
    tokenLimit?: number;
}

/**
 * Text generation with a model running in a local Ollama server. No key, no cost.
 * Thinking is always off: catalog copy does not need it and it makes calls several times slower.
 */
export class OllamaTextProvider extends OpenAICompatibleTextProvider {
    constructor(model: string = PROVIDER_DEFAULTS.ollama.textModel, options: OllamaOptions = {}) {
        const baseUrl = options.baseUrl || PROVIDER_DEFAULTS.ollama.baseUrl;
        super({
            name: "ollama",
            apiKey: "ollama", // Ignored by Ollama, required by the SDK
            baseUrl,
            model,
            maxConcurrency: options.maxConcurrency ?? OLLAMA_DEFAULT_CONCURRENCY,
            tokenLimit: options.tokenLimit ?? PROVIDER_DEFAULTS.ollama.tokenLimit,
            requestParams: { reasoning_effort: "none" },
            mapError: (error) => describeOllamaError(error, baseUrl, model),
        });
    }
}

/** Replace "Connection error." and "404 model not found" with what to do about them */
export function describeOllamaError(
    error: unknown,
    baseUrl: string | undefined,
    model: string
): unknown {
    if (
        error instanceof OpenAI.APIConnectionError &&
        !(error instanceof OpenAI.APIConnectionTimeoutError)
    ) {
        return new Error(
            `Cannot reach Ollama at ${baseUrl}. Start it ("ollama serve" or the Ollama app) ` +
                "or set OLLAMA_BASE_URL.",
            { cause: error }
        );
    }
    if (error instanceof OpenAI.NotFoundError && error.message.includes("not found")) {
        return new Error(
            `Ollama has no model "${model}". Run "ollama pull ${model}" or set AI_MODEL ` +
                `to a model from "ollama list".`,
            { cause: error }
        );
    }
    return error;
}
