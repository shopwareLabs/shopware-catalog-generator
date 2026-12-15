/**
 * bun run provider:check [--text-only]
 *
 * Checks the configured AI providers (same env as hydration) with one structured text call
 * and one small image, plus provider specifics: Pollinations balance, Ollama context size.
 * Never prints keys. Exits 1 when a check fails.
 */
import type {
    ImageProvider,
    ModelSelection,
    ProviderConfig,
    TextProvider,
} from "../src/types/index.js";

import {
    createProviders,
    providerConfigFromEnv,
    resolveModelSelection,
} from "../src/providers/index.js";
import {
    type CheckResult,
    checkOllamaContext,
    checkPollinationsFunds,
    checkTextOutput,
    findImagePrice,
    findLoadedContext,
    formatCheckResults,
    hasFailures,
    maskSecrets,
    OllamaPsSchema,
    ollamaTarget,
    PollinationsBalanceSchema,
    PollinationsImageModelsSchema,
    pollinationsImageModel,
    pollinationsSecretKey,
    SAMPLE_PRODUCTS_PROMPT,
    SAMPLE_PRODUCTS_SCHEMA,
} from "./provider-checks.js";

const POLLINATIONS_API = "https://gen.pollinations.ai";

function errorText(error: unknown): string {
    return maskSecrets(error instanceof Error ? error.message : String(error));
}

async function timed(
    name: string,
    run: () => Promise<Pick<CheckResult, "status" | "detail">>
): Promise<CheckResult> {
    const start = Date.now();
    try {
        return { name, ...(await run()), ms: Date.now() - start };
    } catch (error) {
        return { name, status: "fail", detail: errorText(error), ms: Date.now() - start };
    }
}

function checkText(text: TextProvider, selection: ModelSelection): Promise<CheckResult> {
    return timed(`Text (${selection.textProvider} / ${selection.textModel})`, async () => {
        const output = await text.generateCompletion(
            [{ role: "user", content: SAMPLE_PRODUCTS_PROMPT }],
            SAMPLE_PRODUCTS_SCHEMA,
            "products"
        );
        return checkTextOutput(output);
    });
}

async function checkImage(
    image: ImageProvider,
    selection: ModelSelection,
    textOnly: boolean
): Promise<CheckResult> {
    const name = `Image (${selection.imageProvider}${selection.imageModel ? ` / ${selection.imageModel}` : ""})`;
    if (selection.imageProvider === "none") {
        return { name, status: "skip", detail: "images disabled (IMAGE_PROVIDER=none or no key)" };
    }
    if (textOnly) return { name, status: "skip", detail: "--text-only" };
    return timed(name, async () => {
        const base64 = await image.generateImage(
            "A plain white ceramic mug on a white background",
            {
                width: 512,
                height: 512,
            }
        );
        if (!base64) return { status: "fail", detail: "no image returned (see logs/)" };
        const kb = Math.round((base64.length * 3) / 4 / 1024);
        return { status: "pass", detail: `${kb} KB image` };
    });
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    return response.json();
}

async function checkOllama(config: ProviderConfig, text: TextProvider): Promise<CheckResult> {
    const target = ollamaTarget(config);
    try {
        const ps = OllamaPsSchema.parse(await fetchJson(`${target.rootUrl}/api/ps`));
        return checkOllamaContext(findLoadedContext(ps, target.model), text.tokenLimit);
    } catch (error) {
        return { name: "Ollama context", status: "warn", detail: errorText(error) };
    }
}

async function fetchImagePrice(model: string | undefined): Promise<number | null> {
    if (!model) return null;
    const models = PollinationsImageModelsSchema.parse(
        await fetchJson(`${POLLINATIONS_API}/image/models`)
    );
    return findImagePrice(models, model);
}

async function checkPollinations(
    config: ProviderConfig,
    selection: ModelSelection
): Promise<CheckResult> {
    const key = pollinationsSecretKey(config);
    if (!key) return { name: "Pollinations balance", status: "skip", detail: "no sk_ key" };
    try {
        const balance = PollinationsBalanceSchema.parse(
            await fetchJson(`${POLLINATIONS_API}/account/balance`, {
                Authorization: `Bearer ${key}`,
            })
        );
        return checkPollinationsFunds(
            balance,
            await fetchImagePrice(pollinationsImageModel(selection))
        );
    } catch (error) {
        return { name: "Pollinations balance", status: "fail", detail: errorText(error) };
    }
}

function usesPollinations(selection: ModelSelection): boolean {
    return selection.textProvider === "pollinations" || selection.imageProvider === "pollinations";
}

async function main(): Promise<void> {
    const textOnly = process.argv.includes("--text-only");
    const config = providerConfigFromEnv();
    const selection = resolveModelSelection(config);
    const { text, image } = createProviders(config);

    const results: CheckResult[] = [await checkText(text, selection)];
    if (selection.textProvider === "ollama") results.push(await checkOllama(config, text));
    if (usesPollinations(selection)) results.push(await checkPollinations(config, selection));
    results.push(await checkImage(image, selection, textOnly));

    console.log("");
    formatCheckResults(results).forEach((line) => console.log(line));
    process.exit(hasFailures(results) ? 1 : 0);
}

main().catch((error: unknown) => {
    console.error(`✗ ${errorText(error)}`);
    process.exit(1);
});
