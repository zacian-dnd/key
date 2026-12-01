import type { HudEvent, KeyApi, PublicSettings } from '../shared/events';

declare global {
  interface Window {
    keyApi?: KeyApi;
  }
}

/** The Electron bridge, or a browser-only stand-in (demo mode) when opened outside Electron. */
export function getApi(): KeyApi {
  if (window.keyApi) return window.keyApi;
  let settings: PublicSettings = {
    model: 'claude-opus-5-5',
    permissionMode: 'default',
    cwd: '/Users/you/projects/aurora',
    voice: false,
    hasApiKey: false,
    envApiKey: false,
  };
  const listeners = new Set<(e: HudEvent) => void>();
  return {
    platform: 'browser',
    getSettings: async () => settings,
    saveSettings: async (patch) => {
      const { apiKey, ...rest } = patch;
      settings = { ...settings, ...rest, hasApiKey: settings.hasApiKey || Boolean(apiKey) };
      return settings;
    },
    chooseFolder: async () => null,
    runTask: async () => {
      for (const l of listeners) l({ kind: 'error', message: 'Running real tasks needs the desktop app. Use DEMO to preview the HUD.' });
    },
    stop: async () => {},
    newSession: async () => {},
    respondPermission: async () => {},
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
