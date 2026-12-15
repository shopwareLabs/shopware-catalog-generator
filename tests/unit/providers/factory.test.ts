import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { ImageProvider, ProviderConfig } from "../../../src/types/index.js";
import type { LogOptions } from "../../../src/utils/index.js";

import {
    createProviders,
    parseAIProvider,
    parseImageProvider,
    parsePositiveInteger,
    providerConfigFromEnv,
    resolveModelSelection,
} from "../../../src/providers/factory.js";
import { LocalImageProvider } from "../../../src/providers/local-image-provider.js";
import { NoOpImageProvider } from "../../../src/providers/noop-provider.js";
import { OllamaTextProvider } from "../../../src/providers/ollama-provider.js";
import { OpenAIImageProvider } from "../../../src/providers/openai-provider.js";
import { PollinationsImageProvider } from "../../../src/providers/pollinations-provider.js";
import { DEFAULT_POLLINATIONS_IMAGE_MODEL } from "../../../src/types/index.js";
import { logger } from "../../../src/utils/index.js";

interface CreatedImage {
    image: ImageProvider;
    /** Log lines other than the provider summary lines */
    infos: string[];
    warns: string[];
}

/** Record info lines; lines that are not CLI output get a "file: " prefix */
function recordInfos(infos: string[]): void {
    spyOn(logger, "info").mockImplementation((message: string, options?: LogOptions) => {
        infos.push(options?.cli === true ? message : `file: ${message}`);
    });
}

function createImage(config: ProviderConfig): CreatedImage {
    const infos: string[] = [];
    const warns: string[] = [];
    recordInfos(infos);
    spyOn(logger, "warn").mockImplementation((message: string) => {
        warns.push(message);
    });
    const { image } = createProviders(config);
    const summary = (m: string): boolean =>
        m.startsWith("Text provider: ") || m.startsWith("Image provider: ");
    return { image, infos: infos.filter((m) => !summary(m)), warns };
}

describe("createProviders image provider", () => {
    afterEach(() => {
        mock.restore();
    });

    test("OpenAI images use the image key or the main key, with model and quality", () => {
        const own = createImage({ aiProvider: "openai", apiKey: "sk-main", imageApiKey: "sk-img" });
        expect(own.image).toBeInstanceOf(OpenAIImageProvider);
        expect(own.image).toMatchObject({ model: "gpt-image-1-mini", quality: "low" });
        expect(own.warns).toEqual([]);
        expect(own.infos).toEqual([]);

        const main = createImage({
            aiProvider: "openai",
            apiKey: "sk-main",
            imageModel: "gpt-image-1.5",
            imageQuality: "high",
        });
        expect(main.image).toMatchObject({ model: "gpt-image-1.5", quality: "high" });
    });

    test("an explicit OpenAI image provider falls back to the main key", () => {
        const { image, warns } = createImage({
            aiProvider: "pollinations",
            apiKey: "sk_x",
            imageProvider: "openai",
            imageApiKey: "",
        });
        expect(image).toBeInstanceOf(OpenAIImageProvider);
        expect(warns).toEqual([]);
    });

    test("summary lines name the providers", () => {
        const infos: string[] = [];
        recordInfos(infos);
        createProviders({ aiProvider: "openai", apiKey: "sk-x", imageProvider: "none" });
        expect(infos).toEqual([
            "Text provider: openai (sequential: false)",
            "Image provider: none (sequential: false)",
        ]);
    });

    test("Pollinations uses an explicit image key without a log line", () => {
        const { image, infos } = createImage({
            aiProvider: "pollinations",
            apiKey: "sk_main",
            imageApiKey: "sk_img",
            imageModel: "klein",
        });
        expect(image).toBeInstanceOf(PollinationsImageProvider);
        expect(image).toMatchObject({ apiKey: "sk_img", model: "klein" });
        expect(infos).toEqual([]);
    });

    test("Pollinations passes sk_ keys through and uses the default model", () => {
        const { image, infos } = createImage({ aiProvider: "pollinations", apiKey: "sk_main" });
        expect(image).toMatchObject({ apiKey: "sk_main", model: DEFAULT_POLLINATIONS_IMAGE_MODEL });
        expect(infos).toEqual([]);
    });

    test("Pollinations app keys (pk_) fail before the first request", () => {
        expect(() => createImage({ aiProvider: "pollinations", apiKey: "pk_main" })).toThrow(
            "AI_API_KEY is a Pollinations app key (pk_)"
        );
        expect(() =>
            createImage({
                aiProvider: "openai",
                apiKey: "sk-openai",
                imageProvider: "pollinations",
                imageApiKey: "pk_img",
            })
        ).toThrow("IMAGE_API_KEY is a Pollinations app key (pk_)");
    });

    test("Pollinations images without a secret key are disabled with a warning", () => {
        const { image, warns } = createImage({
            aiProvider: "openai",
            apiKey: "sk-openai",
            imageProvider: "pollinations",
        });
        expect(image).toBeInstanceOf(NoOpImageProvider);
        expect(warns).toEqual([
            "Pollinations images need a secret key (sk_). Set IMAGE_API_KEY or " +
                "IMAGE_PROVIDER=none. Images are disabled.",
        ]);
    });

    test("IMAGE_PROVIDER=none disables images", () => {
        const { image } = createImage({
            aiProvider: "openai",
            apiKey: "sk-x",
            imageProvider: "none",
        });
        expect(image).toBeInstanceOf(NoOpImageProvider);
    });
});

describe("resolveModelSelection", () => {
    test("OpenAI defaults to gpt-6-luna text and gpt-image-1-mini low quality images", () => {
        const selection = resolveModelSelection({ aiProvider: "openai", apiKey: "sk-test" });

        expect(selection).toEqual({
            textProvider: "openai",
            textModel: "gpt-6-luna",
            imageProvider: "openai",
            imageModel: "gpt-image-1-mini",
            imageQuality: "low",
        });
    });

    test("respects model and quality overrides", () => {
        const selection = resolveModelSelection({
            aiProvider: "openai",
            apiKey: "sk-test",
            textModel: "gpt-5.4-nano",
            imageModel: "gpt-image-1.5",
            imageQuality: "medium",
        });

        expect(selection.textModel).toBe("gpt-5.4-nano");
        expect(selection.imageModel).toBe("gpt-image-1.5");
        expect(selection.imageQuality).toBe("medium");
    });

    test("OpenAI images without any API key are disabled", () => {
        const selection = resolveModelSelection({ aiProvider: "openai" });

        expect(selection.imageProvider).toBe("none");
    });

    test("explicit IMAGE_PROVIDER=none disables images", () => {
        const selection = resolveModelSelection({
            aiProvider: "openai",
            apiKey: "sk-test",
            imageProvider: "none",
        });

        expect(selection.imageProvider).toBe("none");
        expect(selection.imageModel).toBeUndefined();
    });

    test("Pollinations images need a secret key", () => {
        const secret = resolveModelSelection({ aiProvider: "pollinations", apiKey: "sk_abc" });
        const appKey = resolveModelSelection({ aiProvider: "pollinations", apiKey: "pk_abc" });
        const noKey = resolveModelSelection({ aiProvider: "pollinations" });

        expect(secret.imageProvider).toBe("pollinations");
        expect(secret.imageModel).toBe(DEFAULT_POLLINATIONS_IMAGE_MODEL);
        expect(appKey.imageProvider).toBe("none");
        expect(noKey.imageProvider).toBe("none");
        expect(noKey.imageModel).toBeUndefined();
    });

    test("an explicit image API key enables Pollinations images", () => {
        const selection = resolveModelSelection({
            aiProvider: "openai",
            apiKey: "sk-openai",
            imageProvider: "pollinations",
            imageApiKey: "sk_img",
            imageModel: "zimage",
        });

        expect(selection.imageProvider).toBe("pollinations");
        expect(selection.imageModel).toBe("zimage");
    });
});

describe("parseAIProvider", () => {
    test("defaults to Pollinations when AI_PROVIDER is unset", () => {
        expect(parseAIProvider(undefined)).toBe("pollinations");
        expect(parseAIProvider("")).toBe("pollinations");
    });

    test("accepts supported providers", () => {
        expect(parseAIProvider("openai")).toBe("openai");
        expect(parseAIProvider("pollinations")).toBe("pollinations");
        expect(parseAIProvider("ollama")).toBe("ollama");
    });

    test("explains that GitHub Models is retired", () => {
        expect(() => parseAIProvider("github-models")).toThrow(/retired/);
    });

    test("rejects unknown providers", () => {
        expect(() => parseAIProvider("foo")).toThrow(/Unknown AI_PROVIDER "foo"/);
    });
});

describe("PollinationsImageProvider", () => {
    test("uses the same default model as the factory", () => {
        expect(new PollinationsImageProvider("sk_x")).toMatchObject({
            model: DEFAULT_POLLINATIONS_IMAGE_MODEL,
        });
    });
});

describe("Ollama", () => {
    afterEach(() => {
        mock.restore();
    });

    test("needs no API key and disables images by default", () => {
        const { image } = createImage({ aiProvider: "ollama" });
        expect(image).toBeInstanceOf(NoOpImageProvider);
        expect(resolveModelSelection({ aiProvider: "ollama" })).toEqual({
            textProvider: "ollama",
            textModel: "qwen3.6:35b-a3b",
            imageProvider: "none",
        });
    });

    test("runs one request at a time with the default batching budget", () => {
        recordInfos([]);
        const { text } = createProviders({ aiProvider: "ollama" });
        expect(text).toBeInstanceOf(OllamaTextProvider);
        expect(text).toMatchObject({
            name: "ollama",
            maxConcurrency: 1,
            isSequential: true,
            tokenLimit: 32000,
        });
    });

    test("takes concurrency and token limit overrides", () => {
        recordInfos([]);
        const { text } = createProviders({
            aiProvider: "ollama",
            textModel: "qwen3.6:35b-a3b",
            textConcurrency: 2,
            textTokenLimit: 60000,
        });
        expect(text).toMatchObject({ maxConcurrency: 2, isSequential: false, tokenLimit: 60000 });
    });

    test("an image provider with a key still works next to Ollama text", () => {
        const { image } = createImage({
            aiProvider: "ollama",
            imageProvider: "pollinations",
            imageApiKey: "sk_img",
        });
        expect(image).toBeInstanceOf(PollinationsImageProvider);
    });
});

describe("AI_CONCURRENCY for hosted providers", () => {
    afterEach(() => {
        mock.restore();
    });

    test("overrides the default concurrency", () => {
        recordInfos([]);
        const config: ProviderConfig = {
            aiProvider: "openai",
            apiKey: "sk-test",
            imageProvider: "none",
        };
        expect(createProviders(config).text.maxConcurrency).toBe(5);
        expect(createProviders({ ...config, textConcurrency: 2 }).text.maxConcurrency).toBe(2);
        const pollinations = createProviders({
            aiProvider: "pollinations",
            apiKey: "sk_test",
            imageProvider: "none",
            textConcurrency: 1,
        }).text;
        expect(pollinations).toMatchObject({ maxConcurrency: 1, isSequential: true });
    });
});

describe("providerConfigFromEnv", () => {
    const keys = [
        "AI_PROVIDER",
        "OLLAMA_BASE_URL",
        "AI_CONCURRENCY",
        "AI_TOKEN_LIMIT",
        "IMAGE_PROVIDER",
        "IMAGE_BASE_URL",
        "IMAGE_SIZE",
    ] as const;
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

    afterEach(() => {
        for (const key of keys) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });

    test("reads the Ollama endpoint, concurrency and token limit", () => {
        process.env.AI_PROVIDER = "ollama";
        process.env.OLLAMA_BASE_URL = "http://gpu-box:11434/v1";
        process.env.AI_CONCURRENCY = "3";
        process.env.AI_TOKEN_LIMIT = "60000";
        expect(providerConfigFromEnv()).toMatchObject({
            aiProvider: "ollama",
            ollamaBaseUrl: "http://gpu-box:11434/v1",
            textConcurrency: 3,
            textTokenLimit: 60000,
        });
    });

    test("reads the local image server and size", () => {
        process.env.IMAGE_PROVIDER = "local";
        process.env.IMAGE_BASE_URL = "http://gpu-box:1234/v1";
        process.env.IMAGE_SIZE = "1024";
        expect(providerConfigFromEnv()).toMatchObject({
            imageProvider: "local",
            imageBaseUrl: "http://gpu-box:1234/v1",
            imageSize: 1024,
        });
    });

    test("rejects an unknown IMAGE_PROVIDER", () => {
        process.env.IMAGE_PROVIDER = "sdcpp";
        expect(() => providerConfigFromEnv()).toThrow(
            'Unknown IMAGE_PROVIDER "sdcpp". Use one of: openai, pollinations, local, none.'
        );
    });

    test("rejects an invalid AI_CONCURRENCY", () => {
        process.env.AI_CONCURRENCY = "0";
        expect(() => providerConfigFromEnv()).toThrow(/AI_CONCURRENCY must be a whole number/);
    });
});

describe("parseImageProvider", () => {
    test("is undefined when unset, so AI_PROVIDER decides", () => {
        expect(parseImageProvider(undefined)).toBeUndefined();
        expect(parseImageProvider("")).toBeUndefined();
    });

    test("accepts every image provider", () => {
        expect(parseImageProvider("local")).toBe("local");
        expect(parseImageProvider("none")).toBe("none");
    });
});

describe("local images", () => {
    afterEach(() => {
        mock.restore();
    });

    test("work with Ollama text and need no key", () => {
        const { image, warns } = createImage({ aiProvider: "ollama", imageProvider: "local" });
        expect(image).toBeInstanceOf(LocalImageProvider);
        expect(warns).toEqual([]);
        expect(resolveModelSelection({ aiProvider: "ollama", imageProvider: "local" })).toEqual({
            textProvider: "ollama",
            textModel: "qwen3.6:35b-a3b",
            imageProvider: "local",
            imageModel: "sd-server",
        });
    });

    test("record IMAGE_MODEL as the model name", () => {
        expect(
            resolveModelSelection({
                aiProvider: "ollama",
                imageProvider: "local",
                imageModel: "flux2-klein-4b",
            }).imageModel
        ).toBe("flux2-klein-4b");
    });
});

describe("parsePositiveInteger", () => {
    test("is undefined when unset or empty", () => {
        expect(parsePositiveInteger(undefined, "X")).toBeUndefined();
        expect(parsePositiveInteger(" ", "X")).toBeUndefined();
    });

    test("parses whole numbers of at least 1", () => {
        expect(parsePositiveInteger("1", "X")).toBe(1);
        expect(parsePositiveInteger("32000", "X")).toBe(32000);
    });

    test.each(["0", "-2", "1.5", "abc"])("rejects %s", (value) => {
        expect(() => parsePositiveInteger(value, "AI_TOKEN_LIMIT")).toThrow(
            `AI_TOKEN_LIMIT must be a whole number of at least 1, got "${value}".`
        );
    });
});
