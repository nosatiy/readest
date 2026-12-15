import { afterEach, expect, it } from 'vitest';
import {
  defaultLimits,
  pruneLimits,
  readLimits,
  saveLimits,
} from '@/services/translators/cacheLimits';

afterEach(() => localStorage.clear());

it('keeps the previous defaults and reads the new limits for every sweep', () => {
  expect(pruneLimits()).toEqual({
    maxAge: 90 * 86400000,
    maxEntries: 100000,
    maxSizeInBytes: 10 * 1024 * 1024,
  });
  expect(saveLimits({ days: 0, entries: 40000, megabytes: 64 })).toBe(true);
  expect(pruneLimits()).toEqual({ maxAge: 0, maxEntries: 40000, maxSizeInBytes: 64 * 1024 * 1024 });
  expect(saveLimits({ days: 0, entries: 0, megabytes: 0 })).toBe(true);
  expect(pruneLimits()).toEqual({ maxAge: 0, maxEntries: 0, maxSizeInBytes: 0 });
  expect(saveLimits(defaultLimits)).toBe(true);
  expect(readLimits()).toEqual(defaultLimits);
});

it.each([-1, 1.1, NaN, Infinity])('rejects invalid limits (%s)', (days) => {
  expect(saveLimits({ ...defaultLimits, days })).toBe(false);
  expect(readLimits()).toEqual(defaultLimits);
});
