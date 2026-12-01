import { classifyTool, ROOT_AGENT, type HudEvent, type PermissionDecision, type TodoItem } from '../shared/events';

/**
 * A scripted session that drives the HUD with realistic events, so the
 * visuals can be explored without an API key.
 */
export class DemoRunner {
  private stopped = false;
  private seq = 0;
  private permWaiter: ((d: PermissionDecision) => void) | null = null;
  private permId = '';
  running = false;
  readonly cwd = '/Users/you/projects/aurora';

  constructor(private emit: (e: HudEvent) => void) {}

  respond(requestId: string, d: PermissionDecision): void {
    if (requestId === this.permId && this.permWaiter) {
      const w = this.permWaiter;
      this.permWaiter = null;
      w(d);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.permWaiter) {
      this.emit({ kind: 'permission_cancelled', requestId: this.permId });
      this.permWaiter('deny');
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async tool(name: string, input: Record<string, unknown>, result: string, opts: { agent?: string; ms?: number; error?: boolean } = {}): Promise<void> {
    if (this.stopped) throw new Error('stopped');
    const id = `demo_${++this.seq}`;
    const { op, target } = classifyTool(name, input, this.cwd);
    this.emit({ kind: 'tool_start', id, agentId: opts.agent ?? ROOT_AGENT, name, op, target, input });
    await this.sleep(opts.ms ?? 700);
    this.emit({ kind: 'tool_end', id, isError: Boolean(opts.error), summary: result });
    await this.sleep(220);
  }

  private say(text: string, agent = ROOT_AGENT): void {
    this.emit({ kind: 'text', agentId: agent, text });
  }

  private todos(items: [string, TodoItem['status']][]): void {
    this.emit({ kind: 'todos', todos: items.map(([content, status]) => ({ content, status })) });
  }

  private p(rel: string): string {
    return `${this.cwd}/${rel}`;
  }

  async run(prompt: string): Promise<void> {
    this.stopped = false;
    this.running = true;
    const t0 = Date.now();
    const s = (ms: number) => this.sleep(ms);
    try {
      this.emit({ kind: 'status', state: 'running' });
      this.emit({ kind: 'session', sessionId: 'demo', model: 'claude-opus-5-5', cwd: this.cwd, tools: [], permissionMode: 'default' });
      await s(500);
      this.emit({ kind: 'thinking', agentId: ROOT_AGENT });
      await s(900);
      this.say(`On it. Request received: “${prompt.slice(0, 120)}”. I'll map the project first.`);
      const plan: [string, TodoItem['status']][] = [
        ['Map the project structure', 'in_progress'],
        ['Find how theming works today', 'pending'],
        ['Implement the dark mode toggle', 'pending'],
        ['Run the test suite and fix failures', 'pending'],
      ];
      this.todos(plan);
      await s(400);

      await this.tool('Glob', { pattern: '**/*.{ts,tsx,json}' }, [
        'package.json', 'tsconfig.json', 'src/main.tsx', 'src/App.tsx', 'src/pages/Settings.tsx', 'src/pages/Home.tsx',
        'src/pages/Profile.tsx', 'src/components/Header.tsx', 'src/components/Toggle.tsx', 'src/components/Card.tsx',
        'src/components/Modal.tsx', 'src/components/Button.tsx', 'src/theme/tokens.ts', 'src/theme/index.ts',
        'src/hooks/useTheme.ts', 'src/hooks/useStorage.ts', 'src/api/client.ts', 'src/api/user.ts', 'src/store/settings.ts',
        'tests/settings.test.tsx', 'tests/header.test.tsx', 'tests/setup.ts',
      ].map((f) => this.p(f)).join('\n'), { ms: 900 });
      await this.tool('Read', { file_path: this.p('package.json') }, '{ "name": "aurora", "scripts": { "test": "vitest run" } … }');
      await this.tool('Read', { file_path: this.p('src/App.tsx') }, 'export default function App() { … }');
      await this.tool('Read', { file_path: this.p('src/pages/Settings.tsx') }, 'export function Settings() { … }', { ms: 600 });

      plan[0][1] = 'completed';
      plan[1][1] = 'in_progress';
      this.todos(plan);
      this.say('Dispatching a scout to trace every place the theme is consumed while I study the tokens.');
      const scout = `demo_${++this.seq}`;
      this.emit({ kind: 'tool_start', id: scout, agentId: ROOT_AGENT, name: 'Agent', op: 'spawn', target: { kind: 'agent', key: 'agent', label: 'Trace theme usage' }, input: { description: 'Trace theme usage', subagent_type: 'Explore', prompt: 'Find every component that reads theme tokens.' } });
      this.emit({ kind: 'agent_spawn', id: scout, parentId: ROOT_AGENT, description: 'Trace theme usage', subagentType: 'Explore' });
      await s(700);

      const subWork = (async () => {
        await this.tool('Grep', { pattern: 'useTheme|tokens\\.', path: this.p('src') }, [
          'src/components/Header.tsx', 'src/components/Card.tsx', 'src/components/Button.tsx', 'src/components/Modal.tsx', 'src/pages/Home.tsx',
        ].map((f) => this.p(f)).join('\n'), { agent: scout, ms: 800 });
        await this.tool('Read', { file_path: this.p('src/hooks/useTheme.ts') }, 'export function useTheme() { … }', { agent: scout });
        await this.tool('Read', { file_path: this.p('src/components/Header.tsx') }, '…', { agent: scout, ms: 500 });
        await this.tool('Read', { file_path: this.p('src/components/Card.tsx') }, '…', { agent: scout, ms: 500 });
        await this.tool('Read', { file_path: this.p('src/components/Button.tsx') }, '…', { agent: scout, ms: 500 });
        this.say('Theme flows through useTheme() → tokens.ts. Five components consume it; none hard-code colors.', scout);
      })();
      await this.tool('Read', { file_path: this.p('src/theme/tokens.ts') }, 'export const tokens = { bg: "#fff", fg: "#111" … }', { ms: 900 });
      await this.tool('WebFetch', { url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme', prompt: 'How to detect OS dark mode' }, 'Use window.matchMedia("(prefers-color-scheme: dark)") …', { ms: 1300 });
      await subWork;
      this.emit({ kind: 'tool_end', id: scout, isError: false, summary: 'Theme flows through useTheme() → tokens.ts. Five consumers.' });
      await s(500);

      plan[1][1] = 'completed';
      plan[2][1] = 'in_progress';
      this.todos(plan);
      this.emit({ kind: 'thinking', agentId: ROOT_AGENT });
      await s(700);
      this.say('Plan locked: split tokens into light/dark palettes, persist the choice, and add a toggle to Settings.');
      await this.tool('Write', { file_path: this.p('src/theme/dark.ts'), content: 'export const dark = { bg: "#0b0f14", fg: "#e6f1ff" }' }, 'File created successfully', { ms: 800 });
      await this.tool('Edit', { file_path: this.p('src/theme/tokens.ts'), old_string: 'export const tokens = {', new_string: 'export const light = {' }, 'The file has been updated.', { ms: 700 });
      await this.tool('Edit', { file_path: this.p('src/hooks/useTheme.ts'), old_string: 'return tokens', new_string: 'return mode === "dark" ? dark : light' }, 'The file has been updated.', { ms: 700 });
      await this.tool('Edit', { file_path: this.p('src/pages/Settings.tsx'), old_string: '<Section title="Display">', new_string: '<Section title="Display">\n  <Toggle label="Dark mode" checked={dark} onChange={setDark} />' }, 'The file has been updated.', { ms: 800 });
      await this.tool('Edit', { file_path: this.p('src/store/settings.ts'), old_string: 'fontSize: 14,', new_string: 'fontSize: 14,\n  theme: "system",' }, 'The file has been updated.', { ms: 600 });

      plan[2][1] = 'completed';
      plan[3][1] = 'in_progress';
      this.todos(plan);

      // permission gate on the first shell command
      this.permId = `demo-perm-${this.seq}`;
      this.emit({ kind: 'status', state: 'waiting' });
      this.emit({ kind: 'permission_request', requestId: this.permId, toolName: 'Bash', input: { command: 'npm test', description: 'Run the test suite' }, title: 'Run the test suite?', canRemember: true });
      const decision = await new Promise<PermissionDecision>((r) => (this.permWaiter = r));
      if (this.stopped) throw new Error('stopped');
      this.emit({ kind: 'status', state: 'running' });
      if (decision === 'deny') {
        this.say('Understood — skipping the test run. The changes are in place; run `npm test` when you are ready.');
      } else {
        await this.tool('Bash', { command: 'npm test' }, ' FAIL  tests/settings.test.tsx > renders display section\n   Expected 3 toggles, received 4\n\nTests: 1 failed, 23 passed', { ms: 1800, error: true });
        this.say('One snapshot-style assertion counts toggles on the Settings page. Updating it for the new toggle.');
        await this.tool('Read', { file_path: this.p('tests/settings.test.tsx') }, '…expect(toggles).toHaveLength(3)…', { ms: 500 });
        await this.tool('Edit', { file_path: this.p('tests/settings.test.tsx'), old_string: 'toHaveLength(3)', new_string: 'toHaveLength(4)' }, 'The file has been updated.', { ms: 600 });
        await this.tool('Bash', { command: 'npm test' }, ' ✓ 24 passed (24)\n Duration 2.31s', { ms: 1700 });
        await this.tool('Bash', { command: 'git diff --stat' }, ' 6 files changed, 58 insertions(+), 9 deletions(-)', { ms: 500 });
      }
      plan[3][1] = 'completed';
      this.todos(plan);
      await s(400);
      const text =
        'Dark mode is live. I split the design tokens into light and dark palettes, taught useTheme() to follow the saved preference (defaulting to the system setting), and added a “Dark mode” toggle under Settings › Display. All 24 tests pass.';
      this.say(text);
      this.emit({ kind: 'result', success: true, text, costUsd: 0.4213, durationMs: Date.now() - t0, turns: 19, inputTokens: 184_220, outputTokens: 6_412 });
      this.emit({ kind: 'status', state: 'idle' });
    } catch {
      this.emit({ kind: 'status', state: 'idle', note: 'Demo stopped' });
    } finally {
      this.running = false;
    }
  }
}
