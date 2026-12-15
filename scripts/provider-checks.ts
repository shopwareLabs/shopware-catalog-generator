/**
 * Pure parts of `bun run provider:check`: response schemas, checks and output.
 * The script (provider-check.ts) does the requests.
 */
import { z } from "zod";

import type { ModelSelection, ProviderConfig } from "../src/types/index.js";

import { PROVIDER_DEFAULTS } from "../src/types/index.js";

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface CheckResult {
    name: string;
    status: CheckStatus;
    detail: string;
    ms?: number;
}

/** Images of a default store (90 products, 3 views, category banners, CMS, theme), see README */
export const DEFAULT_STORE_IMAGES = 300;

/** Small structured-output request, the same kind of call hydration makes */
export const SAMPLE_PRODUCTS_SCHEMA = z.object({
    products: z.array(
        z.object({
            name: z.string(),
            description: z.string(),
            weightKg: z.number().nullable(),
        })
    ),
});

export const SAMPLE_PRODUCTS_PROMPT =
    "Invent 2 products for a small home goods shop. " +
    "Give each a name, a one-sentence description and a weight in kg (null if unknown).";

const STATUS_ICONS: Record<CheckStatus, string> = { pass: "✓", warn: "⚠", fail: "✗", skip: "⊘" };

/** Pollinations GET /account/balance */
export const PollinationsBalanceSchema = z.object({
    balance: z.number(),
    accountBalance: z.object({ total: z.number() }).optional(),
});

/** Pollinations GET /image/models (only the fields we read) */
export const PollinationsImageModelsSchema = z.array(
    z.object({
        name: z.string(),
        aliases: z.array(z.string()).optional(),
        pricing: z.object({ completionImageTokens: z.string().optional() }).optional(),
    })
);

/** Ollama GET /api/ps (only the fields we read) */
export const OllamaPsSchema = z.object({
    models: z.array(z.object({ name: z.string(), context_length: z.number().optional() })),
});

/** Hide API keys (OpenAI sk-…, Pollinations sk_…/pk_…) in any text we print */
export function maskSecrets(text: string): string {
    return text.replace(/\b([sp]k[-_])[A-Za-z0-9_-]{6,}/g, "$1…");
}

export function formatCheckResults(results: CheckResult[]): string[] {
    return results.map((result) => {
        const time = result.ms === undefined ? "" : ` (${(result.ms / 1000).toFixed(1)}s)`;
        return `${STATUS_ICONS[result.status]} ${result.name}${time}: ${maskSecrets(result.detail)}`;
    });
}

export function hasFailures(results: CheckResult[]): boolean {
    return results.some((result) => result.status === "fail");
}

/** Validate the text call: JSON that matches the sample schema */
export function checkTextOutput(output: string): Pick<CheckResult, "status" | "detail"> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(output);
    } catch {
        return { status: "fail", detail: `not JSON: ${output.slice(0, 120)}` };
    }
    const result = SAMPLE_PRODUCTS_SCHEMA.safeParse(parsed);
    if (!result.success) {
        return {
            status: "fail",
            detail: `JSON does not match the schema: ${result.error.message}`,
        };
    }
    const names = result.data.products.map((product) => product.name).join(", ");
    return { status: "pass", detail: `valid structured output (${names})` };
}

/** `http://localhost:11434/v1` → `http://localhost:11434` (native Ollama API) */
export function ollamaRootUrl(baseUrl: string): string {
    return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** Native API root and model of the configured Ollama (same defaults as the provider) */
export function ollamaTarget(config: ProviderConfig): { rootUrl: string; model: string } {
    const baseUrl = config.ollamaBaseUrl || PROVIDER_DEFAULTS.ollama.baseUrl || "";
    return {
        rootUrl: ollamaRootUrl(baseUrl),
        model: config.textModel || PROVIDER_DEFAULTS.ollama.textModel,
    };
}

/** Context length of a loaded model; "gemma4" is listed as "gemma4:latest" */
export function findLoadedContext(
    ps: z.infer<typeof OllamaPsSchema>,
    model: string
): number | null {
    const loaded = ps.models.find((m) => m.name === model || m.name === `${model}:latest`);
    return loaded?.context_length ?? null;
}

/** Secret key for the account endpoints: IMAGE_API_KEY, else AI_API_KEY (sk_ only) */
export function pollinationsSecretKey(config: ProviderConfig): string | undefined {
    return [config.imageApiKey, config.apiKey].find((key) => key?.startsWith("sk_"));
}

/** Image model to price, when Pollinations makes the images */
export function pollinationsImageModel(selection: ModelSelection): string | undefined {
    return selection.imageProvider === "pollinations" ? selection.imageModel : undefined;
}

/** Context of the loaded model; prompts above it are cut silently */
export function checkOllamaContext(contextLength: number | null, tokenLimit: number): CheckResult {
    const name = "Ollama context";
    if (contextLength === null) {
        return { name, status: "warn", detail: "model not loaded, context size unknown" };
    }
    if (contextLength < tokenLimit) {
        return {
            name,
            status: "warn",
            detail:
                `context is ${contextLength} tokens, below AI_TOKEN_LIMIT ${tokenLimit}: ` +
                "long prompts get cut. Raise OLLAMA_CONTEXT_LENGTH or lower AI_TOKEN_LIMIT " +
                "(docs/ollama.md)",
        };
    }
    return { name, status: "pass", detail: `context ${contextLength} tokens` };
}

/** Pollen per image of a model (by name or alias), null when the list has no price */
export function findImagePrice(
    models: z.infer<typeof PollinationsImageModelsSchema>,
    model: string
): number | null {
    const entry = models.find((m) => m.name === model || m.aliases?.includes(model));
    const price = Number(entry?.pricing?.completionImageTokens);
    return Number.isFinite(price) && price > 0 ? price : null;
}

/**
 * Usable pollen: the key's budget, capped by the account balance.
 * Warns when it does not cover the images of a default store.
 */
export function checkPollinationsFunds(
    balance: z.infer<typeof PollinationsBalanceSchema>,
    imagePrice: number | null
): CheckResult {
    const name = "Pollinations balance";
    const usable = Math.min(balance.balance, balance.accountBalance?.total ?? balance.balance);
    const pollen = `${usable.toFixed(3)} pollen usable`;
    if (imagePrice === null) return { name, status: "pass", detail: pollen };

    const images = Math.floor(usable / imagePrice);
    const detail = `${pollen}, about ${images} images at ${imagePrice} pollen each`;
    if (images < DEFAULT_STORE_IMAGES) {
        return {
            name,
            status: "warn",
            detail: `${detail}; a default store needs ~${DEFAULT_STORE_IMAGES}. Top up at https://enter.pollinations.ai`,
        };
    }
    return { name, status: "pass", detail };
}
