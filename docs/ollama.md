# Local models: Ollama for text, stable-diffusion.cpp for images

`AI_PROVIDER=ollama` writes the catalog text (categories, products, properties, prices, CMS
pages, translations) with a model running on your own machine. No API key, no cost, nothing
leaves the machine. Ollama cannot generate images; `IMAGE_PROVIDER=local` adds them with
stable-diffusion.cpp on the same machine (section 6).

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

# Images: off by default. Local images, see "6. Local images" below:
# IMAGE_PROVIDER=local
# Or a hosted provider with its own key:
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

## 6. Local images (stable-diffusion.cpp)

Ollama cannot make images (see [Limits](#limits)). [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)
can: its `sd-server` has the OpenAI images API (`/v1/images/generations` and `/v1/images/edits`),
runs on Metal and needs no Python. With FLUX.2 Klein 4B (Apache 2.0) it makes the product,
category, CMS and theme images, and recolours product images for colour variants.

Download the server and the three model files (about 9 GB):

```bash
mkdir -p ~/sdcpp/models && cd ~/sdcpp
# Server: the Darwin-macOS arm64 zip of the latest release
gh release download -R leejet/stable-diffusion.cpp -p '*Darwin-macOS*arm64.zip' -O sd.zip
unzip sd.zip -d bin && xattr -dr com.apple.quarantine bin
HF=https://huggingface.co
curl -L -o models/flux-2-klein-4b-Q8_0.gguf $HF/leejet/FLUX.2-klein-4B-GGUF/resolve/main/flux-2-klein-4b-Q8_0.gguf
curl -L -o models/Qwen3-4B-Q8_0.gguf $HF/unsloth/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q8_0.gguf
curl -L -o models/flux2-vae.safetensors $HF/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors
```

Start it (Klein is distilled: 4 steps, no guidance):

```bash
./bin/sd-server --listen-port 1234 \
  --diffusion-model models/flux-2-klein-4b-Q8_0.gguf \
  --llm models/Qwen3-4B-Q8_0.gguf \
  --vae models/flux2-vae.safetensors \
  --steps 4 --cfg-scale 1.0
```

Configure the generator:

```env
IMAGE_PROVIDER=local
IMAGE_MODEL=flux2-klein-4b             # Only a label for the forecast and generation.json
# IMAGE_BASE_URL=http://127.0.0.1:1234/v1
# IMAGE_SIZE=768                       # Longest side in pixels; the aspect ratio is kept
```

`bun run provider:check` generates one test image. The provider sends one image at a time, no
key, and the forecast prices local images at $0. If the server is not running, the generator
says so once and the images fail; re-run with `bun run image fix` or `--only=...` later.

Measured on an Apple M4 Pro (48 GB), Klein 4B Q8, nothing else running:

| Task                       | Time per image | About 300 images (one store) |
| -------------------------- | -------------- | ---------------------------- |
| Generate 768×768 (default) | 17 s           | 1.5 h                        |
| Generate 1024×1024         | 31 s           | 2.5 h                        |
| Recolour (edit) 1024×1024  | 67 s           | per colour variant image     |

The first image after the start takes about 55 s (the models load). Text (Ollama) and images
(sd-server) run one after the other during hydration, so they do not compete for the GPU.

### Image quality and other models

Klein 4B at 768 pixels with 4 steps is picked for speed and its licence, not for quality. The
images are fine for a test or demo store, but they are visibly simpler than OpenAI's or
Pollinations' images: less detail, flatter light, sometimes odd small parts. To get better images:

- **Larger images:** `IMAGE_SIZE=1024` (about twice the time, see the table above).
- **Another model:** `sd-server` runs every model in the
  [stable-diffusion.cpp model list](https://github.com/leejet/stable-diffusion.cpp#supported-models)
  (for example FLUX.2 Klein 9B, Qwen Image or Z-Image). Each model page there lists its files
  and start flags. Bigger models need more memory and time per image, and Ollama holds its
  model in memory as well. Set `IMAGE_MODEL` to the new name so the forecast and
  `generation.json` show it. Variant colour images need a model that can edit images.
- **Check the licence** before you publish a template made with another model. FLUX.2 Klein 9B,
  for example, is better than 4B but under a non-commercial licence.
- **A cloud image provider with local text:** keep `AI_PROVIDER=ollama` and set
  `IMAGE_PROVIDER=openai` with `IMAGE_API_KEY=sk-...` (or `pollinations` with an `sk_` key).
  Text stays local and free, and only the images are billed.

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
  or 404. Use `IMAGE_PROVIDER=local` (stable-diffusion.cpp, see above), `pollinations` or
  `openai` for images.
- Thinking is always off (`reasoning_effort: "none"`). With thinking, qwen3.6 took 50 s instead
  of 14 s for the same 3-product call, with the same valid output.
- Variant colour images need image editing: `IMAGE_PROVIDER=local` or `openai`.
