'use client';

import { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { TRANSLATOR_LANGS } from '@/services/constants';
import { ByokError, readByokDraft } from '@/services/translators/providers/byok';
import type { EpubProgress } from '@/services/translators/translateEpub';
import type { Book } from '@/types/book';
import type { ClosableFile } from '@/utils/file';
import { isSameLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';

interface Props {
  book: Book;
  initialTarget: string;
  loadSource: () => Promise<File>;
  onImport: (file: File) => Promise<boolean>;
  onClose: () => void;
}

function defaultLanguage(initial: string) {
  const locale = getLocale();
  return (
    [initial, locale, locale.split('-')[0]].find(
      (code) => code && Object.hasOwn(TRANSLATOR_LANGS, code),
    ) || 'en'
  );
}

export default function TranslateEpubDialog({
  book,
  initialTarget,
  loadSource,
  onImport,
  onClose,
}: Props) {
  const _ = useTranslation();
  const [target, setTarget] = useState(() => defaultLanguage(initialTarget));
  const [provider, setProvider] = useState<string>();
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<EpubProgress>();
  const [phase, setPhase] = useState<'idle' | 'working' | 'stopping' | 'importing'>('idle');
  const controller = useRef<AbortController | null>(null);
  const busy = phase !== 'idle';

  useEffect(() => {
    let active = true;
    readByokDraft()
      .then((config) => {
        if (!active) return;
        if (config) setProvider(new URL(config.baseUrl).host + ' · ' + config.model);
        else setError('Configure OpenAI BYOK in Language settings.');
      })
      .catch(() => {
        if (active) setError('Cannot access Android secure storage.');
      });
    return () => {
      active = false;
      controller.current?.abort();
    };
  }, []);

  const start = async () => {
    if (controller.current || !provider) return;
    const job = new AbortController();
    controller.current = job;
    setError('');
    setProgress(undefined);
    setPhase('working');
    let source: Partial<ClosableFile> | undefined;
    try {
      const file = await loadSource();
      source = file;
      const { translateEpub } = await import('@/services/translators/translateEpub');
      const copy = await translateEpub(file, book, target, job.signal, setProgress);
      job.signal.throwIfAborted();
      setPhase('importing');
      if (await onImport(copy)) onClose();
      else setError('Failed to import book.');
    } catch (err) {
      if (job.signal.aborted) setError('Stopped. Start again to reuse cached translations.');
      else if (err instanceof ByokError) setError(err.message);
      else
        setError(
          source
            ? 'Could not create the translated EPUB.'
            : 'Download the book to this device first.',
        );
    } finally {
      await source?.close?.().catch(() => {});
      controller.current = null;
      setPhase('idle');
    }
  };

  return (
    <Dialog
      isOpen
      onClose={() => {
        if (!busy) onClose();
      }}
      dismissible={!busy}
      title={_('Translate EPUB')}
      boxClassName='sm:w-[520px]! sm:max-w-[520px]! sm:h-auto! sm:max-h-[80vh]!'
    >
      <div className='space-y-4 p-4'>
        <p className='break-words font-semibold'>{book.title}</p>
        <label className='flex flex-wrap items-center justify-between gap-2'>
          {_('Target language')}
          <select
            className='select select-sm eink-bordered w-auto'
            disabled={busy}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          >
            {Object.entries(TRANSLATOR_LANGS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {isSameLang(book.primaryLanguage, target) && (
          <p className='text-warning'>{_('The book is already in this language.')}</p>
        )}
        {provider && (
          <div className='space-y-2 text-sm'>
            <p className='break-all' dir='ltr'>
              {provider}
            </p>
            <p>
              {_(
                'The provider will receive the book text and may charge for the entire book. Keep the app open. The translation will be saved as a separate EPUB.',
              )}
            </p>
          </div>
        )}
        {busy && (
          <div role='status'>
            {progress && (
              <p>
                {_('Section')} {progress.section} / {progress.total} · {_('Fragments')}{' '}
                {progress.fragments}
              </p>
            )}
            <progress
              className='progress progress-primary w-full'
              value={progress && progress.section - (phase === 'importing' ? 0 : 1)}
              max={progress?.total}
            />
            {phase === 'stopping' && <p>{_('Finishing the current fragment…')}</p>}
            {phase === 'importing' && <p>{_('Adding to library…')}</p>}
          </div>
        )}
        {error && <p role='alert'>{_(error)}</p>}
        <div className='flex flex-wrap justify-end gap-2'>
          {busy ? (
            <button
              className='btn eink-bordered'
              type='button'
              disabled={phase !== 'working'}
              onClick={() => {
                setPhase('stopping');
                controller.current?.abort();
              }}
            >
              {_('Stop')}
            </button>
          ) : (
            <>
              <button type='button' className='btn eink-bordered' onClick={onClose}>
                {_('Cancel')}
              </button>
              <button
                type='button'
                className='btn btn-contrast'
                disabled={!provider}
                onClick={start}
              >
                {_('Create EPUB')}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
