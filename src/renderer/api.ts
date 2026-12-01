import type { HudEvent, KeyApi, PublicSettings } from '../shared/events';
import { DEFAULT_MISSION_PREFS } from '../shared/missions';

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
    crew: [
      { id: 'm_lead', provider: 'claude-plan', model: 'claude-opus-5-5', skills: 'Plans the work and reviews the others.', enabled: true },
      { id: 'm_haiku', provider: 'claude-plan', model: 'claude-haiku-5-5', skills: 'Cheapest — Blender Python scripts, bulk edits.', enabled: true },
      { id: 'm_gpt', provider: 'chatgpt', model: '', skills: 'Strong coder; second opinion.', enabled: true },
      { id: 'm_ds', provider: 'deepseek', model: 'deepseek-v4-flash', skills: 'Very cheap: tests and refactors.', enabled: true },
    ],
    advisorId: 'm_lead',
    crewMode: 'advisor',
    failover: true,
    mission: { ...DEFAULT_MISSION_PREFS },
    projects: [
      { id: 'p_aurora', name: 'aurora', cwd: '/Users/you/projects/aurora', crew: [], advisorId: null, crewMode: 'advisor', failover: true, mission: { ...DEFAULT_MISSION_PREFS }, lastUsed: 0 },
      { id: 'p_orbit', name: 'blender-orbit', cwd: '/Users/you/projects/blender-orbit', crew: [], advisorId: null, crewMode: 'advisor', failover: true, mission: { ...DEFAULT_MISSION_PREFS }, lastUsed: 0 },
      { id: 'p_shop', name: 'nebula-shop', cwd: '/Users/you/projects/nebula-shop', crew: [], advisorId: null, crewMode: 'single', failover: true, mission: { ...DEFAULT_MISSION_PREFS }, lastUsed: 0 },
    ],
    activeProjectId: 'p_aurora',
    remoteEnabled: false,
    remotePort: 7420,
    ntfyTopic: '',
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
      const { apiKey, openaiKey, deepseekKey, localToken, remoteToken: _rt, ...rest } = patch;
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
    selectProject: async (id) => {
      const p = settings.projects.find((x) => x.id === id);
      if (p) settings = { ...settings, activeProjectId: id, cwd: p.cwd };
      return settings;
    },
    addProject: async () => null,
    getRemoteInfo: async () => ({ enabled: false, port: 7420, urls: [], clients: 0, ntfyTopic: '', error: 'Phone Link needs the desktop app.' }),
    setRemote: async () => ({ enabled: false, port: 7420, urls: [], clients: 0, ntfyTopic: '', error: 'Phone Link needs the desktop app.' }),
    resetRemoteKey: async () => ({ enabled: false, port: 7420, urls: [], clients: 0, ntfyTopic: '' }),
    setNtfyTopic: async () => ({ enabled: false, port: 7420, urls: [], clients: 0, ntfyTopic: '' }),
    testNtfy: async () => ({ ok: false, error: 'Needs the desktop app.' }),
    getMission: async () => null,
    applyMission: async () => ({ ok: false, message: 'Needs the desktop app.' }),
    discardMission: async () => {},
    rollbackMission: async () => {},
    initGit: async () => ({ ok: false, message: 'Needs the desktop app.' }),
    listReplays: async () => [],
    loadReplay: async () => null,
    syncInstructionsNow: async () => ({ action: 'none', message: 'Needs the desktop app.' }),
    memberStats: async () => ({}),
    removeProject: async () => settings,
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
