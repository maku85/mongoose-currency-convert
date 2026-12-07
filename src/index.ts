import type { Schema, Document } from "mongoose";

import type { CurrencyPluginOptions } from "./types";
import {
  defaultRound,
  getNestedValue,
  getPathArray,
  isValidCurrencyCode,
  setNestedValue,
} from "./utils/helpers";

/**
 * Mongoose plugin that automatically converts currency fields on save and update operations.
 *
 * ## Error handling policy
 *
 * The plugin uses a three-tier strategy depending on when and where an error occurs:
 *
 * 1. **Initialization errors** (`throw`): Missing or invalid required options (`fields`, `getRate`)
 *    cause an immediate `Error` to be thrown when the plugin is registered. These are
 *    programmer errors and must be fixed before the application starts.
 *
 * 2. **Field validation warnings** (`logger.warn` + skip): Invalid field configurations
 *    detected at conversion time (missing `targetPath`, invalid currency code, non-numeric
 *    `amount`, invalid date) are logged as warnings and the field is silently skipped.
 *    The document is still saved with the remaining conversions applied.
 *
 * 3. **Rate fetch errors** (`onError` callback or `logger.error`): Errors thrown by `getRate`
 *    or invalid rates returned by it are passed to the `onError` callback if provided,
 *    otherwise logged via `logger.error` (`console` by default). If `fallbackRate` is set it is used instead.
 *    If `rollbackOnError` is `true`, all previously converted fields in that document are
 *    reverted before the save continues.
 */
export function currencyConversionPlugin(schema: Schema, options: CurrencyPluginOptions) {
  const {
    fields,
    getRate,
    round = defaultRound,
    allowedCurrencyCodes,
    onError,
    onSuccess,
    fallbackRate,
    rollbackOnError,
    cache,
    dateTransform,
    concurrency = 5,
    rateValidation,
    logger = console,
  } = options;

  if (!fields || !Array.isArray(fields) || fields.length === 0) {
    throw new Error('[mongoose-currency-convert] option "fields" must be a non-empty array');
  }

  if (typeof getRate !== "function") {
    throw new Error('[mongoose-currency-convert] option "getRate" must be a function');
  }

  if (options.round !== undefined && typeof options.round !== "function") {
    throw new Error('[mongoose-currency-convert] option "round" must be a function');
  }

  if (options.onError !== undefined && typeof options.onError !== "function") {
    throw new Error('[mongoose-currency-convert] option "onError" must be a function');
  }

  if (options.onSuccess !== undefined && typeof options.onSuccess !== "function") {
    throw new Error('[mongoose-currency-convert] option "onSuccess" must be a function');
  }

  if (options.dateTransform !== undefined && typeof options.dateTransform !== "function") {
    throw new Error('[mongoose-currency-convert] option "dateTransform" must be a function');
  }

  if (
    options.logger !== undefined &&
    (typeof options.logger?.warn !== "function" || typeof options.logger?.error !== "function")
  ) {
    throw new Error(
      '[mongoose-currency-convert] option "logger" must have "warn" and "error" functions',
    );
  }

  const targetPaths = new Set<string>();
  for (const field of fields) {
    if (!isValidCurrencyCode(field.toCurrency, allowedCurrencyCodes)) {
      throw new Error(
        `[mongoose-currency-convert] invalid toCurrency "${field.toCurrency}" in field config`,
      );
    }
    if (targetPaths.has(field.targetPath)) {
      throw new Error(
        `[mongoose-currency-convert] duplicate targetPath "${field.targetPath}" in field config`,
      );
    }
    targetPaths.add(field.targetPath);
  }

  if (
    options.fallbackRate !== undefined &&
    (typeof options.fallbackRate !== "number" || options.fallbackRate < 0)
  ) {
    throw new Error(
      '[mongoose-currency-convert] option "fallbackRate" must be a non-negative number',
    );
  }

  if (
    options.concurrency !== undefined &&
    (typeof options.concurrency !== "number" || options.concurrency < 1)
  ) {
    throw new Error('[mongoose-currency-convert] option "concurrency" must be a number >= 1');
  }

  if (rateValidation !== undefined) {
    if (typeof rateValidation !== "object" || rateValidation === null) {
      throw new Error('[mongoose-currency-convert] option "rateValidation" must be an object');
    }
    if (rateValidation.min !== undefined && typeof rateValidation.min !== "number") {
      throw new Error('[mongoose-currency-convert] option "rateValidation.min" must be a number');
    }
    if (rateValidation.max !== undefined && typeof rateValidation.max !== "number") {
      throw new Error('[mongoose-currency-convert] option "rateValidation.max" must be a number');
    }
    if (
      rateValidation.min !== undefined &&
      rateValidation.max !== undefined &&
      rateValidation.min > rateValidation.max
    ) {
      throw new Error(
        '[mongoose-currency-convert] option "rateValidation.min" must be <= "rateValidation.max"',
      );
    }
  }

  async function applyCurrencyConversion(
    doc: Record<string, unknown>,
  ): Promise<Map<string, unknown>> {
    const results = new Map<string, unknown>();

    type WorkItem = {
      field: (typeof fields)[number];
      amount: number;
      fromCurrency: string;
      conversionDate: Date;
      cacheKey: string;
    };
    const workItems: WorkItem[] = [];

    for (const field of fields) {
      const { sourcePath, currencyPath, datePath, targetPath, toCurrency } = field;

      if (!targetPath) {
        logger.warn(
          `[mongoose-currency-convert] WARNING: 'targetPath' is required in field config`,
        );
        continue;
      }

      if (!schema.path(`${targetPath}.amount`)) {
        logger.warn(
          `[mongoose-currency-convert] WARNING: targetPath '${targetPath}' does not exist in schema`,
        );
        continue;
      }

      const amount = getNestedValue(doc, sourcePath);
      if (amount == null) continue;
      if (typeof amount !== "number" || Number.isNaN(amount)) {
        logger.warn(
          `[mongoose-currency-convert] WARNING: non-numeric amount at path '${sourcePath}': (${typeof amount})`,
        );
        continue;
      }

      const fromCurrency = getNestedValue(doc, currencyPath);
      if (typeof fromCurrency !== "string" || !fromCurrency) {
        logger.warn(
          `[mongoose-currency-convert] Missing or invalid source currency at path: ${currencyPath}`,
        );
        continue;
      }

      if (!isValidCurrencyCode(fromCurrency, allowedCurrencyCodes)) {
        logger.warn(`[mongoose-currency-convert] Invalid source currency code: ${fromCurrency}`);
        continue;
      }

      if (fromCurrency.toUpperCase() === toCurrency.toUpperCase()) continue;

      const dateValue = datePath ? getNestedValue(doc, datePath) : undefined;
      let conversionDate =
        dateValue &&
        (typeof dateValue === "string" ||
          typeof dateValue === "number" ||
          dateValue instanceof Date)
          ? new Date(dateValue)
          : new Date();
      if (Number.isNaN(conversionDate.getTime())) {
        logger.warn(
          `[mongoose-currency-convert] Invalid date value at path '${datePath}', using current date`,
        );
        conversionDate = new Date();
      }

      if (dateTransform) {
        try {
          const transformed = dateTransform(conversionDate);
          if (transformed instanceof Date && !Number.isNaN(transformed.getTime())) {
            conversionDate = transformed;
          } else {
            logger.warn(
              `[mongoose-currency-convert] dateTransform returned an invalid Date for field '${sourcePath}', using original date`,
            );
          }
        } catch (transformErr) {
          logger.warn(
            `[mongoose-currency-convert] dateTransform threw for field '${sourcePath}', using original date:`,
            transformErr,
          );
        }
      }

      const cacheKey = `${fromCurrency.toUpperCase()}_${toCurrency.toUpperCase()}_${conversionDate.toISOString().slice(0, 10)}`;
      workItems.push({ field, amount, fromCurrency, conversionDate, cacheKey });
    }

    type RateResult =
      | { success: true; rate: number; usedFallback: boolean }
      | { success: false; error: unknown };

    async function fetchRate({
      field,
      fromCurrency,
      conversionDate,
      cacheKey,
    }: WorkItem): Promise<RateResult> {
      try {
        let rate: number | undefined;
        let usedFallback = false;
        if (cache) {
          try {
            rate = await cache.get(cacheKey);
          } catch (cacheErr) {
            logger.warn("[mongoose-currency-convert] cache.get() failed:", cacheErr);
          }
        }

        if (rate === undefined) {
          rate = await getRate(fromCurrency, field.toCurrency, conversionDate);
          if (cache && rate !== undefined && Number.isFinite(rate)) {
            try {
              await cache.set(cacheKey, rate);
            } catch (cacheErr) {
              logger.warn("[mongoose-currency-convert] cache.set() failed:", cacheErr);
            }
          }
        }

        if (rate == null || !Number.isFinite(rate) || rate < 0) {
          if (typeof fallbackRate === "number") {
            rate = fallbackRate;
            usedFallback = true;
          } else {
            throw new Error("Invalid rate");
          }
        }

        if (rateValidation) {
          const { min = 0, max } = rateValidation;
          if (rate < min || (max !== undefined && rate > max)) {
            throw new Error(
              `Rate ${rate} is out of bounds [${min}, ${max ?? "∞"}] for ${fromCurrency}→${field.toCurrency}`,
            );
          }
        }

        return { success: true, rate, usedFallback };
      } catch (error) {
        if (typeof fallbackRate === "number") {
          if (rateValidation) {
            const { min = 0, max } = rateValidation;
            if (fallbackRate < min || (max !== undefined && fallbackRate > max)) {
              return {
                success: false,
                error: new Error(
                  `Fallback rate ${fallbackRate} is also out of bounds [${min}, ${max ?? "∞"}] for ${fromCurrency}→${field.toCurrency}`,
                ),
              };
            }
          }
          return { success: true, rate: fallbackRate, usedFallback: true };
        }
        return { success: false, error };
      }
    }

    const limit = Math.max(1, concurrency);
    const rateResults: RateResult[] = [];
    for (let i = 0; i < workItems.length; i += limit) {
      const batch = workItems.slice(i, i + limit);
      rateResults.push(...(await Promise.all(batch.map(fetchRate))));
    }

    const convertedFields: string[] = [];
    for (let i = 0; i < workItems.length; i++) {
      const { field, amount, fromCurrency, conversionDate } = workItems[i];
      const { sourcePath, targetPath, toCurrency } = field;
      const rateResult = rateResults[i];

      if (!rateResult.success) {
        if (onError) {
          try {
            await onError({
              field: sourcePath,
              fromCurrency,
              toCurrency,
              date: conversionDate,
              error: rateResult.error,
            });
          } catch (callbackErr) {
            logger.error("[mongoose-currency-convert] onError callback threw:", callbackErr);
          }
        } else {
          logger.error(
            `[mongoose-currency-convert] Error converting ${sourcePath}:`,
            rateResult.error,
          );
        }
        if (rollbackOnError) {
          for (const convertedField of convertedFields) {
            setNestedValue(doc, convertedField, undefined);
            results.delete(convertedField);
          }
          break;
        }
        continue;
      }

      const rawAmount = Number(amount) * rateResult.rate;
      const roundedAmount = round(rawAmount);
      if (!Number.isFinite(roundedAmount)) {
        logger.warn(
          `[mongoose-currency-convert] WARNING: round() returned a non-finite value for field '${sourcePath}', using unrounded amount`,
        );
      }
      const convertedValue = {
        amount: Number.isFinite(roundedAmount) ? roundedAmount : rawAmount,
        currency: toCurrency,
        date: conversionDate,
      };
      setNestedValue(doc, targetPath, convertedValue);
      results.set(targetPath, convertedValue);
      convertedFields.push(targetPath);
      if (onSuccess) {
        try {
          await onSuccess({
            field: sourcePath,
            fromCurrency,
            toCurrency,
            originalAmount: amount,
            convertedAmount: convertedValue.amount,
            rate: rateResult.rate,
            date: conversionDate,
            usedFallback: rateResult.usedFallback,
          });
        } catch (callbackErr) {
          logger.error("[mongoose-currency-convert] onSuccess callback threw:", callbackErr);
        }
      }
    }

    return results;
  }

  schema.pre("save", async function (this: Document) {
    if (this.$locals.skipCurrencyConversion) return;
    // A removed amount or currency makes the stored conversion stale: clear it.
    for (const { sourcePath, currencyPath, targetPath } of fields) {
      if (
        (this.get(sourcePath) == null || this.get(currencyPath) == null) &&
        this.get(`${targetPath}.amount`) != null
      ) {
        this.set(targetPath, undefined);
      }
    }
    const conversions = await applyCurrencyConversion(this as unknown as Record<string, unknown>);
    for (const [path, value] of conversions) {
      this.set(path, value);
    }
  });

  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null;

  // Builds a nested view of update fields so dotted keys ('price.amount') resolve like nested ones.
  function expandUpdatePaths(fields: Record<string, unknown>): Record<string, unknown> {
    const expanded: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (!key.startsWith("$")) setNestedValue(expanded, key, value);
    }
    return expanded;
  }

  // A partial update (e.g. amount without currency) cannot be converted without reading the
  // stored document, and would leave the converted value stale: reject it instead.
  // True when the update sets the path, or one of its parents, to null.
  function isClearedInUpdate(view: Record<string, unknown>, path: string): boolean {
    let value: unknown = view;
    for (const key of getPathArray(path)) {
      if (value === null) return true;
      if (typeof value !== "object") return false;
      value = (value as Record<string, unknown>)[key];
    }
    return value === null;
  }

  const isFieldCleared = (view: Record<string, unknown>, field: (typeof fields)[number]) =>
    isClearedInUpdate(view, field.sourcePath) || isClearedInUpdate(view, field.currencyPath);

  const sourcePathsOf = ({ sourcePath, currencyPath, datePath }: (typeof fields)[number]) =>
    datePath ? [sourcePath, currencyPath, datePath] : [sourcePath, currencyPath];

  function assertCompleteUpdate(view: Record<string, unknown>, operator: string): void {
    for (const field of fields) {
      const { targetPath } = field;
      // Clearing the amount or currency needs no other path: the conversion is removed.
      if (isFieldCleared(view, field)) continue;
      const paths = sourcePathsOf(field);
      const present = paths.filter((p) => getNestedValue(view, p) !== undefined);
      if (present.length === 0 || present.length === paths.length) continue;
      const missing = paths.filter((p) => !present.includes(p));
      throw new Error(
        `[mongoose-currency-convert] ${operator} sets '${present.join("', '")}' without '${missing.join("', '")}', so '${targetPath}' cannot be converted. Include all of them in the update, or pass { skipCurrencyConversion: true } to skip conversion.`,
      );
    }
  }

  // Operators that change a value without giving it to us: the result cannot be converted.
  const UNCONVERTIBLE_OPERATORS = ["$inc", "$mul", "$min", "$max", "$rename", "$currentDate"];

  const pathsOverlap = (a: string, b: string) =>
    a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

  function assertNoUnconvertibleOperators(update: Record<string, unknown>): void {
    for (const operator of UNCONVERTIBLE_OPERATORS) {
      const operand = update[operator];
      if (!isObject(operand)) continue;
      // $rename also writes to its target names.
      const paths =
        operator === "$rename"
          ? [...Object.keys(operand), ...Object.values(operand).map(String)]
          : Object.keys(operand);
      for (const field of fields) {
        const sources = sourcePathsOf(field);
        const hit = paths.find((p) => sources.some((src) => pathsOverlap(p, src)));
        if (hit === undefined) continue;
        throw new Error(
          `[mongoose-currency-convert] ${operator} on '${hit}' cannot be converted, so '${field.targetPath}' would become stale. Use $set with all source paths, or pass { skipCurrencyConversion: true } to skip conversion.`,
        );
      }
    }
  }

  // No `next` callback: Mongoose 9 removed it from pre middleware; async throw works on 7–9.
  async function handleUpdateMiddleware(this: import("mongoose").Query<unknown, unknown>) {
    const queryOptions = this.getOptions() as Record<string, unknown>;
    if (queryOptions.skipCurrencyConversion) return;

    const update = this.getUpdate();
    // Aggregation pipeline updates are arrays of stages: not supported.
    if (!isObject(update) || Array.isArray(update)) return;

    // Top-level non-operator keys are an implicit $set in Mongoose: read both together.
    assertNoUnconvertibleOperators(update);
    const set = isObject(update.$set) ? update.$set : {};
    const setView = expandUpdatePaths({ ...update, ...set });
    // $unset removes the value: treat it like setting it to null.
    if (isObject(update.$unset)) {
      for (const key of Object.keys(update.$unset)) setNestedValue(setView, key, null);
    }
    assertCompleteUpdate(setView, "update");
    const insertView = isObject(update.$setOnInsert)
      ? expandUpdatePaths(update.$setOnInsert)
      : undefined;
    if (insertView) assertCompleteUpdate(insertView, "$setOnInsert");

    const conversions = await applyCurrencyConversion(setView);
    if (conversions.size > 0) {
      update.$set = { ...set, ...Object.fromEntries(conversions) };
    }
    const cleared = fields.filter((field) => isFieldCleared(setView, field));
    if (cleared.length > 0) {
      update.$unset = {
        ...(isObject(update.$unset) ? update.$unset : {}),
        ...Object.fromEntries(cleared.map(({ targetPath }) => [targetPath, ""])),
      };
    }

    if (insertView && isObject(update.$setOnInsert)) {
      const insertConversions = await applyCurrencyConversion(insertView);
      Object.assign(update.$setOnInsert, Object.fromEntries(insertConversions));
    }
  }

  schema.pre("findOneAndUpdate", handleUpdateMiddleware);
  schema.pre("updateOne", handleUpdateMiddleware);
  schema.pre("updateMany", handleUpdateMiddleware);
}
