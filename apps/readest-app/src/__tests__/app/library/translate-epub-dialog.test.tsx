// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';
import TranslateEpubDialog from '@/app/library/components/TranslateEpubDialog';

const { translate, draft } = vi.hoisted(() => ({ translate: vi.fn(), draft: vi.fn() }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/services/translators/providers/byok', () => ({
  readByokDraft: draft,
  ByokError: class extends Error {},
}));
vi.mock('@/services/translators/translateEpub', () => ({ translateEpub: translate }));
vi.mock('@/services/constants', () => ({ TRANSLATOR_LANGS: { en: 'English', ru: 'Русский' } }));
vi.mock('@/utils/misc', () => ({ getLocale: () => 'en' }));
vi.mock('@/utils/lang', () => ({ isSameLang: (a: string, b: string) => a === b }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function open(configured = true) {
  draft.mockResolvedValue(
    configured ? { baseUrl: 'https://mock.invalid/v1', model: 'test' } : null,
  );
  const close = vi.fn().mockResolvedValue(undefined);
  const source = Object.assign(new File(['original'], 'book.epub'), { close });
  const loadSource = vi.fn().mockResolvedValue(source);
  const onImport = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  const book = { title: 'Book', primaryLanguage: 'en' } as Book;
  render(<TranslateEpubDialog {...{ loadSource, onImport, onClose, book }} initialTarget='en' />);
  return { source, loadSource, onImport, onClose, book, close };
}

it('requires confirmation, passes the selected language and imports only the new EPUB', async () => {
  const { source, loadSource, onImport, onClose, book, close } = open();
  const copy = new File(['translation'], 'book [RU].epub');
  translate.mockResolvedValue(copy);
  await screen.findByText('mock.invalid · test');
  expect(loadSource).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ru' } });
  fireEvent.click(screen.getByText('Create EPUB'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(translate).toHaveBeenCalledWith(
    source,
    book,
    'ru',
    expect.anything(),
    expect.any(Function),
  );
  expect(onImport).toHaveBeenCalledWith(copy);
  expect(onClose).toHaveBeenCalledOnce();
});

it('stops without importing an incomplete copy', async () => {
  const { onImport, close } = open();
  translate.mockImplementation((_file, _book, _lang, signal, progress) => {
    progress({ section: 1, total: 10, fragments: 2 });
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  });
  await screen.findByText('mock.invalid · test');
  fireEvent.click(screen.getByText('Create EPUB'));
  await screen.findByText(/Fragments 2/);
  fireEvent.click(screen.getByText('Stop'));
  await screen.findByText(/Stopped/);
  expect(onImport).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('requires BYOK before reading a book', async () => {
  const { loadSource } = open(false);
  await screen.findByText('Configure OpenAI BYOK in Language settings.');
  fireEvent.click(screen.getByText('Create EPUB'));
  expect(loadSource).not.toHaveBeenCalled();
});
