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
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    openaiModel: '',
    deepseekModel: 'deepseek-v4-pro',
    localBaseUrl: 'http://localhost:11434',
    localModel: '',
    permissionMode: 'default',
    cwd: '/Users/you/projects/aurora',
    voice: false,
    crew: [{ id: 'm_lead', provider: 'anthropic', model: '', skills: 'Strong all-round coder and planner.', enabled: true }],
    advisorId: 'm_lead',
    crewMode: 'single',
    failover: true,
    hasApiKey: false,
    hasOpenaiKey: false,
    hasDeepseekKey: false,
    hasLocalToken: false,
    envApiKey: false,
  };
  const listeners = new Set<(e: HudEvent) => void>();
  return {
    platform: 'browser',
    getSettings: async () => settings,
    saveSettings: async (patch) => {
      const { apiKey, openaiKey, deepseekKey, localToken, ...rest } = patch;
      settings = {
        ...settings,
        ...rest,
        hasApiKey: settings.hasApiKey || Boolean(apiKey),
        hasOpenaiKey: settings.hasOpenaiKey || Boolean(openaiKey),
        hasDeepseekKey: settings.hasDeepseekKey || Boolean(deepseekKey),
        hasLocalToken: settings.hasLocalToken || Boolean(localToken),
      };
      return settings;
    },
    chooseFolder: async () => null,
    runTask: async () => {
      for (const l of listeners) l({ kind: 'error', message: 'Running real tasks needs the desktop app. Use DEMO to preview the HUD.' });
    },
    stop: async () => {},
    newSession: async () => {},
    respondPermission: async () => {},
    listLocalModels: async () => ({ ok: false, models: [], error: 'Model detection needs the desktop app.' }),
    checkClaudeLogin: async () => ({ signedIn: false, detail: 'Sign-in check needs the desktop app.' }),
    checkChatgptLogin: async () => ({ signedIn: false, detail: 'Sign-in check needs the desktop app.' }),
    chatgptLogin: async () => ({ signedIn: false, detail: 'Signing in needs the desktop app.' }),
    refreshUsage: async () => {},
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
