import { useEffect, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  type ByokConfig,
  ByokError,
  defaults,
  efforts,
  readByokDraft,
  saveByok,
  testByok,
} from '@/services/translators/providers/byok';
import { BoxedList, SettingsRow, SettingsSelect } from './primitives';
import SubPageHeader from './SubPageHeader';

export default function ByokEditor({
  targetLang,
  onBack,
}: {
  targetLang: string;
  onBack: () => void;
}) {
  const _ = useTranslation();
  const [draft, setDraft] = useState(defaults);
  const [savedUrl, setSavedUrl] = useState('');
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    readByokDraft()
      .then((saved) => {
        if (!active || !saved) return;
        setDraft(saved);
        setSavedUrl(saved.baseUrl);
      })
      .catch(() => {
        if (active) setStatus(_('Cannot access Android secure storage.'));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [_]);

  function update(patch: Partial<ByokConfig>) {
    setStatus('');
    setDraft((old) => ({ ...old, ...patch }));
  }

  async function run(action: 'test' | 'save' | 'delete') {
    setBusy(true);
    setStatus('');
    try {
      if (action === 'test') {
        await testByok(draft, targetLang);
        setStatus(_('Connection successful'));
      } else {
        await saveByok(action === 'save' ? draft : null);
        onBack();
      }
    } catch (error) {
      setStatus(error instanceof ByokError ? _(error.message) : _('Connection failed'));
    } finally {
      setBusy(false);
    }
  }

  const input = 'input input-sm eink-bordered w-full';
  const field = 'flex flex-col gap-2 py-3 pe-4';
  return (
    <div className='my-4 w-full space-y-6 ph-no-capture ph-mask'>
      <SubPageHeader
        parentLabel={_('Language')}
        currentLabel='OpenAI BYOK'
        description={_(
          'Saved only on this device. Your provider may charge for tests and translations.',
        )}
        onBack={onBack}
      />
      <fieldset disabled={busy} className='min-w-0 space-y-4'>
        <BoxedList>
          <label className={field}>
            {_('Base URL')}
            <input
              type='url'
              dir='ltr'
              spellCheck={false}
              autoCapitalize='none'
              className={`${input} rtl:text-right`}
              value={draft.baseUrl}
              onChange={(e) => update({ baseUrl: e.target.value, apiKey: '' })}
            />
          </label>
          <label className={field}>
            {_('API Key')}
            <input
              type='password'
              autoComplete='off'
              dir='ltr'
              className={input}
              value={draft.apiKey}
              placeholder={
                savedUrl && savedUrl === draft.baseUrl ? _('Leave blank to keep the saved key') : ''
              }
              onChange={(e) => update({ apiKey: e.target.value })}
            />
          </label>
          <label className={field}>
            {_('Model')}
            <input
              dir='ltr'
              spellCheck={false}
              autoCapitalize='none'
              className={input}
              value={draft.model}
              onChange={(e) => update({ model: e.target.value })}
            />
          </label>
          <label className={field}>
            {_('System prompt')}
            <textarea
              className='textarea eink-bordered w-full'
              rows={6}
              value={draft.prompt}
              onChange={(e) => update({ prompt: e.target.value })}
            />
            <small dir='ltr'>
              {'{{sourceLang}} · {{targetLang}} · {{bookTitle}} · {{bookAuthor}}'}
            </small>
          </label>
          <label className={field}>
            {_('Temperature')}
            <input
              type='number'
              inputMode='decimal'
              min='0'
              max='2'
              step='0.1'
              className={input}
              value={draft.temperature ?? ''}
              placeholder={_('Default')}
              onChange={(e) =>
                update({ temperature: e.target.value === '' ? undefined : e.target.valueAsNumber })
              }
            />
          </label>
          <SettingsRow label={_('Reasoning effort')}>
            <SettingsSelect
              ariaLabel={_('Reasoning effort')}
              value={draft.effort}
              options={efforts.map((value) => ({ value, label: value || _('Default') }))}
              onChange={(e) => update({ effort: e.target.value })}
            />
          </SettingsRow>
        </BoxedList>
        <div className='flex flex-wrap gap-2 px-4'>
          <button type='button' className='btn btn-sm eink-bordered' onClick={() => run('test')}>
            {_('Test Connection')}
          </button>
          <button type='button' className='btn btn-sm btn-contrast' onClick={() => run('save')}>
            {_('Save')}
          </button>
          {savedUrl && (
            <button
              type='button'
              className='btn btn-sm eink-bordered'
              onClick={() => run('delete')}
            >
              {_('Delete')}
            </button>
          )}
        </div>
      </fieldset>
      <p className='px-4' role='status'>
        {busy ? _('Loading...') : status}
      </p>
    </div>
  );
}
