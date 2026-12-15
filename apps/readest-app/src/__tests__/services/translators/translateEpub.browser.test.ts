import { expect, it, vi } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import { WebAppService } from '@/services/webAppService';
import { translateEpub } from '@/services/translators/translateEpub';
import {
  clearCache,
  getCacheStats,
  getFromCache,
  pruneCache,
  storeInCache,
} from '@/services/translators/cache';
import type { Book } from '@/types/book';

const { translate } = vi.hoisted(() => ({
  translate: vi.fn(async ([text]: string[]) => ['Перевод ' + text]),
}));
vi.mock('@/services/translators/providers/byok', () => ({
  getByokProvider: async () => ({ getCacheKey: () => 'byok#test', translate }),
  ByokError: class extends Error {},
}));

it('imports Alice twice as separate books and reopens the translation after clearing IndexedDB', async () => {
  const service = new WebAppService();
  await service.init();
  await service.createDir('', 'Books', true);
  const url = new URL('../../fixtures/data/sample-alice.epub', import.meta.url);
  const file = new File([await (await fetch(url)).blob()], 'alice.epub', {
    type: 'application/epub+zip',
  });
  const shelf: Book[] = [];
  const original = (await service.importBook(file, shelf))!;
  const source = (await service.loadBookContent(original)).file;
  await clearCache();
  const copy = await translateEpub(source, original, 'ru', new AbortController().signal, () => {});
  expect(translate.mock.calls.length).toBeGreaterThan(100);
  expect((await getCacheStats(true)).dbCacheEntries).toBeGreaterThan(100);
  const translated = (await service.importBook(copy, shelf))!;
  expect(shelf).toHaveLength(2);
  expect(translated.hash).not.toBe(original.hash);
  expect(translated.title).toContain('[RU]');
  await clearCache();
  const reader = await new DocumentLoader((await service.loadBookContent(translated)).file).open();
  expect(reader.format).toBe('EPUB');
  expect(reader.book.sections.length).toBeGreaterThan(5);
  expect(JSON.stringify(reader.book.toc)).toContain('Перевод');
  expect((await service.loadBookContent(original)).file.size).toBe(file.size);
  await reader.book.destroy?.();
}, 60000);

it('honours disabled limits and keeps the newest translations in IndexedDB and memory', async () => {
  await clearCache();
  const args = ['AUTO', 'ru', 'byok#test'] as const;
  await storeInCache('a', 'один', ...args);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await storeInCache('b', 'два', ...args);
  expect(await pruneCache({ maxAge: 0, maxEntries: 0, maxSizeInBytes: 0 })).toBe(0);
  expect(await pruneCache({ maxEntries: 1 })).toBe(1);
  expect(await getFromCache('a', ...args)).toBeNull();
  expect(await getFromCache('b', ...args)).toBe('два');
  expect(await pruneCache({ maxSizeInBytes: 1 })).toBe(1);
  expect((await getCacheStats(true)).dbCacheEntries).toBe(0);
});
