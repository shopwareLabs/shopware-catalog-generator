import type { z } from "zod";

import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";

import type { ChatMessage, TextProvider, TokenUsage } from "../types/index.js";

import { logger } from "../utils/index.js";

/** Request fields a provider adds to every chat completion (e.g. reasoning_effort) */
export type ExtraRequestParams = Partial<
    Pick<OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, "reasoning_effort">
>;

export interface OpenAICompatibleOptions {
    name: string;
    apiKey: string;
    /** Undefined: the OpenAI API */
    baseUrl?: string;
    model: string;
    maxConcurrency: number;
    tokenLimit: number;
    requestParams?: ExtraRequestParams;
    /** Turns a failed request into the error to throw (log a tip, add a hint) */
    mapError?: (error: unknown) => unknown;
}

/**
 * Text provider for any chat completions API that speaks the OpenAI protocol
 * (OpenAI, Pollinations, Ollama). Sends Zod schemas as strict structured outputs
 * and counts the token usage of every call.
 */
export class OpenAICompatibleTextProvider implements TextProvider {
    private readonly client: OpenAI;
    private readonly model: string;
    private readonly requestParams: ExtraRequestParams;
    private readonly mapError: (error: unknown) => unknown;
    private readonly usage: TokenUsage = {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
    };

    readonly isSequential: boolean;
    readonly maxConcurrency: number;
    readonly name: string;
    readonly tokenLimit: number;

    constructor(options: OpenAICompatibleOptions) {
        this.client = new OpenAI({ apiKey: options.apiKey, baseURL: options.baseUrl });
        this.model = options.model;
        this.requestParams = options.requestParams ?? {};
        this.mapError = options.mapError ?? ((error) => error);
        this.name = options.name;
        this.maxConcurrency = options.maxConcurrency;
        this.isSequential = options.maxConcurrency === 1;
        this.tokenLimit = options.tokenLimit;
    }

    async generateCompletion(
        messages: ChatMessage[],
        schema?: z.ZodTypeAny,
        schemaName?: string
    ): Promise<string> {
        const requestOptions: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
            model: this.model,
            ...this.requestParams,
        };

        if (schema && schemaName) {
            requestOptions.response_format = zodResponseFormat(schema, schemaName);
        }

        try {
            const completion = await this.client.chat.completions.create(requestOptions);
            this.recordUsage(completion.usage);
            return completion.choices[0]?.message.content || "";
        } catch (error) {
            throw this.mapError(error);
        }
    }

    getUsage(): TokenUsage {
        return { ...this.usage };
    }

    private recordUsage(usage: OpenAI.CompletionUsage | undefined): void {
        if (!usage) return;

        const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? 0;
        this.usage.calls++;
        this.usage.inputTokens += usage.prompt_tokens;
        this.usage.outputTokens += usage.completion_tokens;
        this.usage.reasoningTokens += reasoningTokens;

        logger.debug(`${this.name} token usage`, {
            data: {
                model: this.model,
                inputTokens: usage.prompt_tokens,
                outputTokens: usage.completion_tokens,
                reasoningTokens,
            },
        });
    }
}
