const key = 'readest.translationCacheLimits.v1';
export const defaultLimits = { days: 90, entries: 100000, megabytes: 10 };
export type CacheLimits = typeof defaultLimits;

export function validLimits(limits: CacheLimits) {
  return [limits.days, limits.entries, limits.megabytes].every(
    (value) => Number.isInteger(value) && value >= 0 && value <= 99999999,
  );
}

export function readLimits(): CacheLimits {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (saved && validLimits(saved)) return saved;
  } catch {
    // When storage is unavailable, keep the built-in policy.
  }
  return defaultLimits;
}

export function saveLimits(limits: CacheLimits) {
  if (!validLimits(limits)) return false;
  try {
    localStorage.setItem(key, JSON.stringify(limits));
    return true;
  } catch {
    return false;
  }
}

export function pruneLimits() {
  const { days, entries, megabytes } = readLimits();
  return { maxAge: days * 86400000, maxEntries: entries, maxSizeInBytes: megabytes * 1024 * 1024 };
}
