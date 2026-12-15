# Plan: Ollama provider (local text generation)

Status: done (2026-12-15). Ollama image generation was discontinued upstream, see docs/ollama.md (Limits).

## Goal

`AI_PROVIDER=ollama` hydrates catalogs with a model running on the local machine: no API key,
no cost. Plus docs that get a new user from "nothing installed" to a hydrated store.

## Research (verified 2026-12-15)

Sources: Ollama docs (Context7 `/ollama/ollama`), live runs against Ollama 0.40.21 on this Mac.

- **The existing text path works unchanged.** OpenAI SDK with
  `baseURL: "http://localhost:11434/v1"`, any `apiKey`, `zodResponseFormat(schema, name)`.
  Ollama copies a `json_schema` response format verbatim into its `format` field.
- **Live probe** (3 products, schema with a nullable field):

    | Model                                         | Time | Schema valid | Output tokens    |
    | --------------------------------------------- | ---- | ------------ | ---------------- |
    | `gemma4:26b`                                  | 20 s | yes          | 671              |
    | `qwen3.6:35b-a3b`                             | 50 s | yes          | 1,880 (thinking) |
    | `qwen3.6:35b-a3b`, `reasoning_effort: "none"` | 14 s | yes          | 181              |

- **`reasoning_effort: "none"` turns thinking off** (mapped to `think: false`). Always send it.
- **Context size cannot be set through the OpenAI API.** It comes from a Modelfile
  (`PARAMETER num_ctx …`) or the server default. Prompts longer than the context are cut
  silently, so `tokenLimit` must match the model's context.
- **Parallel requests:** `OLLAMA_NUM_PARALLEL`, default 1 (MLX on Metal picks a value from
  free memory). More parallel requests need more memory.
- **No images.** Ollama's API rejects image generation models (`400 "image generation models
  are not currently supported"`).

## Changes

1. **Types:** `"ollama"` in `AIProviderType` / `AI_PROVIDER_TYPES`; `PROVIDER_DEFAULTS.ollama`
   with `requiresApiKey: false`, `supportsImages: false`, a default model (decided after the
   benchmark below).
2. **Provider:** share the OpenAI-compatible chat code instead of a third copy
   (`OpenAICompatibleTextProvider` with base URL, key, model, extra params). `OllamaTextProvider`
   adds:
    - `OLLAMA_BASE_URL` (default `http://localhost:11434/v1`)
    - `reasoning_effort: "none"`
    - `maxConcurrency` from `AI_CONCURRENCY` (default 1, should match `OLLAMA_NUM_PARALLEL`)
    - `tokenLimit` from `AI_TOKEN_LIMIT` (default: a safe value for Ollama's default context)
    - a clear error when Ollama is not running (connection refused) or the model is not pulled
      (`ollama pull <model>` hint)
3. **Images:** for `ollama` the image provider defaults to `none`, not Pollinations (Pollinations
   needs a key now). `IMAGE_PROVIDER=openai|pollinations` with a key still works.
4. **Cost forecast:** "local, $0" for text; images as before.
5. **`generation.json` / template metadata:** record `ollama` + model like other providers.
6. **Surfaces:** nothing new, provider choice comes from env.

## Benchmark before writing the docs

Hydrate one 90-product store with `gemma4:26b` and `qwen3.6:35b-a3b` (64k context variants):

- does every call return valid JSON for the large schemas (products, categories, properties,
  prices, CMS)?
- total time, failures, retries
- text quality next to an OpenAI run
- result into `docs/model-benchmark-…md`, pick the default model

## Docs (`docs/ollama.md`, linked from README and AGENTS.md)

- install Ollama, pull a model, recommended models by RAM
- set the context size (Modelfile example), why it matters
- `.env` example (`AI_PROVIDER=ollama`, `AI_MODEL`, `IMAGE_PROVIDER=none` or a keyed provider)
- `OLLAMA_NUM_PARALLEL` + `AI_CONCURRENCY`
- expected times from the benchmark, limits (no images)
- `bun run provider:check` to test the setup (see `pollinations-provider-check.md`)

## Tests

- factory: `ollama` needs no key, defaults to images `none`, env overrides
- provider: sends `reasoning_effort: "none"`, base URL, connection error message (mock fetch)
- cost estimator: local text is $0

## Depends on

- `provider:check` from the Pollinations plan (nice to have, not blocking)
