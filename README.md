# Shopware Catalog Generator

**A complete, realistic Shopware demo store from one command.**

Describe a store ("an outdoor gear shop", "a drugstore") and get a SalesChannel that looks and
feels like a real shop: categories, 90 products with believable names, prices and photos,
variants, brands, reviews, CMS pages, a theme and a German translation, all made for that store.
Or load one of six [ready-made templates](#templates-no-ai-needed) without any AI.

```bash
bun run generate --name=outdoor --description="Outdoor gear for hiking and camping"
```

## Why use it

Empty shops and lorem-ipsum test data don't show how Shopware really looks and behaves.
The catalog generator gives you a believable store in minutes:

- **Demos and sales:** a store that matches your customer's industry, not a generic sample shop.
- **QA and testing:** every CMS element, every price line (list, regulation, tiered, "From",
  reference prices), variants, digital and 3D products, B2B customers and promotions, in one store.
- **Theme and extension development:** realistic texts, image sizes and category depths to
  build against, on Shopware 6.6 and newer.
- **Translations:** English and German storefronts (more locales on request) with copy that
  reads like it was written in that language.
- **Your choice of AI:** OpenAI, Pollinations, fully local (Ollama + stable-diffusion.cpp), or
  no AI at all with a template. A cost forecast runs before any paid AI call.

## What you get

| Area           | Included                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| **Catalog**    | Deep category tree with banners, 90 products (configurable), store-specific properties, EANs, delivery times  |
| **Prices**     | Realistic price per product, sales, tiered prices, pack units with reference prices                           |
| **Variants**   | Colour, size, material and more; recoloured photos per colour; 16 colour families as listing filter           |
| **Images**     | Product photos from several angles, category banners, CMS images, logo, favicon, share image (WebP)           |
| **Brands**     | Fictional manufacturers that fit the store; image prompts avoid real trademarks                               |
| **Storefront** | Child theme with brand colours, homepage, CMS showcase pages, footer and legal pages                          |
| **Shop data**  | Demo customers (incl. B2B), demo orders, promotion codes, cross-selling, reviews, gift card, 3D/video product |
| **Languages**  | English (USD) and German (EUR) domains, native-sounding translations, more locales with `--languages`         |

Built for real workflows:

- **Any store type.** Every prompt comes from your store name and description; nothing is
  hardcoded for fashion, furniture or music.
- **Version aware.** Detects the Shopware version and feature flags and only sends fields the shop supports.
- **Idempotent and resumable.** Re-runs update instead of duplicating; a failed run heals itself.
- **Store inspiration.** Crawl a real shop to borrow its category style, example products and brand colours.
- **CLI, HTTP server and MCP server** share one implementation, so AI assistants can drive every command.

## Quick start

```bash
bun install
```

Create an integration in the Shopware Admin (**Settings → System → Integrations → Add
integration**) and put its credentials in `.env`:

```env
SW_ENV_URL=http://localhost:8000
SW_CLIENT_ID=your-access-key-id       # Access key ID
SW_CLIENT_SECRET=your-secret-key      # Secret access key
```

Then pick one of three ways:

### 1. Templates (no AI needed)

```bash
bun run generate --name=music
```

If a [template](https://github.com/shopwareLabs/shopware-catalog-templates) with that name exists,
it is downloaded and uploaded. No AI key, no cost.

| Template      | Store                                                |
| ------------- | ---------------------------------------------------- |
| `beauty`      | Makeup, skincare and beauty tools                    |
| `drugstore`   | Beauty and personal care, health, household          |
| `electronics` | Computers, phones, wearables, TV and audio           |
| `fashion`     | Women's and men's fashion, shoes and accessories     |
| `garden`      | Outdoor furniture, plants, garden tools and watering |
| `music`       | Musical instruments, accessories, sheet music        |

Every template has 90 products (27 with variants and recoloured colour images), English and
German texts, CMS pages and a theme. Use `--no-template` to generate a new store with AI instead.

### 2. Your own store with cloud AI

```env
AI_PROVIDER=openai                # or pollinations (sk_ key, billed in pollen)
AI_API_KEY=sk-your-openai-key
```

```bash
bun run generate --name=outdoor --description="Outdoor gear for hiking and camping"
```

A 90-product store with images takes about 10 to 20 minutes.

### 3. Your own store, fully local

```env
AI_PROVIDER=ollama
IMAGE_PROVIDER=local              # stable-diffusion.cpp sd-server, or none
```

No key and no cost, but slower: about 15 minutes for text and 17 s per image on an Apple M4 Pro.
Setup: **[docs/ollama.md](docs/ollama.md)**.

All provider options, models and timings: **[docs/providers.md](docs/providers.md)**.
`bun run provider:check` tests your setup with one text call and one small image.

## Step by step

`generate` runs everything. For more control, run the phases one by one:

```bash
bun run blueprint inspire  --name=outdoor --url=https://some-shop.com  # optional: crawl a real store (no AI)
bun run blueprint create   --name=outdoor --description="Outdoor gear"  # structure (no AI)
bun run blueprint estimate --name=outdoor                               # cost forecast (no AI)
bun run blueprint hydrate  --name=outdoor                               # AI texts and images
bun run blueprint translate --name=outdoor --languages=de-DE,fr-FR      # AI translation
bun run generate           --name=outdoor                               # upload to Shopware
```

Redo only one part of a store; names stay stable, so images stay valid:

```bash
bun run blueprint hydrate --name=outdoor --only=prices          # or: categories, properties, cms, names,
                                                                #     packaging, manufacturers, variants,
                                                                #     variant-images
bun run image fix --name=outdoor --target="Trail Backpack"      # regenerate one product's images
bun run process --name=outdoor --only=images,reviews            # re-run single upload steps
```

All commands and flags: **[CLI reference](src/cli/AGENTS.md#command-reference)**.
How the pipeline works: **[CONCEPTS.md](CONCEPTS.md)**.

## Languages and domains

Every SalesChannel gets an English domain plus one per extra locale (German by default):

| Domain                     | Language | Currency |
| -------------------------- | -------- | -------- |
| `{name}.localhost:8000`    | English  | USD      |
| `{name}-de.localhost:8000` | German   | EUR      |

- Add locales with `--languages=fr-FR,nl-NL`, `all` (every language of the SalesChannel) or
  `none`. `TRANSLATION_LANGUAGES` sets the default.
- Translations aim for native copy, not word-for-word. The tone (du/Sie, tu/vous) is picked per
  locale; set it with `--formality`. Re-runs only translate what changed.
- A domain is skipped with a warning when its language or snippet set is not installed
  (**Settings → Shop → Languages**). The scheme (http/https) follows `SW_ENV_URL`.

## Load tests

Copy a finished store or template to as many products as you need, without AI and without cost:

```bash
bun run blueprint scale --name=loadtest --seed=electronics --products=10000
bun run generate --name=loadtest
```

Tested with up to 500,000 products (about 1.5 million including variants). Shop settings, resuming
a crashed run, timings and limits: **[docs/load-test.md](docs/load-test.md)**.

## Cleanup and cache

```bash
bun run cleanup -- --salesChannel="outdoor"                    # products + categories
bun run cleanup -- --salesChannel="outdoor" --full --delete    # everything, incl. the SalesChannel and all its orders and customers
bun run cache:list                                             # cached stores
bun run cache:clear -- outdoor                                 # move a store's cache to trash
```

## Server and MCP

**HTTP server** (`bun run server`): `POST /generate` starts a run in the background,
`GET /status/:id` reports progress. It listens on `127.0.0.1:3000`; other hosts need
`SERVER_TOKEN`. Details: [CLI reference](src/cli/AGENTS.md#server-mode).

**MCP server** for Cursor and other AI assistants: every command is a tool. The config in
`.cursor/mcp.json` works out of the box when `bun` is in `~/.bun/bin`. Details: [src/mcp/AGENTS.md](src/mcp/AGENTS.md).

## Tested Shopware versions

Supported: **Shopware 6.6 and newer**. 6.5 runs, but is best-effort (a warning is printed).

The six templates were generated with generator **2.0.0** and tested end to end (upload, all
post-processors, indexing, data verification, storefront domains) on **2026-12-25** (trunk: **2026-12-29**):

| Lane    | Shopware                                                     | Result                                |
| ------- | ------------------------------------------------------------ | ------------------------------------- |
| `65`    | 6.5 development build (based on 6.5.8.19)                    | ✅ all 6 pass (6.6+ features skipped) |
| `66`    | 6.6.10.34                                                    | ✅ all 6 pass (6.7+ features skipped) |
| `67`    | 6.7.17.0                                                     | ✅ all 6 pass                         |
| `68`    | 6.7 development build with the 6.8 feature flag (`v6.8.0.0`) | ✅ all 6 pass                         |
| `trunk` | 6.7 development build (`6.7.9999999-dev`)                    | ✅ all 6 pass                         |

Each template's `template.json` records the results of earlier runs.

## Contributing

```bash
bun run dev           # watch mode
bun test              # unit tests
bun run lint          # oxlint, tsc, knip, complexity
bun run format        # oxfmt
bun run build         # lint + format + bundle
```

End-to-end tests against a real shop:

```bash
./test-e2e.sh                                            # create → hydrate → upload → verify
./test-e2e.sh --reuse=music --skip-hydrate               # skip AI, just upload
./test-e2e.sh --sw-dev=67 --template=fashion             # a published template on a local sw-dev lane
./test-e2e-lanes.sh --lanes=65,66,67,68,trunk --reuse=music   # several lanes + summary
```

- Developer docs (adding processors, providers, CLI commands): **[AGENTS.md](AGENTS.md)**
- Templates repo maintenance: [src/templates/AGENTS.md](src/templates/AGENTS.md)

## License

[GNU Affero General Public License v3.0 or later](LICENSE).
