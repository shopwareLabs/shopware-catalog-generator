# Plan: keep the Pollinations provider working

Status: planned (2026-12-15)

## Goal

Make sure `AI_PROVIDER=pollinations` still works against today's API, and keep it that way with
a quick check anyone can run.

## Research (verified 2026-12-15)

Sources: `https://gen.pollinations.ai/openapi.json`, the classic API docs
(`APIDOCS.md` in the pollinations repo), live calls.

- **`sk_` keys work with the current code.** The `demo-data` key (`#AI_API_KEY=sk_U69…` in `.env`)
  passed a live run through `PollinationsTextProvider` (model `openai`, Zod structured output,
  valid in 3.3 s) and `PollinationsImageProvider` (`flux` 3.6 s, `zimage` 2.7 s, `klein` 4.0 s,
  JPEG). Four calls cost about 0.011 pollen.
- **Balance is the limit.** The key has a 2.38 pollen budget, but the account has 0.139 pollen
  (`GET /account/balance`). That is roughly 30–40 more images, not a full store (~300 images).
- **Model aliases still resolve.** Model IDs are now `publisher/model`; aliases stay valid:
  `openai` → `openai/gpt-5.4-nano`, `flux` → `flux.1-schnell`, `klein` → `flux.2-klein-4b`,
  `zimage` → `z-image-turbo`. All three image models are free models (not `paid_only`),
  60 requests per minute per user.
- **`pk_` keys cannot make requests.** A `pk_` key is now a publishable app key, used as the
  OAuth `client_id` (Pollinations Pay). The docs: "Sending an App Key as the request credential
  returns `401`." There is nothing to test with a `pk_` key; our `pk_` handling is outdated.
- **No key means 401 on `gen.pollinations.ai`.** `GET /image/{prompt}` without a key returned
  `401 "A valid API key is required"` (live). Our "free image tier" (no key, or `pk_` main key,
  `pollinationsImageKey()` in `src/providers/factory.ts`) sends exactly that request.
- **The keyless API moved.** `image.pollinations.ai` / `text.pollinations.ai` ("Classic API")
  stay free: one request at a time, 45 s apart, at most 768×768, a logo on every image,
  text limited to 100 replies a day. Too slow for a catalog.
- **Auth:** `Authorization: Bearer` or `?key=`. The docs ask for the header: a key in a URL
  ends up in logs. `PollinationsImageProvider.imageUrl()` uses `&key=`.
- **Rate limits for `sk_`:** "depend on the endpoint and model"; keys can have budgets and
  model permissions. Our docs still say "no rate limits".
- **Key check without cost:** `GET /account/key` returns validity, type, expiry, permissions
  and remaining budget. `GET /account/balance` returns the balance.

## Changes

1. **`bun run provider:check`** (`scripts/provider-check.ts`, pure parts unit-tested):
    - reads the normal provider env (`AI_PROVIDER`, `AI_API_KEY`, `IMAGE_*`)
    - Pollinations: `/account/key` + `/account/balance`, warn when the balance is below what a
      default store needs
    - one structured text call through the real `TextProvider` (a small product schema),
      validates the result with Zod
    - one small image through the real `ImageProvider` (skipped for `none`)
    - prints timings, never prints the key
    - works for every provider (OpenAI, Pollinations, later Ollama)
2. **Image key in a header:** `fetch(url, { headers: { Authorization: "Bearer …" } })` instead
   of `&key=`.
3. **Drop the `pk_` logic:**
    - `AI_API_KEY=pk_…` fails early with a clear message ("pk\_ keys are app keys and cannot
      make requests, create a secret key at enter.pollinations.ai/keys")
    - remove the "free image tier": without a key, Pollinations images are disabled with a
      warning (or `IMAGE_PROVIDER=none`), instead of failing on every image
    - `resolveModelSelection().imageFreeTier` and the cost estimator follow
4. **Concurrency:** keep 5 for `sk_` (60 rpm per model leaves room); 429 is already retried.
5. **Error tips:** add the new 401 text and the `fixUrl` field from error responses.
6. **Docs:** `AGENTS.md`, `src/providers/AGENTS.md`, `.env.example`, README: remove `pk_`
   (free/sequential), describe `sk_` budgets and the balance check.

## Tests

- factory: `pk_` key throws, no key → images disabled, `sk_` → keyed provider
- image provider: key sent as header, not in the URL (mock fetch)
- provider-check pure parts: result formatting, balance warning

## Verify

- `bun run provider:check` with the `sk_U69…` key (text + one image, ~0.004 pollen)
- unit tests, `bun run lint`

## Open

- Top up the `demo-data` account if a full Pollinations store should be tested end to end.
