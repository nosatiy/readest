import { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  defaultLimits,
  readLimits,
  saveLimits,
  validLimits,
} from '@/services/translators/cacheLimits';
import { BoxedList, SettingsRow } from './primitives';
import SubPageHeader from './SubPageHeader';

export default function TranslationCacheEditor({ onBack }: { onBack: () => void }) {
  const _ = useTranslation();
  const [values, setValues] = useState(readLimits);
  const [error, setError] = useState(false);
  const labels = {
    days: _('Retention (days)'),
    entries: _('Maximum entries'),
    megabytes: _('Size limit (MB)'),
  };
  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('Language')}
        currentLabel={_('Translation cache')}
        onBack={onBack}
        description={_(
          'Limits apply to all translators on this device. Set a limit to 0 to disable it. Saved EPUBs are independent of the cache.',
        )}
      />
      <BoxedList
        description={_(
          'Cleanup runs on startup and hourly. Lower limits may remove old translations.',
        )}
      >
        {(Object.keys(labels) as Array<keyof typeof labels>).map((name) => (
          <SettingsRow key={name} label={labels[name]}>
            <input
              type='number'
              inputMode='numeric'
              min={0}
              step={1}
              max={99999999}
              aria-label={labels[name]}
              className='input input-sm eink-bordered w-28 text-end'
              value={Number.isNaN(values[name]) ? '' : values[name]}
              onChange={(event) =>
                setValues({ ...values, [name]: event.currentTarget.valueAsNumber })
              }
            />
          </SettingsRow>
        ))}
      </BoxedList>
      <div className='flex flex-wrap gap-2 px-4'>
        <button
          type='button'
          className='btn btn-sm eink-bordered'
          onClick={() => setValues(defaultLimits)}
        >
          {_('Reset to defaults')}
        </button>
        <button
          type='button'
          className='btn btn-sm btn-contrast'
          disabled={!validLimits(values)}
          onClick={() => {
            if (saveLimits(values)) onBack();
            else setError(true);
          }}
        >
          {_('Save')}
        </button>
      </div>
      {error && <p role='alert'>{_('Failed to save settings.')}</p>}
    </div>
  );
}
