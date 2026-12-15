import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { clearSecureItem, getSecureItem, setSecureItem } from '@/utils/bridge';
import { getOSPlatform, stubTranslation as _ } from '@/utils/misc';
import { md5 } from '@/utils/md5';
import { DEFAULT_TRANSLATION_PROMPT, renderPrompt } from '../custom/prompts';
import { stripReasoning } from '../custom/openaiCompatible';
import type { TranslationContext, TranslationProvider } from '../types';

const storageKey = 'readest-byok.v1';
export const isByokAvailable = () =>
  isTauriAppPlatform() && typeof navigator !== 'undefined' && getOSPlatform() === 'android';

export const efforts = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export interface ByokConfig {
  baseUrl: string;
  model: string;
  prompt: string;
  temperature?: number;
  effort: string;
  apiKey: string;
}

export const defaults: ByokConfig = {
  baseUrl: 'https://api.openai.com/v1',
  model: '',
  prompt: DEFAULT_TRANSLATION_PROMPT,
  effort: '',
  apiKey: '',
};

// Only these messages can leave the provider. Neither native exceptions nor
// HTTP response bodies are safe to show in a toast or log in the reader.
export class ByokError extends Error {}
const storageError = () => new ByokError(_('Cannot access Android secure storage.'));
const missing = () => new ByokError(_('Configure OpenAI BYOK in Language settings.'));
const invalidReply = () => new ByokError(_('BYOK returned an empty or incomplete translation.'));

export function validateByok(input: ByokConfig): ByokConfig {
  let baseUrl: string;
  try {
    const url = new URL(input.baseUrl.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    baseUrl = url.href.replace(/\/+$/, '');
  } catch {
    throw new ByokError(_('Use an HTTPS Base URL without credentials, query or fragment.'));
  }
  const { temperature, effort } = input;
  if (
    temperature !== undefined &&
    (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)
  ) {
    throw new ByokError(_('Temperature must be between 0 and 2.'));
  }
  if (
    !input.model.trim() ||
    !input.prompt.trim() ||
    !input.apiKey.trim() ||
    /\s/.test(input.apiKey.trim()) ||
    !efforts.some((value) => value === effort)
  )
    throw missing();
  return {
    baseUrl,
    apiKey: input.apiKey.trim(),
    model: input.model.trim(),
    prompt: input.prompt.trim(),
    temperature,
    effort,
  };
}

async function readConfig(): Promise<ByokConfig | null> {
  try {
    const result = await getSecureItem({ key: storageKey });
    if (result.error) throw storageError();
    return result.value ? validateByok(JSON.parse(result.value)) : null;
  } catch {
    throw storageError();
  }
}

export async function readByokDraft() {
  const saved = await readConfig();
  return saved && { ...saved, apiKey: '' };
}

// Bind key and endpoint in one encrypted record. Never reuse a stored key
// when the user edits the destination, even for a connection test.
export async function resolveDraft(draft: ByokConfig) {
  if (draft.apiKey) return validateByok(draft);
  const saved = await readConfig();
  if (!saved || saved.baseUrl !== draft.baseUrl) {
    throw new ByokError(_('Enter the API key for this Base URL.'));
  }
  return validateByok({ ...draft, apiKey: saved.apiKey });
}

export async function saveByok(draft: ByokConfig | null) {
  const config = draft && (await resolveDraft(draft));
  try {
    const result = config
      ? await setSecureItem({ key: storageKey, value: JSON.stringify(config) })
      : await clearSecureItem({ key: storageKey });
    if (!result.success) throw storageError();
    current = undefined;
  } catch {
    throw storageError();
  }
}

async function request(config: ByokConfig, system: string, text: string) {
  if (text.includes('⟦1⟧')) {
    system +=
      '\nKeep every numbered inline boundary ⟦1⟧, ⟦2⟧, etc. exactly once, in order, between the corresponding translated phrases.';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await nativeFetch(config.baseUrl + '/chat/completions', {
      method: 'POST',
      maxRedirections: 0,
      connectTimeout: 15000,
      signal: controller.signal,
      headers: { Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        temperature: config.temperature,
        reasoning_effort: config.effort || undefined,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: text },
        ],
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      switch (response.status) {
        case 401:
        case 403:
          throw new ByokError(_('BYOK access denied. Check the API key.'));
        case 400:
        case 422:
          throw new ByokError(_('Check the model or reset temperature and reasoning to Default.'));
        case 404:
          throw new ByokError(_('BYOK endpoint or model not found.'));
        case 429:
          throw new ByokError(_('BYOK rate limit or quota reached.'));
        default:
          throw new ByokError(_('BYOK request failed. Check the Base URL and provider status.'));
      }
    }
    const result = await response.json().catch(() => null);
    const choice = result?.choices?.[0];
    const value = choice?.message?.content;
    if (typeof value !== 'string' || (choice.finish_reason && choice.finish_reason !== 'stop'))
      throw invalidReply();
    const translation = stripReasoning(value);
    if (!translation || translation.startsWith('<think>') || translation.includes(config.apiKey))
      throw invalidReply();
    return translation;
  } catch (error) {
    if (error instanceof ByokError) throw error;
    throw new ByokError(
      controller.signal.aborted
        ? _('BYOK request timed out.')
        : _('BYOK connection failed. Check the network and Base URL.'),
    );
  } finally {
    clearTimeout(timer);
  }
}

function createProvider(config: ByokConfig): TranslationProvider {
  const { baseUrl, model, temperature, effort } = config;
  const system = (sourceLang: string, targetLang: string, context?: TranslationContext) =>
    renderPrompt(config.prompt, { ...context, sourceLang, targetLang }) +
    '\nReturn only the translation, without comments.';
  const pending = new Map<string, Promise<string>>();
  return {
    ...byokProvider,
    getCacheKey: (source, target, context) =>
      'byok#' +
      md5(JSON.stringify([baseUrl, model, temperature, effort, system(source, target, context)])),
    translate: async (texts, source, target, _token, _cache, _signal, context) => {
      const instruction = system(source, target, context);
      return Promise.all(
        texts.map((text) => {
          if (!text.trim()) return text;
          const id = JSON.stringify([instruction, text]);
          const existing = pending.get(id);
          if (existing) return existing;
          const task = request(config, instruction, text).finally(() => pending.delete(id));
          pending.set(id, task);
          return task;
        }),
      );
    },
  };
}

export async function testByok(draft: ByokConfig, target: string) {
  const provider = createProvider(await resolveDraft(draft));
  await provider.translate(['Hello, world.'], 'AUTO', target);
}

// Take one snapshot for both the cache lookup and the outbound request.
let current: Promise<TranslationProvider> | undefined;
export function getByokProvider() {
  return (current ??= readConfig()
    .then((config) => {
      if (!config) throw missing();
      return createProvider(config);
    })
    .catch((error) => {
      current = undefined;
      throw error;
    }));
}

export const byokProvider: TranslationProvider = {
  name: 'byok',
  label: 'OpenAI BYOK',
  concurrency: 2,
  translate: async (...args) => (await getByokProvider()).translate(...args),
};
