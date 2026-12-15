# Local models with Ollama

`AI_PROVIDER=ollama` writes the catalog text (categories, products, properties, prices, CMS
pages, translations) with a model running on your own machine. No API key, no cost, nothing
leaves the machine. Ollama cannot generate images: images are off unless you add a hosted
image provider.

## 1. Install Ollama and pull a model

Install Ollama from [ollama.com/download](https://ollama.com/download), then pull a model:

```bash
ollama pull qwen3.6:35b-a3b
ollama list            # shows the models you can use as AI_MODEL
```

Tested models (Apple Silicon, MLX runner, 32k context, see the benchmark below):

| Model             | Memory while loaded | Notes                                 |
| ----------------- | ------------------- | ------------------------------------- |
| `qwen3.6:35b-a3b` | 23 GB               | Default. Thinking is turned off by us |
| `gemma4:26b`      | 16 GB               | Less memory, slower, shorter texts    |

Other chat models work if they return valid JSON for the structured-output schemas;
`bun run provider:check` tells you quickly.

## 2. Context size

A product batch prompt is around 14,000 tokens and the answer up to 4,400 more. Ollama's
default context depends on the GPU memory: 4k below 24 GiB, 32k from 24 to 48 GiB, 256k above.
**Prompts longer than the context are cut silently**, which gives broken or empty products.

Use at least 32k. Either for the whole server:

```bash
# macOS app
launchctl setenv OLLAMA_CONTEXT_LENGTH 32768   # then restart the Ollama app

# ollama serve
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

Or per model with a Modelfile (the OpenAI-compatible API cannot set it per request):

```text
FROM qwen3.6:35b-a3b
PARAMETER num_ctx 32768
```

```bash
ollama create qwen3.6-32k -f Modelfile
```

`AI_TOKEN_LIMIT` (default 32000) is the generator's batching budget. Keep it at or below the
context size. `provider:check` warns when the loaded model's context is smaller.

## 3. Configure the generator

```env
AI_PROVIDER=ollama
AI_MODEL=qwen3.6:35b-a3b
# OLLAMA_BASE_URL=http://localhost:11434/v1   # Another machine: http://gpu-box:11434/v1
# AI_CONCURRENCY=1                            # Match OLLAMA_NUM_PARALLEL
# AI_TOKEN_LIMIT=32000                        # Match the context size

# Images: off by default. For images, add a hosted provider with its own key:
# IMAGE_PROVIDER=pollinations
# IMAGE_API_KEY=sk_your_pollinations_secret_key
```

`AI_API_KEY` is not needed. The cost forecast (`blueprint estimate`) shows text as $0.

## 4. Check the setup

```bash
bun run provider:check
```

It makes one structured text call through the same provider code hydration uses, reads the
context of the loaded model, and generates one image if an image provider is set
(`--text-only` skips it). Typical problems:

| Message                           | Fix                                         |
| --------------------------------- | ------------------------------------------- |
| `Cannot reach Ollama at …`        | Start the Ollama app or `ollama serve`      |
| `Ollama has no model "…"`         | `ollama pull <model>` or set `AI_MODEL`     |
| `context is 4096 tokens, below …` | Raise the context (step 2)                  |
| `JSON does not match the schema`  | The model is too weak for structured output |

## 5. Parallel requests

Ollama answers one request at a time unless the server runs with `OLLAMA_NUM_PARALLEL`. The
generator sends one at a time too (`AI_CONCURRENCY`, default 1 for Ollama). To run more in
parallel, raise both to the same value. More parallel requests need more memory.

```bash
launchctl setenv OLLAMA_NUM_PARALLEL 2   # then restart the Ollama app
```

```env
AI_CONCURRENCY=2
```

## Speed

One 90-product store ("lighting", 51 categories, images off, translations off) on an Apple M4 Pro
with 48 GB, Ollama 0.40.21, 32k context, `AI_CONCURRENCY=1`. OpenAI for comparison:

| Model               | Time     | Cost  | Avg / min description words | Duplicate names |
| ------------------- | -------- | ----- | --------------------------- | --------------- |
| OpenAI `gpt-6-luna` | 73 s     | $0.03 | 193 / 164                   | 0               |
| `qwen3.6:35b-a3b`   | 14.5 min | $0    | 178 / 127                   | 0               |
| `gemma4:26b`        | 21.3 min | $0    | 129 / 69                    | 1               |

All runs finished without failed calls and with valid structured output (28 to 29 calls, 36k to
40k input and 45k to 58k output tokens). gemma4 needed 50 to 60 s per batch of 7 to 8 products. The forecast overestimates the input tokens about 4x; the times above are measured.

## Limits

- No images from Ollama. Ollama had experimental image generation on macOS
  ([blog post, January 2026](https://ollama.com/blog/image-generation)) and discontinued it after
  0.32.5 "to prioritize the core runner"
  ([ollama/ollama#16876](https://github.com/ollama/ollama/issues/16876)).
  Image models such as `x/flux2-klein` still show up in the model library and `ollama pull`
  works, but Ollama 0.40.21 (tested) answers `ollama run`, `/api/generate`
  and `/v1/images/generations` with "image generation models are not currently supported"
  or 404. Use `IMAGE_PROVIDER=pollinations` or `openai` for images.
- Thinking is always off (`reasoning_effort: "none"`). With thinking, qwen3.6 took 50 s instead
  of 14 s for the same 3-product call, with the same valid output.
- Variant colour images need image editing (OpenAI), as with every other text provider.
