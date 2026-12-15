import { describe, expect, test } from "bun:test";

import {
    checkOllamaContext,
    checkPollinationsFunds,
    checkTextOutput,
    DEFAULT_STORE_IMAGES,
    findImagePrice,
    findLoadedContext,
    formatCheckResults,
    hasFailures,
    maskSecrets,
    ollamaRootUrl,
    ollamaTarget,
    pollinationsImageModel,
    pollinationsSecretKey,
} from "../../../scripts/provider-checks.js";

describe("maskSecrets", () => {
    test("hides OpenAI and Pollinations keys", () => {
        expect(maskSecrets("key sk-proj-abcdef123456 used")).toBe("key sk-… used");
        expect(maskSecrets("Bearer sk_U69abcdefgh")).toBe("Bearer sk_…");
        expect(maskSecrets("app key pk_abcdefgh")).toBe("app key pk_…");
    });

    test("leaves short words and other text alone", () => {
        expect(maskSecrets("task_done sk-1 desk_lamp")).toBe("task_done sk-1 desk_lamp");
    });
});

describe("formatCheckResults / hasFailures", () => {
    test("one line per check with icon, time and masked detail", () => {
        const lines = formatCheckResults([
            { name: "Text", status: "pass", detail: "ok", ms: 1234 },
            { name: "Image", status: "skip", detail: "disabled" },
            { name: "Key", status: "fail", detail: "401 for sk_abcdefghij" },
        ]);
        expect(lines).toEqual(["✓ Text (1.2s): ok", "⊘ Image: disabled", "✗ Key: 401 for sk_…"]);
    });

    test("fails only when a check failed", () => {
        expect(hasFailures([{ name: "a", status: "warn", detail: "" }])).toBe(false);
        expect(hasFailures([{ name: "a", status: "fail", detail: "" }])).toBe(true);
    });
});

describe("checkTextOutput", () => {
    test("passes valid structured output and lists the names", () => {
        const output = JSON.stringify({
            products: [
                { name: "Mug", description: "A mug.", weightKg: 0.3 },
                { name: "Vase", description: "A vase.", weightKg: null },
            ],
        });
        expect(checkTextOutput(output)).toEqual({
            status: "pass",
            detail: "valid structured output (Mug, Vase)",
        });
    });

    test("fails for text that is not JSON", () => {
        expect(checkTextOutput("Sure! Here are products")).toMatchObject({ status: "fail" });
        expect(checkTextOutput("Sure!").detail).toStartWith("not JSON");
    });

    test("fails for JSON with the wrong shape", () => {
        const result = checkTextOutput(JSON.stringify({ products: [{ name: "Mug" }] }));
        expect(result.status).toBe("fail");
        expect(result.detail).toStartWith("JSON does not match the schema");
    });
});

describe("ollamaRootUrl", () => {
    test("drops the OpenAI-compatible /v1 suffix", () => {
        expect(ollamaRootUrl("http://localhost:11434/v1")).toBe("http://localhost:11434");
        expect(ollamaRootUrl("http://gpu-box:11434/v1/")).toBe("http://gpu-box:11434");
        expect(ollamaRootUrl("http://gpu-box:11434")).toBe("http://gpu-box:11434");
    });
});

describe("checkOllamaContext", () => {
    test("passes when the context fits the token limit", () => {
        expect(checkOllamaContext(32768, 32000)).toMatchObject({ status: "pass" });
    });

    test("warns when prompts would be cut", () => {
        const result = checkOllamaContext(4096, 32000);
        expect(result.status).toBe("warn");
        expect(result.detail).toContain("OLLAMA_CONTEXT_LENGTH");
    });

    test("warns when the model is not loaded", () => {
        expect(checkOllamaContext(null, 32000)).toMatchObject({ status: "warn" });
    });
});

describe("findImagePrice", () => {
    const models = [
        {
            name: "tongyi-mai/z-image-turbo",
            aliases: ["zimage"],
            pricing: { completionImageTokens: "0.004" },
        },
        { name: "flux" },
    ];

    test("finds a model by name or alias", () => {
        expect(findImagePrice(models, "zimage")).toBe(0.004);
        expect(findImagePrice(models, "tongyi-mai/z-image-turbo")).toBe(0.004);
    });

    test("is null for unknown models and models without a price", () => {
        expect(findImagePrice(models, "flux")).toBeNull();
        expect(findImagePrice(models, "missing")).toBeNull();
    });
});

describe("checkPollinationsFunds", () => {
    test("caps the key budget by the account balance", () => {
        const result = checkPollinationsFunds(
            { balance: 2.376, accountBalance: { total: 0.137 } },
            0.004
        );
        expect(result.status).toBe("warn");
        expect(result.detail).toStartWith("0.137 pollen usable, about 34 images");
    });

    test("passes when a default store fits", () => {
        const result = checkPollinationsFunds({ balance: 10 }, 0.004);
        expect(result).toMatchObject({ status: "pass" });
        expect(result.detail).toContain(`about 2500 images`);
        expect(DEFAULT_STORE_IMAGES).toBeLessThan(2500);
    });

    test("only shows the balance without an image price", () => {
        expect(checkPollinationsFunds({ balance: 0.5 }, null)).toEqual({
            name: "Pollinations balance",
            status: "pass",
            detail: "0.500 pollen usable",
        });
    });
});

describe("ollamaTarget", () => {
    test("uses the provider defaults", () => {
        expect(ollamaTarget({ aiProvider: "ollama" })).toEqual({
            rootUrl: "http://localhost:11434",
            model: "qwen3.6:35b-a3b",
        });
    });

    test("uses OLLAMA_BASE_URL and AI_MODEL", () => {
        expect(
            ollamaTarget({
                aiProvider: "ollama",
                ollamaBaseUrl: "http://gpu-box:11434/v1",
                textModel: "qwen3.6:35b-a3b",
            })
        ).toEqual({ rootUrl: "http://gpu-box:11434", model: "qwen3.6:35b-a3b" });
    });
});

describe("findLoadedContext", () => {
    const ps = {
        models: [
            { name: "gemma4:latest", context_length: 8192 },
            { name: "qwen3.6:35b-a3b", context_length: 32768 },
            { name: "old:1b" },
        ],
    };

    test("finds a model by full name or without the latest tag", () => {
        expect(findLoadedContext(ps, "qwen3.6:35b-a3b")).toBe(32768);
        expect(findLoadedContext(ps, "gemma4")).toBe(8192);
    });

    test("is null when the model is not loaded or reports no context", () => {
        expect(findLoadedContext(ps, "llama9")).toBeNull();
        expect(findLoadedContext(ps, "old:1b")).toBeNull();
    });
});

describe("pollinationsSecretKey", () => {
    test("prefers the image key, accepts only sk_ keys", () => {
        expect(
            pollinationsSecretKey({
                aiProvider: "openai",
                apiKey: "sk-openai",
                imageApiKey: "sk_img",
            })
        ).toBe("sk_img");
        expect(pollinationsSecretKey({ aiProvider: "pollinations", apiKey: "sk_main" })).toBe(
            "sk_main"
        );
        expect(
            pollinationsSecretKey({ aiProvider: "openai", apiKey: "sk-openai" })
        ).toBeUndefined();
    });
});

describe("pollinationsImageModel", () => {
    test("only for Pollinations images", () => {
        expect(
            pollinationsImageModel({
                textProvider: "pollinations",
                textModel: "openai",
                imageProvider: "pollinations",
                imageModel: "zimage",
            })
        ).toBe("zimage");
        expect(
            pollinationsImageModel({
                textProvider: "pollinations",
                textModel: "openai",
                imageProvider: "none",
            })
        ).toBeUndefined();
    });
});
