# Providers Documentation

Internal documentation for AI agents working on the providers module.

## Overview

Providers abstract AI services for text and image generation. The module supports multiple backends with consistent interfaces.

## Interfaces

### TextProvider

```typescript
interface TextProvider {
    generateCompletion(
        messages: ChatMessage[],
        schema?: z.ZodTypeAny,
        schemaName?: string
    ): Promise<string>;
    readonly isSequential: boolean; // Rate limit handling
    readonly maxConcurrency: number; // Parallel processing limit
    readonly name: string;
    readonly tokenLimit: number; // For payload chunking
}
```

### ImageProvider

```typescript
interface ImageProvider {
    generateImage(prompt: string, options?: ImageGenerationOptions): Promise<string | null>;
    // Optional: edit an existing image (base64), used to recolour variant images. OpenAI only.
    editImage?(
        prompt: string,
        sourceBase64: string,
        options?: ImageGenerationOptions
    ): Promise<string | null>;
    readonly isSequential: boolean; // Rate limit handling
    readonly maxConcurrency: number; // Parallel processing limit
    readonly name: string;
}

interface ImageGenerationOptions {
    width?: number; // Desired width in pixels
    height?: number; // Desired height in pixels
}
```

Providers may ignore `width`/`height` if they use fixed sizes or prefer their own defaults.

## Available Providers

### Text Providers

| Provider              | Name           | maxConcurrency | Notes                         |
| --------------------- | -------------- | -------------- | ----------------------------- |
| OpenAI                | `openai`       | 5              | High rate limits              |
| Pollinations (sk\_\*) | `pollinations` | 5              | Limits per model, 429 retried |
| Ollama (local)        | `ollama`       | 1              | No key, `AI_CONCURRENCY`      |

### Image Providers

| Provider              | Name           | Model             | maxConcurrency | Notes                  |
| --------------------- | -------------- | ----------------- | -------------- | ---------------------- |
| OpenAI                | `openai`       | gpt-image-1-mini  | 10             | Cost-focused default   |
| Pollinations (sk\_\*) | `pollinations` | flux/klein/zimage | 5              | Direct base64 response |
| Local (sd-server)     | `local`        | server's model    | 1              | No key, edits, $0      |
| Noop                  | `none`         | -                 | 1              | Disabled (no images)   |

**OpenAI Image Notes:**

- Default model: `gpt-image-1-mini` (cost-efficient, fast)
- Available models include `gpt-image-1-mini`, `gpt-image-1.5`, `gpt-image-2`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` (`gpt-image-1` was shut down on 2026-10-23) (override via `IMAGE_MODEL`)
- Quality levels: `low` (default, cheapest), `medium`, `high`, `auto` (override via `IMAGE_QUALITY`)
- Supported sizes: `1024x1024`, `1536x1024` (landscape), `1024x1536` (portrait)
- Requests `output_format: "webp"` for smaller payloads (matches cache format)
- GPT image models always return base64 directly (no URL fetching needed)
- Image generation has retry logic (3 retries, 5s backoff)
- Concurrency is not a requests-per-minute guarantee; account image quotas vary by usage tier.
- Mini remains the default after the September 2026 live comparison: Flare improved detail but cost more. See [benchmark](../../docs/model-benchmark-2026-09-23.md).

**OpenAI Text Notes:**

- Default model: `gpt-6-luna` with `reasoning_effort: "none"` for catalog copy.
- `PROVIDER_DEFAULTS.openai.textModel` is shared by the factory and provider constructor.
- Chat Completions and strict Zod structured outputs remain unchanged.
- Other explicit models (including `AI_MODEL=gpt-4.1-2025-04-14`) do not receive a reasoning parameter.
- The 128,000-token limit remains a conservative batching budget, not Luna's full context window.
- Luna was much cheaper but slower than GPT-4.1 in the small live benchmark; do not promise a speedup.

**OpenAI Image Pricing (per image, 1536x1024):**

| Model            | Low    | Medium | High   |
| ---------------- | ------ | ------ | ------ |
| gpt-image-1-mini | $0.006 | $0.015 | $0.052 |
| gpt-image-1.5    | $0.011 | $0.019 | $0.065 |

All three text providers extend `OpenAICompatibleTextProvider` (`openai-compatible-provider.ts`):
one chat completions call with strict Zod structured outputs, token usage counting
(`getUsage()`), extra request fields (`reasoning_effort`) and an error hook (`mapError`) for
provider tips. `AI_CONCURRENCY` overrides `maxConcurrency` for every text provider.

**Ollama Notes:**

- OpenAI-compatible endpoint `OLLAMA_BASE_URL` (default `http://localhost:11434/v1`), no key.
- Always sends `reasoning_effort: "none"` (Ollama maps it to `think: false`). Thinking made
  qwen3.6 ~3.5x slower with no better JSON.
- `maxConcurrency` defaults to 1: Ollama answers one request at a time unless the server runs
  with `OLLAMA_NUM_PARALLEL`. Set `AI_CONCURRENCY` to the same value.
- `tokenLimit` defaults to 32000 (`AI_TOKEN_LIMIT`). The context size cannot be set through the
  OpenAI API; it comes from `OLLAMA_CONTEXT_LENGTH` or a Modelfile. Longer prompts are cut silently.
- No images: Ollama discontinued its experimental image generation after 0.32.5
  (https://github.com/ollama/ollama/issues/16876). Image models still list and pull, but
  `/api/generate` rejects them and `/v1/images/generations` is 404, so images default to `none`.
- "Connection error." and "404 model not found" are rethrown with a hint (`describeOllamaError`).
- The cost forecast prices Ollama text at $0.

**Local image Notes** (`local-image-provider.ts`):

- Any server with the OpenAI images API; tested with stable-diffusion.cpp `sd-server` and
  FLUX.2 Klein 4B (setup in [docs/ollama.md](../../docs/ollama.md)). No key, no `model` field.
- Uses `fetch`, not the OpenAI SDK: the SDK types only allow OpenAI's fixed sizes.
  `localImageSize()` keeps the requested aspect ratio, longest side `IMAGE_SIZE`, multiples of 16.
- Generations ask for WebP; edits send the source as multipart `image[]` and ask for PNG
  (`sd-server` edits only return PNG or JPEG).
- One image at a time (`maxConcurrency` 1), 10-minute timeout. A refused connection warns once
  on the CLI with the address; every failed image returns `null` like the other providers.
- `IMAGE_MODEL` is only a label for the forecast and `generation.json` (default `sd-server`).

## Factory

Providers are created via factory from environment variables:

```typescript
import { createProvidersFromEnv } from "./providers/index.js";

const { text, image } = createProvidersFromEnv();
```

## Environment Variables

Hosted providers need an API key (Ollama does not). Pollinations needs a **secret key** (`sk_`) from
[enter.pollinations.ai/keys](https://enter.pollinations.ai/keys), for text and images:

- Text and images are billed in pollen (account balance or the key's budget).
  `GET https://gen.pollinations.ai/account/key` and `/account/balance` show the key and balance
  without generating anything.
- `pk_` keys are app keys (OAuth client ID of Pollinations Pay). Requests with one get 401, so
  the factory throws when `AI_API_KEY` or `IMAGE_API_KEY` starts with `pk_`.
- Requests without a key get 401 too. Pollinations images without a secret key are disabled
  with a warning (`NoOpImageProvider`).
- The image key is sent as `Authorization: Bearer`, never as `?key=` (URLs end up in logs).

```env
AI_PROVIDER=pollinations|openai|ollama   # github-models was retired 2026-07-30 and now throws
AI_API_KEY=xxx  # Required for all providers except ollama
AI_MODEL=gpt-6-luna  # OpenAI default; optional override (Ollama: qwen3.6:35b-a3b)
OLLAMA_BASE_URL=http://localhost:11434/v1  # Ollama only
AI_CONCURRENCY=1     # Optional: parallel text requests (default OpenAI/Pollinations 5, Ollama 1)
AI_TOKEN_LIMIT=32000 # Ollama only: batching budget, must fit the model's context

IMAGE_PROVIDER=pollinations|openai|local|none
IMAGE_BASE_URL=http://127.0.0.1:1234/v1  # local only
IMAGE_SIZE=768                           # local only: longest side, aspect ratio kept
IMAGE_API_KEY=xxx
IMAGE_MODEL=gpt-image-1-mini|gpt-image-2.5-flare  # For OpenAI; flux|klein|zimage for Pollinations
IMAGE_QUALITY=low|medium|high|auto  # OpenAI only, default: low
```

## Adding a New Provider

1. Create `src/providers/my-provider.ts`:

```typescript
import type { TextProvider, ImageProvider } from "../types/index.js";

export class MyTextProvider implements TextProvider {
    readonly name = "my-provider";
    readonly isSequential = false;
    readonly maxConcurrency = 5;
    readonly tokenLimit = 8000;

    async generateCompletion(messages: ChatMessage[], schema?: z.ZodTypeAny): Promise<string> {
        // Implementation
    }
}
```

2. Add to factory in `src/providers/factory.ts`:

```typescript
case "my-provider":
    return new MyTextProvider(apiKey, model);
```

3. Add type to `AIProviderType` in `src/types/providers.ts`:

```typescript
export type AIProviderType = "openai" | "pollinations" | "ollama" | "my-provider";
```

4. Export from `src/providers/index.ts`

## Rate Limit Handling

Providers with rate limits should set `isSequential: true` or low `maxConcurrency`.

The application uses `executeWithRetry()` for automatic retry on 429 errors:

- Exponential backoff: 10s → 20s → 40s → 80s → 160s
- Max 5 retries
- Handles provider rate limits (e.g. Pollinations' per-model limits)
