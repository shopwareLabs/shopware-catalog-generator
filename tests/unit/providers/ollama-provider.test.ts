import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import OpenAI from "openai";
import { z } from "zod";

import { describeOllamaError, OllamaTextProvider } from "../../../src/providers/ollama-provider.js";

describe("OllamaTextProvider", () => {
    const requests: Request[] = [];
    let responseBody: unknown;
    let responseStatus: number;
    let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

    beforeEach(() => {
        requests.length = 0;
        responseStatus = 200;
        responseBody = {
            choices: [{ message: { content: '{"name":"Lamp"}' } }],
            usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        };
        const mockFetch = Object.assign(
            async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
                const request =
                    input instanceof Request
                        ? new Request(input, init)
                        : new Request(input.toString(), init);
                requests.push(request);
                return Response.json(responseBody, { status: responseStatus });
            },
            { preconnect: globalThis.fetch.preconnect }
        );
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(mockFetch);
    });

    afterEach(() => {
        fetchSpy.mockRestore();
    });

    function firstRequest(): Request {
        const request = requests[0];
        if (!request) throw new Error("The SDK did not send a request");
        return request;
    }

    test("sends the model with thinking off and the schema to the local endpoint", async () => {
        const provider = new OllamaTextProvider("qwen3.6:35b-a3b");
        const content = await provider.generateCompletion(
            [{ role: "user", content: "Name a lamp" }],
            z.object({ name: z.string() }),
            "product"
        );

        expect(content).toBe('{"name":"Lamp"}');
        const request = firstRequest();
        expect(request.url).toBe("http://localhost:11434/v1/chat/completions");
        expect(await request.json()).toMatchObject({
            model: "qwen3.6:35b-a3b",
            reasoning_effort: "none",
            messages: [{ role: "user", content: "Name a lamp" }],
            response_format: { type: "json_schema", json_schema: { name: "product" } },
        });
    });

    test("uses a custom base URL", async () => {
        await new OllamaTextProvider("gemma4:26b", {
            baseUrl: "http://gpu-box:11434/v1",
        }).generateCompletion([]);

        expect(firstRequest().url).toBe("http://gpu-box:11434/v1/chat/completions");
    });

    test("counts token usage", async () => {
        const provider = new OllamaTextProvider();
        await provider.generateCompletion([]);
        await provider.generateCompletion([]);

        expect(provider.getUsage()).toEqual({
            calls: 2,
            inputTokens: 240,
            outputTokens: 60,
            reasoningTokens: 0,
        });
    });

    test("explains a model that is not pulled", async () => {
        responseStatus = 404;
        responseBody = { error: { message: "model 'tiny:1b' not found", type: "api_error" } };

        await expect(new OllamaTextProvider("tiny:1b").generateCompletion([])).rejects.toThrow(
            'Ollama has no model "tiny:1b". Run "ollama pull tiny:1b"'
        );
    });
});

describe("describeOllamaError", () => {
    const baseUrl = "http://localhost:11434/v1";

    test("explains a server that is not running", () => {
        const cause = new OpenAI.APIConnectionError({ cause: new Error("ECONNREFUSED") });
        const error = describeOllamaError(cause, baseUrl, "gemma4:26b");

        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toContain(`Cannot reach Ollama at ${baseUrl}`);
        expect(error).toHaveProperty("cause", cause);
    });

    test("keeps timeouts as they are", () => {
        const timeout = new OpenAI.APIConnectionTimeoutError();
        expect(describeOllamaError(timeout, baseUrl, "gemma4:26b")).toBe(timeout);
    });

    test("keeps other errors as they are", () => {
        const other = new Error("boom");
        expect(describeOllamaError(other, baseUrl, "gemma4:26b")).toBe(other);
    });
});
