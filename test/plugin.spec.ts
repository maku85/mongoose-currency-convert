import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Schema, model } from 'mongoose';

import type { CurrencyPluginErrorContext, CurrencyPluginOptions, CurrencyPluginSuccessContext, CurrencyRateCache } from '../src/types';
import { connectTestDB, disconnectTestDB, clearDatabase } from './setup';
import { currencyConversionPlugin } from '../src';
import { SimpleCache } from '../src/utils/cache';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDoc = Record<string, any>;

// ── Helpers ────────────────────────────────────────────────────────────────

const RESULT_FIELD = { amount: Number, currency: String, date: Date };

let modelCount = 0;
function uniqueName() {
  return `TestModel_${++modelCount}`;
}

function buildSchema(extra: Record<string, unknown> = {}) {
  return new Schema({
    price: Number,
    currency: String,
    result: { ...RESULT_FIELD },
    ...extra,
  });
}

function addPlugin(
  schema: Schema,
  opts: Partial<CurrencyPluginOptions> & Record<string, unknown> = {},
) {
  schema.plugin(currencyConversionPlugin, {
    fields: [
      {
        sourcePath: 'price',
        currencyPath: 'currency',
        targetPath: 'result',
        toCurrency: 'EUR',
      },
    ],
    getRate: async () => 2,
    ...opts,
  });
  return model(uniqueName(), schema);
}

class MockCache implements CurrencyRateCache<number> {
  store = new Map<string, number>();
  async get(key: string) { return this.store.get(key); }
  async set(key: string, value: number) { this.store.set(key, value); }
}

// ── Suite ──────────────────────────────────────────────────────────────────

describe('currencyConversionPlugin', () => {
  beforeAll(connectTestDB);
  afterAll(disconnectTestDB);
  afterEach(clearDatabase);

  // ── Initialization ───────────────────────────────────────────────────────

  describe('initialization', () => {
    it('should throw if fields is undefined', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: undefined,
          getRate: async () => 1,
        } as unknown as CurrencyPluginOptions),
      ).to.throw('"fields" must be a non-empty array');
    });

    it('should throw if fields is not an array', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: 'not-an-array',
          getRate: async () => 1,
        } as unknown as CurrencyPluginOptions),
      ).to.throw('"fields" must be a non-empty array');
    });

    it('should throw if fields is an empty array', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, { fields: [], getRate: async () => 1 }),
      ).to.throw('"fields" must be a non-empty array');
    });

    it('should throw if getRate is not a function', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: 123 as never,
        }),
      ).to.throw('"getRate" must be a function');
    });

    it('should throw if rateValidation.min > rateValidation.max', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          rateValidation: { min: 100, max: 1 },
        }),
      ).to.throw('"rateValidation.min" must be <= "rateValidation.max"');
    });

    it('should throw if rateValidation.min is not a number', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          rateValidation: { min: 'low' as never },
        }),
      ).to.throw('"rateValidation.min" must be a number');
    });

    it('should throw if round is not a function', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          round: 'not-a-function' as never,
        }),
      ).to.throw('"round" must be a function');
    });

    it('should throw if onError is not a function', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          onError: 'not-a-function' as never,
        }),
      ).to.throw('"onError" must be a function');
    });

    it('should throw if onSuccess is not a function', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          onSuccess: 'not-a-function' as never,
        }),
      ).to.throw('"onSuccess" must be a function');
    });

    it('should throw if dateTransform is not a function', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          dateTransform: 'not-a-function' as never,
        }),
      ).to.throw('"dateTransform" must be a function');
    });

    it('should throw if toCurrency in a field config is invalid', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'FAKE' }],
          getRate: async () => 1,
        }),
      ).to.throw('invalid toCurrency "FAKE"');
    });

    it('should throw if fallbackRate is negative', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          fallbackRate: -1,
        }),
      ).to.throw('"fallbackRate" must be a non-negative number');
    });

    it('should throw if fallbackRate is not a number', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          fallbackRate: 'bad' as never,
        }),
      ).to.throw('"fallbackRate" must be a non-negative number');
    });

    it('should throw if concurrency is less than 1', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          concurrency: 0,
        }),
      ).to.throw('"concurrency" must be a number >= 1');
    });

    it('should throw if rateValidation is not an object', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          rateValidation: 'bad' as never,
        }),
      ).to.throw('"rateValidation" must be an object');
    });

    it('should throw if rateValidation.max is not a number', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [{ sourcePath: 'a', currencyPath: 'b', targetPath: 'c', toCurrency: 'EUR' }],
          getRate: async () => 1,
          rateValidation: { max: 'high' as never },
        }),
      ).to.throw('"rateValidation.max" must be a number');
    });

    it('should throw if two fields share the same targetPath', () => {
      const schema = {} as Schema;
      expect(() =>
        currencyConversionPlugin(schema, {
          fields: [
            { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
            { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'GBP' },
          ],
          getRate: async () => 1,
        }),
      ).to.throw('duplicate targetPath "result"');
    });
  });

  // ── SimpleCache ───────────────────────────────────────────────────────────

  describe('SimpleCache', () => {
    it('should throw when ttlMinutes is 0', () => {
      expect(() => new SimpleCache(0)).to.throw('ttlMinutes must be > 0');
    });

    it('should throw when ttlMinutes is negative', () => {
      expect(() => new SimpleCache(-1)).to.throw('ttlMinutes must be > 0');
    });

    it('should work normally with a positive ttlMinutes', () => {
      const cache = new SimpleCache(1);
      cache.set('key', 42);
      expect(cache.get('key')).to.equal(42);
      cache.destroy();
    });
  });

  // ── pre-save ─────────────────────────────────────────────────────────────

  describe('pre("save")', () => {
    it('should convert currency and store result on save', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(20);
      expect(saved?.result.currency).to.equal('EUR');
      expect(saved?.result.date).to.be.instanceOf(Date);
    });

    it('should skip conversion when amount is non-numeric', async () => {
      const schema = new Schema({ price: Schema.Types.Mixed, currency: String, result: { ...RESULT_FIELD } });
      addPlugin(schema);
      const Doc = model(uniqueName(), schema);

      for (const badValue of [{}, [], 'abc']) {
        const doc = await new Doc({ price: badValue, currency: 'USD' }).save();
        const saved = await Doc.findById(doc._id).lean() as AnyDoc;
        expect(saved?.result).to.be.undefined;
      }
    });

    it('should skip conversion if price is missing', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = await new Doc({ currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should skip conversion if currency is missing', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = await new Doc({ price: 10 }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should skip conversion when fromCurrency equals toCurrency', async () => {
      const Doc = addPlugin(buildSchema());
      // EUR → EUR: same currency, no conversion
      const doc = await new Doc({ price: 10, currency: 'EUR' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should skip conversion for invalid source currency code', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = await new Doc({ price: 10, currency: 'FAKE' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should apply a custom round function', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => 1.555,
        round: (v: number) => Math.floor(v * 100) / 100,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(15.55);
    });

    it('should use datePath when provided', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        txDate: Date,
        result: { ...RESULT_FIELD },
      });
      let capturedDate: Date | undefined;
      schema.plugin(currencyConversionPlugin, {
        fields: [
          {
            sourcePath: 'price',
            currencyPath: 'currency',
            datePath: 'txDate',
            targetPath: 'result',
            toCurrency: 'EUR',
          },
        ],
        getRate: async (_f, _t, date) => { capturedDate = date; return 2; },
      });
      const Doc = model(uniqueName(), schema);
      const txDate = new Date('2024-06-01');
      await new Doc({ price: 10, currency: 'USD', txDate }).save();

      expect(capturedDate?.toISOString().slice(0, 10)).to.equal('2024-06-01');
    });

    it('should use current date when datePath points to an invalid date string', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        txDate: String,
        result: { ...RESULT_FIELD },
      });
      let capturedDate: Date | undefined;
      schema.plugin(currencyConversionPlugin, {
        fields: [
          {
            sourcePath: 'price',
            currencyPath: 'currency',
            datePath: 'txDate',
            targetPath: 'result',
            toCurrency: 'EUR',
          },
        ],
        getRate: async (_f, _t, date) => { capturedDate = date; return 2; },
      });
      const Doc = model(uniqueName(), schema);
      const before = new Date();
      await new Doc({ price: 10, currency: 'USD', txDate: 'not-a-date' }).save();
      const after = new Date();

      expect(capturedDate).to.be.instanceOf(Date);
      expect(capturedDate?.getTime()).to.be.within(before.getTime() - 1000, after.getTime() + 1000);
    });

    it('should apply dateTransform to the conversion date', async () => {
      const fixedDate = new Date(Date.UTC(2000, 0, 1));
      let capturedDate: Date | undefined;
      const Doc = addPlugin(buildSchema(), {
        getRate: async (_f: string, _t: string, date?: Date) => { capturedDate = date; return 2; },
        dateTransform: () => fixedDate,
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(capturedDate?.toISOString()).to.equal(fixedDate.toISOString());
    });

    it('should skip conversion and warn when field has no targetPath', async () => {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(String(args[0]));

      const schema = buildSchema();
      schema.plugin(currencyConversionPlugin, {
        fields: [{ sourcePath: 'price', currencyPath: 'currency', targetPath: '' as never, toCurrency: 'EUR' }],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      await new Doc({ price: 10, currency: 'USD' }).save();
      console.warn = origWarn;

      const saved = await Doc.findOne({ price: 10 }).lean() as AnyDoc;
      expect(saved?.result).to.be.undefined;
      expect(warnings.some((w) => w.includes("'targetPath' is required"))).to.be.true;
    });

    it('should skip conversion and warn when targetPath does not exist in schema', async () => {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(String(args[0]));

      const schema = buildSchema();
      schema.plugin(currencyConversionPlugin, {
        fields: [{ sourcePath: 'price', currencyPath: 'currency', targetPath: 'nonExistentPath', toCurrency: 'EUR' }],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      await new Doc({ price: 10, currency: 'USD' }).save();
      console.warn = origWarn;

      const saved = await Doc.findOne({ price: 10 }).lean() as AnyDoc;
      expect(saved?.result).to.be.undefined;
      expect(warnings.some((w) => w.includes('does not exist in schema'))).to.be.true;
    });

    it('should send warnings and errors to a custom logger', async () => {
      const warns: unknown[] = [];
      const errors: unknown[] = [];
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('boom'); },
        logger: { warn: (...a) => warns.push(a[0]), error: (...a) => errors.push(a[0]) },
      });

      await new Doc({ price: 5, currency: 'XYZ' }).save();
      await new Doc({ price: 5, currency: 'USD' }).save();

      expect(warns).toHaveLength(1);
      expect(errors).toHaveLength(1);
    });

    it('should throw if logger lacks warn or error', () => {
      expect(() => addPlugin(buildSchema(), { logger: { warn: () => {} } as never })).toThrow(/logger/);
    });

    it('should skip conversion when $locals.skipCurrencyConversion is true', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = new Doc({ price: 10, currency: 'USD' });
      doc.$locals.skipCurrencyConversion = true;
      await doc.save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should also reject fallbackRate when it is out of rateValidation bounds', async () => {
      let capturedError: unknown;
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('service down'); },
        rateValidation: { min: 0, max: 10 },
        fallbackRate: 999, // out of bounds
        onError: (ctx) => { capturedError = ctx.error; },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(capturedError).to.be.instanceOf(Error);
      expect((capturedError as Error).message).to.include('out of bounds');
    });

    it('should use fallbackRate when it is within rateValidation bounds', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('service down'); },
        rateValidation: { min: 0, max: 10 },
        fallbackRate: 5, // within bounds
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(50);
    });

    it('should accept a rate of 0 when rateValidation has no explicit min', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => 0,
        rateValidation: { max: 10 }, // no min — should default to 0, not Number.EPSILON
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(0);
    });

    it('should reject rate outside rateValidation bounds and call onError', async () => {
      let capturedError: unknown;
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => 999,
        rateValidation: { min: 0, max: 10 },
        onError: (ctx) => { capturedError = ctx.error; },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(capturedError).to.be.instanceOf(Error);
      expect((capturedError as Error).message).to.include('out of bounds');
    });

    it('should call onSuccess after a successful conversion', async () => {
      const calls: CurrencyPluginSuccessContext[] = [];
      const Doc = addPlugin(buildSchema(), { onSuccess: (ctx) => { calls.push(ctx); } });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(calls).to.have.length(1);
      expect(calls[0]?.field).to.equal('price');
      expect(calls[0]?.fromCurrency).to.equal('USD');
      expect(calls[0]?.toCurrency).to.equal('EUR');
      expect(calls[0]?.originalAmount).to.equal(10);
      expect(calls[0]?.convertedAmount).to.equal(20);
      expect(calls[0]?.rate).to.equal(2);
      expect(calls[0]?.date).to.be.instanceOf(Date);
      expect(calls[0]?.usedFallback).to.equal(false);
    });

    it('should set usedFallback: true in onSuccess when fallbackRate is used', async () => {
      const calls: CurrencyPluginSuccessContext[] = [];
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('down'); },
        fallbackRate: 3,
        onSuccess: (ctx) => { calls.push(ctx); },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(calls).to.have.length(1);
      expect(calls[0]?.usedFallback).to.equal(true);
      expect(calls[0]?.rate).to.equal(3);
    });

    it('should not fail save when cache.get() throws', async () => {
      const brokenCache: CurrencyRateCache<number> = {
        get: async () => { throw new Error('cache read unavailable'); },
        set: async () => undefined,
      };
      const Doc = addPlugin(buildSchema(), { cache: brokenCache });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      // cache miss fallback → getRate called → conversion succeeds
      expect(saved?.result.amount).to.equal(20);
    });

    it('should not fail save when cache.set() throws', async () => {
      const brokenCache: CurrencyRateCache<number> = {
        get: async () => undefined,
        set: async () => { throw new Error('cache unavailable'); },
      };
      const Doc = addPlugin(buildSchema(), { cache: brokenCache });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(20);
    });

    it('should use fallbackRate when getRate throws', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('service down'); },
        fallbackRate: 3,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(30);
    });

    it('should use fallbackRate when getRate returns NaN', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => NaN,
        fallbackRate: 5,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(50);
    });

    it('should use fallbackRate when getRate returns Infinity', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => Infinity,
        fallbackRate: 5,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(50);
    });

    it('should use fallbackRate when getRate returns -Infinity', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => -Infinity,
        fallbackRate: 5,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(50);
    });

    it('should call onError when getRate returns Infinity and no fallbackRate is set', async () => {
      let capturedError: unknown;
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => Infinity,
        onError: (ctx) => { capturedError = ctx.error; },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(capturedError).to.be.instanceOf(Error);
    });

    it('should use fallbackRate when getRate returns a negative rate', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => -1.5,
        fallbackRate: 5,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result.amount).to.equal(50);
    });

    it('should call onError when getRate returns a negative rate and no fallbackRate is set', async () => {
      let capturedError: unknown;
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => -1,
        onError: (ctx) => { capturedError = ctx.error; },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(capturedError).to.be.instanceOf(Error);
    });

    it('should call onError when getRate throws', async () => {
      let ctx: CurrencyPluginErrorContext | undefined;
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('fail'); },
        onError: (c: CurrencyPluginErrorContext) => { ctx = c; },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();

      expect(ctx).to.exist;
      expect(ctx?.field).to.equal('price');
      expect(ctx?.fromCurrency).to.equal('USD');
      expect(ctx?.toCurrency).to.equal('EUR');
      expect(ctx?.error).to.be.instanceOf(Error);
    });

    it('should log to console.error when getRate throws and onError is not set', async () => {
      const logged: string[] = [];
      const origError = console.error;
      console.error = (msg: string) => logged.push(msg);

      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('fail'); },
      });
      await new Doc({ price: 10, currency: 'USD' }).save();
      console.error = origError;

      expect(logged.some((m) => m.includes('Error converting'))).to.be.true;
    });

    it('should rollback already-converted fields when rollbackOnError is true', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f, to) => {
          if (to === 'GBP') throw new Error('fail GBP');
          return 2;
        },
        rollbackOnError: true,
      });
      const Doc = model(uniqueName(), schema);
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
      expect(saved?.result2).to.be.undefined;
    });

    it('should use cache and avoid duplicate getRate calls', async () => {
      let rateCalls = 0;
      const cache = new MockCache();
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { rateCalls++; return 2; },
        cache,
      });

      await new Doc({ price: 10, currency: 'USD' }).save();
      await new Doc({ price: 20, currency: 'USD' }).save();

      expect(rateCalls).to.equal(1);
    });

    it('should use cache hit and not call getRate', async () => {
      let rateCalls = 0;
      const cache: CurrencyRateCache<number> = {
        get: async () => 5,
        set: async () => {},
      };
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { rateCalls++; return 2; },
        cache,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(rateCalls).to.equal(0);
      expect(saved?.result.amount).to.equal(50);
    });

    it('should restrict conversion to allowedCurrencyCodes', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => 2,
        allowedCurrencyCodes: ['EUR', 'GBP'],
      });
      // USD not in the allowed list → skip
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result).to.be.undefined;
    });

    it('should not throw if conversion fails without fallbackRate (no onError)', async () => {
      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('fail'); },
      });
      let threw = false;
      try { await new Doc({ price: 10, currency: 'USD' }).save(); } catch { threw = true; }
      expect(threw).to.be.false;
    });

    it('should use original date and complete conversion when dateTransform throws', async () => {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(String(args[0]));

      let capturedDate: Date | undefined;
      const before = new Date();
      const Doc = addPlugin(buildSchema(), {
        getRate: async (_f: string, _t: string, date?: Date) => { capturedDate = date; return 2; },
        dateTransform: () => { throw new Error('transform error'); },
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const after = new Date();
      console.warn = origWarn;

      const saved = await Doc.findById(doc._id).lean() as AnyDoc;
      expect(saved?.result.amount).to.equal(20);
      expect(capturedDate?.getTime()).to.be.within(before.getTime() - 1000, after.getTime() + 1000);
      expect(warnings.some((w) => w.includes('dateTransform threw'))).to.be.true;
    });

    it('should use original date when dateTransform returns an invalid Date', async () => {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(String(args[0]));

      let capturedDate: Date | undefined;
      const before = new Date();
      const Doc = addPlugin(buildSchema(), {
        getRate: async (_f: string, _t: string, date?: Date) => { capturedDate = date; return 2; },
        dateTransform: () => new Date('invalid'),
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const after = new Date();
      console.warn = origWarn;

      const saved = await Doc.findById(doc._id).lean() as AnyDoc;
      expect(saved?.result.amount).to.equal(20);
      expect(capturedDate?.getTime()).to.be.within(before.getTime() - 1000, after.getTime() + 1000);
      expect(warnings.some((w) => w.includes('invalid Date'))).to.be.true;
    });

    it('should fall back to unrounded amount when round() returns a non-finite value', async () => {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(String(args[0]));

      const Doc = addPlugin(buildSchema(), {
        getRate: async () => 2,
        round: () => NaN,
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      console.warn = origWarn;

      const saved = await Doc.findById(doc._id).lean() as AnyDoc;
      expect(saved?.result.amount).to.equal(20); // 10 * 2, unrounded
      expect(warnings.some((w) => w.includes('round()'))).to.be.true;
    });

    it('should not break save when onSuccess callback throws', async () => {
      const errors: unknown[] = [];
      const origError = console.error;
      console.error = (...args: unknown[]) => errors.push(args[0]);

      const Doc = addPlugin(buildSchema(), {
        onSuccess: () => { throw new Error('onSuccess boom'); },
      });
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      console.error = origError;

      const saved = await Doc.findById(doc._id).lean() as AnyDoc;
      expect(saved?.result.amount).to.equal(20);
      expect(errors.some((e) => String(e).includes('onSuccess callback threw'))).to.be.true;
    });

    it('should not break save when onError callback throws', async () => {
      const errors: unknown[] = [];
      const origError = console.error;
      console.error = (...args: unknown[]) => errors.push(args[0]);

      const Doc = addPlugin(buildSchema(), {
        getRate: async () => { throw new Error('rate fail'); },
        onError: () => { throw new Error('onError boom'); },
      });
      let threw = false;
      try { await new Doc({ price: 10, currency: 'USD' }).save(); } catch { threw = true; }
      console.error = origError;

      expect(threw).to.be.false;
      expect(errors.some((e) => String(e).includes('onError callback threw'))).to.be.true;
    });
  });

  // ── updateOne ────────────────────────────────────────────────────────────

  describe('pre("updateOne")', () => {
    it('should convert currency on updateOne with $set', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { $set: { price: 10, currency: 'USD' } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result.amount).to.equal(20);
    });

    it('should convert currency on updateOne without $set', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { price: 20, currency: 'USD' });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result.amount).to.equal(40);
    });

    it('should rollback already-converted fields on updateOne when rollbackOnError is true', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f: string, to: string) => {
          if (to === 'GBP') throw new Error('fail GBP');
          return 2;
        },
        rollbackOnError: true,
      });
      const Doc = model(uniqueName(), schema);
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne(
        { _id: created._id },
        { $set: { price: 10, currency: 'USD' } },
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      // rollback: result should not have been set
      expect(updated?.result).to.be.undefined;
      expect(updated?.result2).to.be.undefined;
    });

    it('should convert currency on updateOne with dotted keys in $set', async () => {
      const schema = new Schema({
        price: { value: Number, currency: String },
        priceConverted: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price.value', currencyPath: 'price.currency', targetPath: 'priceConverted', toCurrency: 'EUR' },
        ],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      const created = await new Doc({ price: { value: 5, currency: 'USD' } }).save();

      await Doc.updateOne(
        { _id: created._id },
        { $set: { 'price.value': 30, 'price.currency': 'USD' } },
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.priceConverted.amount).to.equal(60);
    });

    it('should convert currency on updateOne mixing top-level fields and $set', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { price: 7, $set: { currency: 'USD' } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result.amount).to.equal(14);
    });

    it('should skip conversion on updateOne when skipCurrencyConversion option is true', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();
      // first save: price 5 * rate 2 = result.amount 10

      await Doc.updateOne(
        { _id: created._id },
        { $set: { price: 100, currency: 'USD' } },
        { skipCurrencyConversion: true } as never,
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      // conversion skipped → result.amount still 10, not 200
      expect(updated?.result.amount).to.equal(10);
    });
  });

  // ── findOneAndUpdate ─────────────────────────────────────────────────────

  describe('pre("findOneAndUpdate")', () => {
    it('should convert currency on findOneAndUpdate', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      const updated = await Doc.findOneAndUpdate(
        { _id: created._id },
        { $set: { price: 15, currency: 'USD' } },
        { returnDocument: 'after' },
      );

      expect((updated as AnyDoc)?.result.amount).to.equal(30);
    });

    it('should rollback already-converted fields on findOneAndUpdate when rollbackOnError is true', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f: string, to: string) => {
          if (to === 'GBP') throw new Error('fail GBP');
          return 2;
        },
        rollbackOnError: true,
      });
      const Doc = model(uniqueName(), schema);
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.findOneAndUpdate(
        { _id: created._id },
        { $set: { price: 10, currency: 'USD' } },
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result).to.be.undefined;
      expect(updated?.result2).to.be.undefined;
    });

    it('should skip conversion on findOneAndUpdate when skipCurrencyConversion is true', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();
      // first save: result.amount = 10

      await Doc.findOneAndUpdate(
        { _id: created._id },
        { $set: { price: 100, currency: 'USD' } },
        { skipCurrencyConversion: true } as never,
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result.amount).to.equal(10); // unchanged
    });
  });

  // ── updateMany ───────────────────────────────────────────────────────────

  describe('pre("updateMany")', () => {
    it('should convert currency on updateMany', async () => {
      const Doc = addPlugin(buildSchema());
      await new Doc({ price: 5, currency: 'USD' }).save();
      await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateMany({}, { $set: { price: 10, currency: 'USD' } });
      const docs = await Doc.find({}).lean() as AnyDoc[];

      for (const doc of docs) {
        expect(doc.result.amount).to.equal(20);
      }
    });

    it('should rollback already-converted fields on updateMany when rollbackOnError is true', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f: string, to: string) => {
          if (to === 'GBP') throw new Error('fail GBP');
          return 2;
        },
        rollbackOnError: true,
      });
      const Doc = model(uniqueName(), schema);
      await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateMany({}, { $set: { price: 10, currency: 'USD' } });
      const docs = await Doc.find({}).lean() as AnyDoc[];

      for (const doc of docs) {
        expect(doc.result).to.be.undefined;
        expect(doc.result2).to.be.undefined;
      }
    });

    it('should skip conversion on updateMany when skipCurrencyConversion is true', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();
      // first save: result.amount = 10

      await Doc.updateMany(
        { _id: created._id },
        { $set: { price: 100, currency: 'USD' } },
        { skipCurrencyConversion: true } as never,
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;

      expect(updated?.result.amount).to.equal(10); // unchanged
    });
  });

  // ── $setOnInsert ─────────────────────────────────────────────────────────

  describe('$setOnInsert (upsert)', () => {
    it('should convert currency in $setOnInsert on upsert insert', async () => {
      const Doc = addPlugin(buildSchema());

      // Use a filter that won't match any document to force an insert
      await Doc.updateOne(
        { price: -999 },
        { $setOnInsert: { price: 10, currency: 'USD' } },
        { upsert: true },
      );
      const doc = await Doc.findOne({ price: 10 }).lean() as AnyDoc;

      expect(doc?.result.amount).to.equal(20);
    });
  });

  // ── partial updates ──────────────────────────────────────────────────────

  describe('partial updates', () => {
    it('should reject updateOne that sets the amount without the currency', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await expect(
        Doc.updateOne({ _id: created._id }, { $set: { price: 50 } }),
      ).rejects.toThrow(/sets 'price' without 'currency'/);
      const unchanged = await Doc.findById(created._id).lean() as AnyDoc;
      expect(unchanged?.price).to.equal(5);
      expect(unchanged?.result.amount).to.equal(10);
    });

    it('should reject a top-level currency-only update on updateMany', async () => {
      const Doc = addPlugin(buildSchema());
      await new Doc({ price: 5, currency: 'USD' }).save();

      await expect(Doc.updateMany({}, { currency: 'GBP' })).rejects.toThrow(/without 'price'/);
    });

    it('should reject findOneAndUpdate missing the datePath when the field has one', async () => {
      const Doc = addPlugin(buildSchema({ txDate: Date }), {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', datePath: 'txDate', targetPath: 'result', toCurrency: 'EUR' },
        ],
      });
      const created = await new Doc({ price: 5, currency: 'USD', txDate: new Date('2025-01-01') }).save();

      await expect(
        Doc.findOneAndUpdate({ _id: created._id }, { $set: { price: 50, currency: 'USD' } }),
      ).rejects.toThrow(/without 'txDate'/);
    });

    it('should reject a partial $setOnInsert', async () => {
      const Doc = addPlugin(buildSchema());

      await expect(
        Doc.updateOne({ price: -1 }, { $setOnInsert: { price: 10 } }, { upsert: true }),
      ).rejects.toThrow(/\$setOnInsert sets 'price' without 'currency'/);
    });

    it('should clear the converted value when the amount is set to null', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { $set: { price: null } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.price).to.equal(null);
      expect(updated?.result).to.be.undefined;
    });

    it('should clear the converted value when the currency is $unset', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateMany({}, { $unset: { currency: '' } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.currency).to.be.undefined;
      expect(updated?.result).to.be.undefined;
    });

    it('should clear the converted value when a parent of the source path is set to null', async () => {
      const schema = new Schema({
        price: { value: Number, currency: String },
        priceConverted: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price.value', currencyPath: 'price.currency', targetPath: 'priceConverted', toCurrency: 'EUR' },
        ],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      const created = await new Doc({ price: { value: 5, currency: 'USD' } }).save();

      await Doc.findOneAndUpdate({ _id: created._id }, { $set: { price: null } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.priceConverted).to.be.undefined;
    });

    it('should clear the converted value on save when the amount is removed', async () => {
      const Doc = addPlugin(buildSchema());
      const doc = await new Doc({ price: 5, currency: 'USD' }).save();

      doc.set('price', null);
      await doc.save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;
      expect(saved?.result?.amount).to.be.undefined;
    });

    it('should reject $inc on the amount', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await expect(
        Doc.updateOne({ _id: created._id }, { $inc: { price: 1 } }),
      ).rejects.toThrow(/\$inc on 'price' cannot be converted/);
      const unchanged = await Doc.findById(created._id).lean() as AnyDoc;
      expect(unchanged?.price).to.equal(5);
    });

    it('should reject $rename onto a source path', async () => {
      const Doc = addPlugin(buildSchema({ oldCurrency: String }));
      await new Doc({ price: 5, currency: 'USD' }).save();

      await expect(
        Doc.updateMany({}, { $rename: { oldCurrency: 'currency' } }),
      ).rejects.toThrow(/\$rename on 'currency'/);
    });

    it('should reject $currentDate on the datePath', async () => {
      const Doc = addPlugin(buildSchema({ txDate: Date }), {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', datePath: 'txDate', targetPath: 'result', toCurrency: 'EUR' },
        ],
      });
      await new Doc({ price: 5, currency: 'USD', txDate: new Date('2025-01-01') }).save();

      await expect(
        Doc.findOneAndUpdate({}, { $currentDate: { txDate: true } }),
      ).rejects.toThrow(/\$currentDate on 'txDate'/);
    });

    it('should allow $inc on fields that are not source paths', async () => {
      const Doc = addPlugin(buildSchema({ views: Number }));
      const created = await new Doc({ price: 5, currency: 'USD', views: 0 }).save();

      await Doc.updateOne({ _id: created._id }, { $inc: { views: 1 } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.views).to.equal(1);
      expect(updated?.result.amount).to.equal(10);
    });

    it('should allow $inc on the amount when skipCurrencyConversion is true', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { $inc: { price: 1 } }, { skipCurrencyConversion: true } as never);
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.price).to.equal(6);
    });

    it('should allow updates that do not touch any source field', async () => {
      const Doc = addPlugin(buildSchema({ name: String }));
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne({ _id: created._id }, { $set: { name: 'x' } });
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.name).to.equal('x');
      expect(updated?.result.amount).to.equal(10);
    });

    it('should allow a partial update when skipCurrencyConversion is true', async () => {
      const Doc = addPlugin(buildSchema());
      const created = await new Doc({ price: 5, currency: 'USD' }).save();

      await Doc.updateOne(
        { _id: created._id },
        { $set: { price: 50 } },
        { skipCurrencyConversion: true } as never,
      );
      const updated = await Doc.findById(created._id).lean() as AnyDoc;
      expect(updated?.price).to.equal(50);
    });
  });

  // ── nested paths ─────────────────────────────────────────────────────────

  describe('nested paths', () => {
    it('should read from nested sourcePath and write to nested targetPath', async () => {
      const schema = new Schema({
        price: {
          value: Number,
          currency: String,
          date: Date,
        },
        priceConverted: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          {
            sourcePath: 'price.value',
            currencyPath: 'price.currency',
            datePath: 'price.date',
            targetPath: 'priceConverted',
            toCurrency: 'EUR',
          },
        ],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      const doc = await new Doc({
        price: { value: 100, currency: 'USD', date: new Date('2025-01-01') },
      }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.priceConverted?.amount).to.equal(200);
      expect(saved?.priceConverted?.currency).to.equal('EUR');
    });

    it('should call onError before rollback and document should have reverted fields', async () => {
      const schema = new Schema({
        price: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      let errorCtxField: string | undefined;
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f, to) => {
          if (to === 'GBP') throw new Error('fail GBP');
          return 2;
        },
        rollbackOnError: true,
        onError: (ctx) => { errorCtxField = ctx.field; },
      });
      const Doc = model(uniqueName(), schema);
      const doc = await new Doc({ price: 10, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      // onError called with the failing field
      expect(errorCtxField).to.equal('price');
      // rollback: previously converted result also reverted
      expect(saved?.result).to.be.undefined;
      expect(saved?.result2).to.be.undefined;
    });

    it('should not let two schemas with the plugin interfere with each other', async () => {
      const schemaA = new Schema({ price: Number, currency: String, result: { ...RESULT_FIELD } });
      schemaA.plugin(currencyConversionPlugin, {
        fields: [{ sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' }],
        getRate: async () => 3,
      });

      const schemaB = new Schema({ price: Number, currency: String, result: { ...RESULT_FIELD } });
      schemaB.plugin(currencyConversionPlugin, {
        fields: [{ sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'GBP' }],
        getRate: async () => 5,
      });

      const ModelA = model(uniqueName(), schemaA);
      const ModelB = model(uniqueName(), schemaB);

      const docA = await new ModelA({ price: 10, currency: 'USD' }).save();
      const docB = await new ModelB({ price: 10, currency: 'USD' }).save();
      const savedA = await ModelA.findById(docA._id).lean() as AnyDoc;
      const savedB = await ModelB.findById(docB._id).lean() as AnyDoc;

      // each model uses its own rate and toCurrency
      expect(savedA?.result.amount).to.equal(30);
      expect(savedA?.result.currency).to.equal('EUR');
      expect(savedB?.result.amount).to.equal(50);
      expect(savedB?.result.currency).to.equal('GBP');
    });

    it('should process fields sequentially with concurrency: 1', async () => {
      const callOrder: number[] = [];
      const schema = new Schema({
        price: Number,
        price2: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price2', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async (_f, to) => {
          callOrder.push(to === 'EUR' ? 1 : 2);
          return 2;
        },
        concurrency: 1,
      });
      const Doc = model(uniqueName(), schema);
      await new Doc({ price: 10, price2: 20, currency: 'USD' }).save();

      expect(callOrder).to.deep.equal([1, 2]); // called one at a time, in order
    });

    it('should handle multiple fields in parallel', async () => {
      const schema = new Schema({
        price: Number,
        price2: Number,
        currency: String,
        result: { ...RESULT_FIELD },
        result2: { ...RESULT_FIELD },
      });
      schema.plugin(currencyConversionPlugin, {
        fields: [
          { sourcePath: 'price', currencyPath: 'currency', targetPath: 'result', toCurrency: 'EUR' },
          { sourcePath: 'price2', currencyPath: 'currency', targetPath: 'result2', toCurrency: 'GBP' },
        ],
        getRate: async () => 2,
      });
      const Doc = model(uniqueName(), schema);
      const doc = await new Doc({ price: 10, price2: 20, currency: 'USD' }).save();
      const saved = await Doc.findById(doc._id).lean() as AnyDoc;

      expect(saved?.result?.amount).to.equal(20);
      expect(saved?.result2?.amount).to.equal(40);
    });
  });
});
