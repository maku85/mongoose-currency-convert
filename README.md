# mongoose-currency-convert

[![npm version](https://img.shields.io/npm/v/mongoose-currency-convert.svg)](https://www.npmjs.com/package/mongoose-currency-convert)
[![CI](https://github.com/maku85/mongoose-currency-convert/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maku85/mongoose-currency-convert/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A lightweight Mongoose plugin for automatic currency conversion at save and update time — flexible, extensible, and service-agnostic.

## Features

- **Automatic currency conversion** on `save`, `updateOne`, `updateMany`, and `findOneAndUpdate`
- **Parallel rate fetching** with optional concurrency limit
- **Same-currency short-circuit** — no external call when source and target currency are equal
- **Customizable exchange rate logic** via a user-provided `getRate` function
- **Support for nested paths** in documents
- **Pluggable rounding function** (default: round to 2 decimal places)
- **Optional in-memory cache** with active TTL eviction, or bring your own (Redis, Memcached, …)
- **Fallback rate** when `getRate` fails or returns an invalid value
- **Error handling and rollback** on conversion failure (`onError`, `rollbackOnError`)
- **Success callback** for audit logging and monitoring (`onSuccess`)
- **Rate bounds validation** to reject out-of-range rates from the provider
- **Stale-value protection** — update queries that would leave a converted value out of date are rejected
- **Per-operation skip** via `$locals` or query option
- **Pluggable logger** for the plugin's warnings and errors
- **Full ISO 4217 currency code validation** (170+ codes), with public `isValidCurrencyCode` utility
- **ESM and CommonJS** compatible, fully typed

## Installation

```sh
npm install mongoose-currency-convert
# or
pnpm add mongoose-currency-convert
```

## Quick start

```ts
import mongoose, { Schema } from 'mongoose';
import { currencyConversionPlugin } from 'mongoose-currency-convert';

const ProductSchema = new Schema({
  price: {
    amount: Number,
    currency: String,
    date: Date,
  },
  priceEur: {
    amount: Number,
    currency: String,
    date: Date,
  },
});

ProductSchema.plugin(currencyConversionPlugin, {
  fields: [
    {
      sourcePath: 'price.amount',    // path of the amount to convert
      currencyPath: 'price.currency', // path of the source currency code
      datePath: 'price.date',        // (optional) path of the reference date
      targetPath: 'priceEur',        // where to write the converted result
      toCurrency: 'EUR',             // target currency code
    },
  ],
  getRate: async (from, to, date) => {
    // Fetch the exchange rate from any service you prefer
    return 0.85; // example: 1 USD = 0.85 EUR
  },
});

const Product = mongoose.model('Product', ProductSchema);

// Conversion happens automatically on save and updates
const p = await new Product({ price: { amount: 100, currency: 'USD' } }).save();
// p.priceEur → { amount: 85, currency: 'EUR', date: <Date> }
```

## Supported operations

Currency conversion is applied automatically for:

| Operation | Notes |
|-----------|-------|
| `save` | Applies on initial insert and subsequent saves |
| `updateOne` | Handles `$set`, plain update objects and dotted keys |
| `updateMany` | Same behaviour as `updateOne` |
| `findOneAndUpdate` | Same behaviour as `updateOne` |

`$setOnInsert` fields inside upsert operations are also converted. Update queries must include all of a field's source paths: see [Update queries](#update-queries).

## Plugin options

All options are defined in the `CurrencyPluginOptions` interface and can be imported from `mongoose-currency-convert/types`.

### Required

| Option | Type | Description |
|--------|------|-------------|
| `fields` | `CurrencyFieldConfig[]` | Array of field mappings (see below) |
| `getRate` | `(from, to, date?) => Promise<number>` | Returns the exchange rate for a currency pair |

### `CurrencyFieldConfig`

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `sourcePath` | `string` | ✓ | Dot-notation path of the amount to convert |
| `currencyPath` | `string` | ✓ | Dot-notation path of the source currency code |
| `targetPath` | `string` | ✓ | Dot-notation path where the result is written |
| `toCurrency` | `string` | ✓ | ISO 4217 target currency code |
| `datePath` | `string` | | Dot-notation path of the reference date for the rate |

The target path must point to a schema object with `amount`, `currency`, and `date` fields.

### Optional

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `round` | `(value: number) => number` | Round to 2 decimals | Custom rounding function |
| `cache` | `CurrencyRateCache<number>` | — | Cache for exchange rates |
| `allowedCurrencyCodes` | `string[]` | Full ISO 4217 list | Restrict accepted currency codes |
| `fallbackRate` | `number` (≥ 0) | — | Rate to use when `getRate` throws or returns an invalid value |
| `onError` | `(ctx: CurrencyPluginErrorContext) => void` | `logger.error` | Called on rate fetch failure |
| `onSuccess` | `(ctx: CurrencyPluginSuccessContext) => void` | — | Called after each successful conversion |
| `rollbackOnError` | `boolean` | `false` | If `true`, clears already-converted fields when a field fails |
| `dateTransform` | `(date: Date) => Date` | — | Transform the conversion date before passing it to `getRate` |
| `concurrency` | `number` | `5` | Max parallel `getRate` calls per document |
| `rateValidation` | `{ min?: number; max?: number }` | — | Reject rates outside this range (throws, triggers `onError`/fallback). `min` defaults to `0` when not specified |
| `logger` | `{ warn(...args), error(...args) }` | `console` | Receives the plugin's warnings and errors (e.g. pass a pino/winston logger, or no-op functions to silence it) |

## Caching

### Built-in `SimpleCache`

An in-memory TTL cache with active eviction is included. The cache key is `{from}_{to}_{YYYY-MM-DD}`.

```ts
import { SimpleCache } from 'mongoose-currency-convert/cache';

const cache = new SimpleCache(60); // TTL in minutes, default 60

ProductSchema.plugin(currencyConversionPlugin, {
  fields: [/* … */],
  getRate: async (from, to, date) => { /* … */ },
  cache,
});

// When shutting down, clear the sweep timer to avoid process hang
cache.destroy();
```

### Custom cache (e.g. Redis)

Implement the `CurrencyRateCache` interface:

```ts
import { createClient } from 'redis';
import type { CurrencyRateCache } from 'mongoose-currency-convert/types';

class RedisCache implements CurrencyRateCache<number> {
  private client = createClient({ url: 'redis://localhost:6379' });

  constructor() { this.client.connect(); }

  async get(key: string): Promise<number | undefined> {
    const v = await this.client.get(key);
    return v != null ? Number(v) : undefined;
  }

  async set(key: string, value: number): Promise<void> {
    await this.client.set(key, String(value), { EX: 86400 });
  }
}

ProductSchema.plugin(currencyConversionPlugin, {
  fields: [/* … */],
  getRate: async (from, to, date) => { /* … */ },
  cache: new RedisCache(),
});
```

## Error handling

```ts
ProductSchema.plugin(currencyConversionPlugin, {
  fields: [/* … */],
  getRate: myGetRate,

  // Called when a conversion fails; receives details about the failure
  onError: (ctx) => {
    console.error(`Conversion failed: ${ctx.fromCurrency} → ${ctx.toCurrency}`, ctx.error);
  },

  // Use a static rate when getRate fails or returns an invalid value
  fallbackRate: 1,

  // Undo already-converted fields if any field in the document fails
  rollbackOnError: true,
});
```

The `CurrencyPluginErrorContext` object contains:

| Property | Type | Description |
|----------|------|-------------|
| `field` | `string` | `sourcePath` of the failing field |
| `fromCurrency` | `string` | Source currency code |
| `toCurrency` | `string` | Target currency code |
| `date` | `Date` | Conversion date used |
| `error` | `unknown` | The original error |

## Multiple fields

Multiple fields are fetched **in parallel** and written sequentially. Use `concurrency` to cap simultaneous `getRate` calls (useful with rate-limited providers):

```ts
ProductSchema.plugin(currencyConversionPlugin, {
  fields: [
    { sourcePath: 'price.amount', currencyPath: 'price.currency', targetPath: 'priceEur', toCurrency: 'EUR' },
    { sourcePath: 'price.amount', currencyPath: 'price.currency', targetPath: 'priceGbp', toCurrency: 'GBP' },
  ],
  getRate: myGetRate,
  concurrency: 3, // at most 3 getRate calls at a time
});
```

## Success callback

Use `onSuccess` for audit logging, monitoring, or debugging in production:

```ts
ProductSchema.plugin(currencyConversionPlugin, {
  fields: [/* … */],
  getRate: myGetRate,
  onSuccess: (ctx) => {
    console.log(
      `Converted ${ctx.originalAmount} ${ctx.fromCurrency} → ${ctx.convertedAmount} ${ctx.toCurrency} at rate ${ctx.rate}`,
    );
  },
});
```

The `CurrencyPluginSuccessContext` object contains:

| Property | Type | Description |
|----------|------|-------------|
| `field` | `string` | `sourcePath` of the converted field |
| `fromCurrency` | `string` | Source currency code |
| `toCurrency` | `string` | Target currency code |
| `originalAmount` | `number` | Amount before conversion |
| `convertedAmount` | `number` | Amount after conversion |
| `rate` | `number` | Exchange rate used |
| `date` | `Date` | Conversion date used |
| `usedFallback` | `boolean` | `true` when `fallbackRate` was used instead of the rate from `getRate` |

## Rate bounds validation

Protect against buggy providers that return nonsensical rates:

```ts
ProductSchema.plugin(currencyConversionPlugin, {
  fields: [/* … */],
  getRate: myGetRate,
  rateValidation: { min: 0.0001, max: 10000 },
  onError: (ctx) => console.error('Rate out of bounds:', ctx.error),
});
```

Rates outside the range are treated as errors and follow the same `onError` / `fallbackRate` / `rollbackOnError` flow.

## Skipping conversion

To skip conversion for a single operation (e.g. during data migration or seeding):

```ts
// On save — use $locals
const doc = new Product({ price: { amount: 100, currency: 'USD' } });
doc.$locals.skipCurrencyConversion = true;
await doc.save();

// On update queries — pass as a query option
await Product.updateOne(
  { _id: id },
  { $set: { 'price.amount': 200 } },
  { skipCurrencyConversion: true },
);
```

## Update queries

On `updateOne`, `updateMany` and `findOneAndUpdate` the plugin reads source fields from `$set` and from top-level fields (an implicit `$set`), with nested or dotted keys (`'price.amount'`), and writes the result into `$set`. `$setOnInsert` is converted separately on upserts.

The plugin converts only from values present in the update itself and never reads the stored document. An update that sets some of a field's source paths (`sourcePath`, `currencyPath`, and `datePath` when configured) but not all of them is **rejected with an error**, because the converted value would otherwise go stale:

```ts
// With the Quick start config (sourcePath, currencyPath and datePath under 'price'):

// ✗ throws: sets 'price.amount' without 'price.currency', 'price.date'
await Product.updateOne({ _id: id }, { $set: { 'price.amount': 200 } });

// ✓ converted
await Product.updateOne(
  { _id: id },
  { $set: { 'price.amount': 200, 'price.currency': 'USD', 'price.date': new Date() } },
);

// ✓ allowed, not converted: you take responsibility for the converted field
await Product.updateOne({ _id: id }, { $set: { 'price.amount': 200 } }, { skipCurrencyConversion: true });
```

The same check applies to `$setOnInsert` on its own.

Updates using `$inc`, `$mul`, `$min`, `$max`, `$rename` or `$currentDate` on a source path are rejected for the same reason: the resulting value is computed by MongoDB and cannot be converted.

Removing the amount or the currency (setting it, or a parent object, to `null`, or `$unset`-ing it) removes the converted value too, instead of leaving it stale. This needs no other path in the update, and also applies on `save()`.

## Currency code validation

`isValidCurrencyCode` is exported as a standalone utility, useful for validating user input in forms or API handlers:

```ts
import { isValidCurrencyCode } from 'mongoose-currency-convert/validate';

isValidCurrencyCode('EUR'); // true
isValidCurrencyCode('XYZ'); // false
isValidCurrencyCode('usd'); // true — normalised to uppercase internally

// Restrict to a custom list
isValidCurrencyCode('EUR', ['USD', 'EUR', 'GBP']); // true
isValidCurrencyCode('JPY', ['USD', 'EUR', 'GBP']); // false
```

## TypeScript

All types are exported:

```ts
import type {
  CurrencyPluginOptions,
  CurrencyFieldConfig,
  CurrencyPluginErrorContext,
  CurrencyPluginSuccessContext,
  CurrencyRateCache,
  CurrencyPluginLogger,
  GetRateFn,
} from 'mongoose-currency-convert/types';
```

## Extension plugins

Ready-made `getRate` providers:

| Package | Description |
|---------|-------------|
| [`mongoose-currency-convert-ecb`](https://www.npmjs.com/package/mongoose-currency-convert-ecb) | European Central Bank exchange rates |

### Creating your own provider

```ts
import type { GetRateFn } from 'mongoose-currency-convert/types';

export function createMyProvider(): GetRateFn {
  return async (from, to, date) => {
    // fetch rate from your service
    return rate;
  };
}
```

> The cache is managed by the base plugin. Providers only need to return a rate — they should not interact with the cache directly.

## Limitations

- Only `$set`, plain update objects and `$setOnInsert` are converted in update operations. `$inc`, `$mul`, `$min`, `$max`, `$rename` and `$currentDate` on a source path are rejected with an error (pass `{ skipCurrencyConversion: true }` to allow them without converting). Other operators are ignored.
- Aggregation pipeline updates (an array of stages) are ignored.
- Deep array update paths (e.g. `items.$.price`) may require manual handling.

## Compatibility

- Node.js ≥ 22 (tested on 22, 24 and 26)
- Mongoose 7, 8 and 9
- TypeScript ≥ 5 (optional)

## Upgrading from 0.x

1.0.0 has three breaking changes, all in how update queries avoid stale converted values:

- **Partial updates throw.** An update query that sets some of a field's source paths but not all of them (e.g. the amount without the currency, or without `datePath` when configured) is rejected. Include all source paths in the update, or pass `{ skipCurrencyConversion: true }` to update without converting.
- **Operators that compute a source value throw.** `$inc`, `$mul`, `$min`, `$max`, `$rename` and `$currentDate` on a source path are rejected. Use `$set`, or pass `{ skipCurrencyConversion: true }`.
- **Removed sources clear the conversion.** Setting the amount or currency to `null` (or `$unset`-ing it) now removes the converted value, on `save()` and on update queries.

See [Update queries](#update-queries) for details.

## Contributing

Contributions are welcome. Please open an issue first for major changes.
See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Releasing

Releases are cut manually using the `scripts/release.sh` script, which runs typecheck, tests, and build before bumping the version, pushing the tag, and publishing to npm.

```bash
# patch release  (1.0.0 → 1.0.1)
pnpm release

# minor release  (1.0.0 → 1.1.0)
pnpm release:minor

# major release  (1.0.0 → 2.0.0)
pnpm release:major
```

`CHANGELOG.md` is maintained by hand: move the entries to a new version heading before releasing.

Each command runs the following steps in order:

1. `pnpm typecheck`
2. `pnpm test`
3. `pnpm build`
4. `npm version <type>` — bumps `package.json` and creates a git tag
5. `git push --follow-tags`
6. `npm publish --access public`

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT
