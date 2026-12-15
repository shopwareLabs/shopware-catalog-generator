# AI providers

The generator needs a text provider for hydration and, optionally, an image provider.
Uploading a [template](../README.md#templates-no-ai-needed) needs neither.

| Provider       | Key      | Text          | Images                         | Cost                   |
| -------------- | -------- | ------------- | ------------------------------ | ---------------------- |
| `openai`       | `sk-...` | 5 in parallel | `gpt-image-1-mini`, can edit   | Paid per token/image   |
| `pollinations` | `sk_*`   | 5 in parallel | `flux` (same key)              | Billed in pollen       |
| `ollama`       | none     | 1 at a time   | `IMAGE_PROVIDER=local` or none | Free, runs on your Mac |

Text and images can come from different providers, for example local text with OpenAI
images: `AI_PROVIDER=ollama`, `IMAGE_PROVIDER=openai`, `IMAGE_API_KEY=sk-...`.

Check the configured providers before a long run (one text call, one small image, no key output):

```bash
bun run provider:check
```

> GitHub Models (`AI_PROVIDER=github-models`) was [retired on July 30, 2026](https://github.blog/changelog/2026-07-30-github-models-is-now-retired/).
> The generator stops with a hint to switch providers if it is still set.

## OpenAI

```env
AI_PROVIDER=openai
AI_API_KEY=sk-your-openai-key
```

Optional settings:

```env
AI_MODEL=gpt-6-luna          # Default (reasoning disabled)
IMAGE_PROVIDER=none          # Disable images
IMAGE_MODEL=gpt-image-1-mini # Default; optional: gpt-image-2.5-flare
IMAGE_QUALITY=low            # low (fastest), medium, high, auto
AI_CONCURRENCY=5             # Parallel text requests
```

OpenAI uses **GPT-6 Luna without reasoning** for cost-efficient catalog text. In our
[small live benchmark](model-benchmark-2026-09-23.md), it cost about 93% less than
GPT-4.1 but took about twice as long. Set `AI_MODEL=gpt-4.1-2025-04-14` to keep the
previous, faster model. Explicit model overrides are preserved.

Images stay on **GPT Image 1 Mini / low**. Flare produced sharper detail in the sample,
but its estimated cost was about 54% higher and its speed advantage was small. Opt in
with `IMAGE_MODEL=gpt-image-2.5-flare`.

Only OpenAI and local images can edit images, which is needed for recoloured images per
colour variant. With other image providers, variants keep the parent images.

## Pollinations

Create a **secret key** (`sk_`) at **[enter.pollinations.ai/keys](https://enter.pollinations.ai/keys)**.
Text uses the default `openai` model (gpt-5.4-nano), images use `flux`. Both are billed in
pollen from your account balance (or the key's budget), so check it before a full store
(~300 images):

```env
AI_PROVIDER=pollinations
AI_API_KEY=sk_your_pollinations_secret_key
IMAGE_MODEL=flux            # Optional: klein, zimage
```

No `IMAGE_PROVIDER` or `IMAGE_API_KEY` needed: images use the same key.

> **`pk_` keys do not work.** Pollinations `pk_` keys are app keys for its OAuth sign-in
> (Pollinations Pay); requests sent with one fail with 401. The generator stops with a hint
> when `AI_API_KEY` or `IMAGE_API_KEY` is a `pk_` key. Requests without a key are rejected
> too, so Pollinations images without a secret key are disabled.

## Local models (Ollama + stable-diffusion.cpp)

Text runs on [Ollama](https://ollama.com), images on
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (`sd-server`, FLUX.2 Klein 4B).
No key, no cost, no hosted AI.

```env
AI_PROVIDER=ollama
AI_MODEL=qwen3.6:35b-a3b  # Any model from "ollama list"
IMAGE_PROVIDER=local      # sd-server at IMAGE_BASE_URL (default http://127.0.0.1:1234/v1); or none
```

The default image model is small and fast, so local images are simpler than cloud images.
You can run a larger model in `sd-server`, or keep text local and use OpenAI or Pollinations
for images. Setup, models, context size, speed and image quality: **[docs/ollama.md](ollama.md)**.

## Expected times (90 products)

Local models, measured on an Apple M4 Pro (see [docs/ollama.md](ollama.md#speed)):

| Setup                               | Time            |
| ----------------------------------- | --------------- |
| OpenAI `gpt-6-luna`, text only      | 73 s            |
| Ollama `qwen3.6:35b-a3b`, text only | 14.5 min        |
| sd-server, FLUX.2 Klein 4B          | ~17 s per image |

Cloud estimates below are historical, not measurements of the Luna text default. Actual times
depend on model, account limits and generated content.

| Provider     | Image model      | Quality | Text + images (~270 images) |
| ------------ | ---------------- | ------- | --------------------------- |
| OpenAI       | gpt-image-1-mini | low     | ~8-12 min                   |
| OpenAI       | gpt-image-1-mini | medium  | ~12-18 min                  |
| OpenAI       | gpt-image-1.5    | medium  | ~20-25 min                  |
| Pollinations | flux (default)   | -       | ~15-20 min                  |
| Pollinations | zimage           | -       | ~10-15 min                  |
| Any          | images: none     | -       | ~5 min                      |

Image generation is the main time factor. Use `IMAGE_PROVIDER=none` for fast test runs.
