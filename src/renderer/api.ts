import type { HudEvent, KeyApi, PublicSettings } from '../shared/events';
import { DEFAULT_MISSION_PREFS } from '../shared/missions';
import type { SkillInfo } from '../shared/skills';

declare global {
  interface Window {
    keyApi?: KeyApi;
  }
}

const DEMO_SKILLS: SkillInfo[] = [
  { name: 'blender-scripts', description: 'Write and run Blender Python (bpy) scripts: scene setup, batch renders, procedural geometry.', source: 'key', project: false, dir: '~/KEY/skills/blender-scripts', enabled: true, editable: true },
  { name: 'release-notes', description: 'Draft release notes from the git log since the last tag, grouped by feature/fix.', source: 'key', project: false, dir: '~/KEY/skills/release-notes', enabled: true, editable: true },
  { name: 'pdf', description: 'Read, fill and create PDF files.', source: 'claude', project: false, dir: '~/.claude/skills/pdf', enabled: true, editable: false },
  { name: 'db-migrations', description: 'How this project writes and checks database migrations.', source: 'codex', project: true, dir: './.codex/skills/db-migrations', enabled: true, editable: false },
];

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
    skillsOff: [],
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
      for (const l of listeners) l({ kind: 'error', message: 'Running real tasks needs the desktop app. Watch the demo to preview it.' });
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
    missionDiff: async () => null,
    checkpointDiff: async () => null,
    removeProject: async () => settings,
    listSkills: async () => DEMO_SKILLS.map((x) => ({ ...x, enabled: !settings.skillsOff.includes(x.name) })),
    readSkill: async () => null,
    saveSkill: async () => ({ ok: false, error: 'Saving skills needs the desktop app.' }),
    deleteSkill: async () => {},
    setSkillEnabled: async (name, enabled) => {
      settings = { ...settings, skillsOff: enabled ? settings.skillsOff.filter((n) => n !== name) : [...settings.skillsOff, name] };
      return settings;
    },
    importSkills: async () => ({ imported: [], errors: ['Importing skills needs the desktop app.'] }),
    copySkillToLibrary: async () => ({ ok: false, error: 'Needs the desktop app.' }),
    showSkill: async () => {},
    scanForeignProjects: async () => ({
      projects: [
        { path: '/Users/you/code/starlight-api', name: 'starlight-api', tools: [{ tool: 'claude-code', sessions: 14, lastUsed: Date.now() - 864e5 }, { tool: 'cursor', sessions: 0, lastUsed: Date.now() - 3 * 864e5 }], lastUsed: Date.now() - 864e5, sessions: 14, inKey: false },
        { path: '/Users/you/code/comet-cli', name: 'comet-cli', tools: [{ tool: 'codex', sessions: 6, lastUsed: Date.now() - 5 * 864e5 }], lastUsed: Date.now() - 5 * 864e5, sessions: 6, inKey: false },
        { path: '/Users/you/code/landing', name: 'landing', tools: [{ tool: 'vscode', sessions: 0, lastUsed: Date.now() - 40 * 864e5 }], lastUsed: Date.now() - 40 * 864e5, sessions: 0, inKey: false },
        { path: '/Users/you/projects/aurora', name: 'aurora', tools: [{ tool: 'claude-code', sessions: 3, lastUsed: Date.now() - 2 * 864e5 }], lastUsed: Date.now() - 2 * 864e5, sessions: 3, inKey: true },
      ],
      skills: DEMO_SKILLS.filter((x) => x.source !== 'key'),
    }),
    portProjects: async () => ({ added: 0, skipped: 0, skills: 0, history: 0, errors: ['Porting projects needs the desktop app.'] }),
    accentColor: async () => null,
    onMenu: () => () => {},
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
