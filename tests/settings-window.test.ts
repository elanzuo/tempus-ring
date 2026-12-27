import { vi, afterEach, expect, it } from 'vitest';
import { i18n } from '../src/i18n';
import { SettingsWindowApp } from '../src/settings-window';
import { defaults } from '../src/services/settings-validation';
import type { SettingsWindowStatePayload } from '../src/services/settings-window-bridge';
import type { ThemeName } from '../src/types/theme-types';

function state(theme: ThemeName, sequence: number): SettingsWindowStatePayload {
  const saved = defaults('en');
  return {
    permission: 'unknown',
    sequence,
    snapshot: {
      saved,
      draft: { ...saved, theme },
      dirty: true,
      status: 'editing',
      appearance: { theme, language: 'en', dial: true },
      previewing: false,
      failures: [],
      retryable: [],
      retrying: [],
      busy: false,
      errorCode: null,
      canDiscard: false,
    },
  };
}

let app: SettingsWindowApp;
afterEach(() => {
  app?.destroy();
  vi.unstubAllGlobals();
  for (const link of document.querySelectorAll('link[rel=stylesheet]')) link.remove();
  document.documentElement.className = '';
  document.body.className = '';
  document.body.replaceChildren();
});

async function start(reveal = async () => {}) {
  document.body.innerHTML = '<div id="app"></div>';
  let push!: (payload: SettingsWindowStatePayload) => void;
  app = new SettingsWindowApp({
    reveal,
    sendReady: async () => {},
    sendAction: async () => {},
    onState: async (cb) => {
      push = cb;
      return () => {};
    },
  });
  vi.stubGlobal('fetch',async()=>new Response(null,{status:404}));
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  await app.initialize();
  warn.mockRestore();
  return push;
}

it('commits only the last selection without fetching main window stylesheets', async () => {
  const push = await start();
  push(state('nightfall', 1));
  push(state('dawn-dusk', 2));
  await vi.waitFor(() => expect(document.querySelector<HTMLSelectElement>('#theme-select')?.value).toBe('dawn-dusk'));
  expect(document.documentElement.classList.contains('theme-dawn-dusk')).toBe(true);
  expect(document.documentElement.classList.contains('settings-window-root')).toBe(true);
  expect(document.querySelector('link[href*="/themes/"]')).toBeNull();
});

it('ignores old snapshots and aborts a pending language request on teardown', async () => {
  const push = await start();
  push(state('cloudlight', 3));
  push(state('nightfall', 2));
  expect(document.documentElement.classList.contains('theme-cloudlight')).toBe(true);
  const fetch=vi.fn((_url:URL, options:RequestInit)=>new Promise<Response>((_,reject)=>{
    options.signal?.addEventListener('abort',()=>reject(new Error('cancelled')));
  }));
  vi.stubGlobal('fetch',fetch);
  const change=state('nightfall',4);
  change.snapshot.appearance={...change.snapshot.appearance,language:'zh-TW'};
  push(change);
  await vi.waitFor(()=>expect(fetch).toHaveBeenCalledOnce());
  app.destroy();
  expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
});

it('does not restore an older language or draft after a slow translation response', async () => {
  const push = await start();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn(() => pending);
  vi.stubGlobal('fetch', fetch);
  const old = state('cloudlight', 1);
  old.snapshot.appearance = { ...old.snapshot.appearance, language: 'ja' };
  push(old);
  expect(fetch).toHaveBeenCalledOnce();
  const latest = state('cloudlight', 2);
  latest.snapshot.draft = { ...latest.snapshot.saved, workDuration: 2400 };
  push(latest);
  finish(new Response(JSON.stringify({ settings: { title: 'Old' } })));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(i18n.getCurrentLocale()).toBe('en');
  expect(document.querySelector<HTMLInputElement>('#work-duration')?.value).toBe('40');
  expect(document.title).toBe('Settings — Tempus Ring');
});

it('reveals the settings window once with the first committed theme and draft', async () => {
  const shown: Array<string | undefined> = [];
  const push = await start(async () => {
    shown.push(document.querySelector<HTMLSelectElement>('#theme-select')?.value);
  });
  expect(shown).toEqual([]);
  push(state('cloudlight', 1));
  push(state('nightfall', 2));
  await vi.waitFor(() => expect(shown).toEqual(['nightfall']));
  push(state('dawn-dusk', 3));
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLSelectElement>('#theme-select')?.value).toBe('dawn-dusk')
  );
  expect(shown).toEqual(['nightfall']);
});
