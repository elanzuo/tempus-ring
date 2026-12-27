import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

interface Options {
  automatic: boolean;
  autoDownload: boolean;
  preview: boolean;
}
export interface UpdateStatus {
  phase: string;
  checkError?: 'limited' | 'network' | 'server' | 'metadata' | null;
  retry?: { at: number; limited: boolean } | null;
  version: string;
  notes: string;
  percent: number;
  checked: number;
  options: Options;
}
export type UpdateAction = 'check' | 'download' | 'install' | 'later' | { configure: Options };

/** Keep network requests and verified package bytes in the native process across window closes. */
export async function watchUpdates(render: (state: UpdateStatus) => void) {
  let received = false;
  const stop = await listen<UpdateStatus>('update-status', ({ payload }) => {
    received = true;
    render(payload);
  });
  try {
    const state = await invoke<UpdateStatus>('update_status');
    if (!received) render(state);
  } catch (error) {
    stop();
    throw error;
  }
  window.addEventListener('beforeunload', stop, { once: true });
}

/** Only request a native operation, never pass download locations or keys from the webview. */
export function sendUpdate(action: UpdateAction) {
  return invoke<void>('update_action', { action });
}
