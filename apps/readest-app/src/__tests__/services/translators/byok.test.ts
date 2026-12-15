// @vitest-environment happy-dom
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ByokEditor from '@/components/settings/ByokEditor';
import { render, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import {
  defaults,
  readByokDraft,
  saveByok,
  getByokProvider,
  testByok,
} from '@/services/translators/providers/byok';
import { useTranslator } from '@/hooks/useTranslator';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';

const { api, vault } = vi.hoisted(() => ({ api: vi.fn(), vault: new Map<string, string>() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: api }));
vi.mock('@/utils/bridge', () => ({
  getSecureItem: async ({ key }: { key: string }) => ({ value: vault.get(key) }),
  setSecureItem: async ({ key, value }: { key: string; value: string }) => ({
    success: !!vault.set(key, value),
  }),
  clearSecureItem: async ({ key }: { key: string }) => ({ success: vault.delete(key) }),
}));
vi.mock('@/utils/supabase', () => ({ supabase: { auth: {}, from: vi.fn() } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => {
  const identity = (s: string) => s;
  return { useTranslation: () => identity };
});
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));
vi.mock('@/utils/misc', async (original) => ({
  ...(await original<typeof import('@/utils/misc')>()),
  getOSPlatform: () => 'android',
}));

const config = {
  ...defaults,
  baseUrl: 'https://mock.invalid/v1/',
  model: 'mock',
  apiKey: crypto.randomUUID(),
};
const reply = (content: string) =>
  Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });

describe('BYOK with a mock vault and Chat Completions endpoint', () => {
  beforeEach(async () => {
    api.mockReset().mockImplementation(async () => reply('Bonjour'));
    useCustomTranslatorStore.setState({ translators: [], prompts: [], loaded: true });
    await saveByok(config);
  });

  it('tests the draft without persisting it and masks the saved key', async () => {
    const onBack = vi.fn();
    const page = render(createElement(ByokEditor, { targetLang: 'fr', onBack }));
    await page.findByDisplayValue('mock');
    const key = page.getByLabelText('API Key') as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
    fireEvent.change(page.getByLabelText('Model'), { target: { value: 'draft-model' } });
    fireEvent.click(page.getByText('Test Connection'));
    await page.findByText('Connection successful');
    expect(JSON.parse(api.mock.calls[0]![1].body).model).toBe('draft-model');
    expect((await readByokDraft())?.model).toBe('mock');
    fireEvent.click(page.getByText('Save'));
    await waitFor(() => expect(onBack).toHaveBeenCalledOnce());
    expect((await readByokDraft())?.model).toBe('draft-model');
    page.unmount();
  });

  it('uses the reader cache while signed out and invalidates on settings changes', async () => {
    const { result } = renderHook(() =>
      useTranslator({
        provider: 'byok',
        bookHash: 'local-book',
        sourceLang: 'en',
        targetLang: 'fr',
      }),
    );
    await act(async () => {
      expect(await result.current.translate(['Hello'])).toEqual(['Bonjour']);
      expect(await result.current.translate(['Hello'])).toEqual(['Bonjour']);
    });
    expect(api).toHaveBeenCalledTimes(1);
    await saveByok({ ...config, model: 'other' });
    await act(async () => {
      await result.current.translate(['Hello']);
    });
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('only uses the configured URL and key and omits unsupported options by default', async () => {
    await testByok(config, 'fr');
    const [url, options] = api.mock.calls[0]!;
    expect(url).toBe('https://mock.invalid/v1/chat/completions');
    expect(options.maxRedirections).toBe(0);
    expect(options.headers.Authorization).toBe('Bearer ' + config.apiKey);
    const body = JSON.parse(options.body);
    expect(body.model).toBe('mock');
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(options.body).not.toContain(config.apiKey);
    expect(JSON.stringify(localStorage)).not.toContain(config.apiKey);
  });

  it('renders the prompt, forwards optional parameters and coalesces duplicate paragraphs', async () => {
    await saveByok({
      ...config,
      prompt: 'Translate {{bookTitle}} to {{targetLang}}',
      temperature: 0,
      effort: 'low',
    });
    api.mockResolvedValueOnce(reply('<think>analysis</think> Bonjour'));
    const provider = await getByokProvider();
    expect(
      await provider.translate(['Hi', 'Hi'], 'en', 'fr', 'readest-token', false, undefined, {
        bookTitle: 'Demo',
      }),
    ).toEqual(['Bonjour', 'Bonjour']);
    expect(api).toHaveBeenCalledTimes(1);
    const body = JSON.parse(api.mock.calls[0]![1].body);
    expect(body.messages[0].content).toContain('Translate Demo to French');
    expect(body).toMatchObject({ temperature: 0, reasoning_effort: 'low' });
    expect(JSON.stringify(api.mock.calls)).not.toContain('readest-token');
    expect(provider.getCacheKey!('en', 'fr')).not.toContain(config.apiKey);
  });

  it('never restores keys into the editor or forwards them after an endpoint change', async () => {
    const draft = (await readByokDraft())!;
    expect(draft.apiKey).toBe('');
    await expect(testByok({ ...draft, baseUrl: 'https://another.invalid' }, 'fr')).rejects.toThrow(
      'API key',
    );
    expect(api).not.toHaveBeenCalled();
    await testByok(draft, 'fr');
    expect(api).toHaveBeenCalledTimes(1);
    await saveByok(null);
    await expect(getByokProvider()).rejects.toThrow('Configure');
  });

  it.each([
    'http://mock.invalid',
    'https://user@mock.invalid',
    'https://mock.invalid/?token=test',
    'file:///tmp/test',
  ])('rejects %s before making a request', async (baseUrl) => {
    await expect(testByok({ ...config, baseUrl }, 'fr')).rejects.toThrow('HTTPS');
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'API key'],
    [403, 'API key'],
    [400, 'temperature'],
    [404, 'not found'],
    [429, 'quota'],
    [307, 'request failed'],
    [500, 'request failed'],
  ] as const)('sanitizes HTTP %i', async (status, message) => {
    api.mockResolvedValueOnce(new Response(config.apiKey, { status }));
    const error = await testByok(config, 'fr').catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(message);
    expect(String(error)).not.toContain(config.apiKey);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('rejects incomplete output, echoed credentials and unsafe transport errors', async () => {
    api
      .mockResolvedValueOnce(reply(''))
      .mockResolvedValueOnce(reply(config.apiKey))
      .mockRejectedValueOnce(new Error(config.apiKey));
    await expect(testByok(config, 'fr')).rejects.toThrow('incomplete');
    await expect(testByok(config, 'fr')).rejects.toThrow('incomplete');
    await expect(testByok(config, 'fr')).rejects.toThrow('connection failed');
  });
});
