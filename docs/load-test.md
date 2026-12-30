# Load tests: large catalogs without AI

`blueprint scale` copies a finished store (the seed, about 90 products) until the catalog has the
size you want. No AI calls, no cost. The largest run so far is 500,000 products, which is about
1.5 million product rows in Shopware including variants.

Use a local or test shop that nobody else needs. The upload keeps the database busy, and the
reindex at the end covers the whole shop, not only the new store.

## 1. Build and upload

```bash
bun run blueprint scale --name=loadtest --seed=electronics --products=10000
bun run generate --name=loadtest
```

The seed is a hydrated store from your cache or, if there is none, a published
[template](https://github.com/shopwareLabs/shopware-catalog-templates). Start with 10,000 products
to check your setup, then go up.

| Option           | Meaning                                                                            |
| ---------------- | ---------------------------------------------------------------------------------- |
| `--name`         | Name of the new store (required)                                                   |
| `--seed`         | Store to copy (required)                                                           |
| `--products`     | Number of products, without variants (required)                                    |
| `--slice-size=N` | Products per upload slice (default 10,000, rounded up to whole copies of the seed) |
| `--force`        | Replace an existing blueprint with that name; the old cache moves to the trash     |

## 2. What the catalog looks like

- **Categories:** the seed's tree, used once. The navigation stays small, the listings get deep.
- **Products:** the first copy keeps the seed's names and prices. Later copies get a model code
  ("{seed name} KV-4821") and a price up to 20% higher or lower.
- **Images:** all copies share the images of the first one, so the cache and the media library do
  not grow with the catalog.
- **Reviews:** only about 10% of the later copies have any.
- **Languages:** the copies are English only.
- **Re-runs:** product IDs are always the same, so running it again updates instead of duplicating.

## 3. Resume after a crash

Large catalogs are uploaded in slices. The log shows the current one, for example `Slice 6/25`.
Continue there:

```bash
bun run generate --name=loadtest --from-slice=6
```

## 4. Indexing

The shop is indexed once, after the last slice, without queue workers. With `--skip-reindex` you
can leave that out and do it yourself in the Shopware project:

```bash
php -d memory_limit=2G bin/console dal:refresh:index
```

Until then listings, dynamic product groups and SEO URLs are incomplete. The higher memory limit
is for `media.indexer`: with images shared by many products, 512 MB was not enough. The
generator's own reindex skips that indexer.

With OpenSearch, run `bin/console es:index` first if its index does not exist yet, let the
`messenger:consume` workers finish it, then run the reindex. Do not use `--no-queue` for large
catalogs: it ran out of memory (2 GB) in our test.

## 5. Shop settings

A development setup measures the development setup. Before you look at response times, run the
shop like production (see Shopware's
[performance tweaks](https://developer.shopware.com/docs/guides/hosting/performance/performance-tweaks.html)).
We used:

- `APP_ENV=prod`, debug and profiler off
- PHP: `opcache.validate_timestamps=0`, `zend.assertions=-1`, `realpath_cache_ttl=3600`
- MySQL/MariaDB: `group_concat_max_len=320000`, no `ONLY_FULL_GROUP_BY`
- Redis or Valkey for cache, sessions, locks, cart, number ranges and delayed cache invalidation
- Admin worker off, `messenger:consume` workers instead
- For 500,000 products: 2 GB InnoDB buffer pool, OpenSearch with 1 GB heap

## 6. What to expect

Measured with 500,000 products (1,489,199 product rows) on Shopware 6.6.10.34 with the settings
above, in a container VM with 8 CPUs and 16 GB memory:

| Step                                 | Result  |
| ------------------------------------ | ------- |
| `blueprint scale`                    | 0.4 s   |
| Upload including all post-processors | ~56 min |
| Reindex                              | ~52 min |
| Category listing                     | ~480 ms |
| Product page                         | ~430 ms |
| Search                               | ~680 ms |

Earlier attempts on the same VM ran out of memory, so leave headroom for the database and
OpenSearch. All runs, with problems and findings: [plans/load-test-catalogs.md](plans/load-test-catalogs.md).

Known limits:

- With OpenSearch, listing pages beyond the first 10,000 results return an error 500.
- One million products is not tested yet.

## 7. Clean up

```bash
bun run cleanup -- --salesChannel="loadtest" --full --delete
```

This removes the store with its products, images and SalesChannel. Deleting a large catalog also
takes time. Other stores in the shop stay.
