import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export const CREW_SERVER = 'key_crew';
export const CREW_TOOLS = ['crew_roster', 'delegate', 'mission_log'].map((t) => `mcp__${CREW_SERVER}__${t}`);

/** What the advisor's tools can do during one run. */
export interface CrewContext {
  roster(): string;
  delegate(memberId: string, task: string, title: string | undefined, signal: AbortSignal): Promise<string>;
  missionLog(maxChars: number): string;
}

/**
 * KEY's crew tools, served over MCP on 127.0.0.1 so both the Claude Code and
 * Codex engines can call them. Each advisor run gets its own bearer token,
 * which maps the call back to that run.
 */
export class CrewServer {
  private server: http.Server | null = null;
  private port = 0;
  private contexts = new Map<string, CrewContext>();

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  stop(): void {
    this.server?.close();
    this.server = null;
  }

  register(ctx: CrewContext): { url: string; headers: Record<string, string>; release: () => void } {
    const token = randomBytes(24).toString('hex');
    this.contexts.set(token, ctx);
    return {
      url: `http://127.0.0.1:${this.port}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
      release: () => this.contexts.delete(token),
    };
  }

  private build(ctx: CrewContext): McpServer {
    const mcp = new McpServer({ name: CREW_SERVER, version: '1.0.0' });
    mcp.registerTool(
      'crew_roster',
      {
        description: 'List the AI models on your crew: id, model, provider, what each is good at, and live usage left. Use it to choose who should do a task.',
        inputSchema: {},
      },
      async () => ({ content: [{ type: 'text', text: ctx.roster() }] }),
    );
    mcp.registerTool(
      'delegate',
      {
        description:
          'Hand a task to another crew member and wait for its report. The worker works in the same project folder and sees the shared mission log, but NOT your reasoning — write a complete, self-contained brief: goal, relevant files, constraints, acceptance criteria and what to report back. If that member is out of usage, KEY automatically hands the task to the next available one. You can delegate several tasks at once by calling this tool in parallel.',
        inputSchema: {
          member_id: z.string().describe('The crew member id from crew_roster (e.g. "m_ab12cd").'),
          task: z.string().describe('The full, detailed instructions for the worker.'),
          title: z.string().optional().describe('A short label for the HUD, e.g. "Blender camera animation".'),
        },
      },
      async ({ member_id, task, title }, extra) => {
        const text = await ctx.delegate(member_id, task, title, extra.signal);
        return { content: [{ type: 'text', text }] };
      },
    );
    mcp.registerTool(
      'mission_log',
      {
        description: 'Read the shared mission log: everything the user asked and every model said and did in this KEY session.',
        inputSchema: { max_chars: z.number().int().min(1000).max(200000).optional() },
      },
      async ({ max_chars }) => ({ content: [{ type: 'text', text: ctx.missionLog(max_chars ?? 40000) || '(empty)' }] }),
    );
    return mcp;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const ctx = this.contexts.get(token);
    if (!ctx || !req.url?.startsWith('/mcp')) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    // Stateless: a fresh server + transport per request.
    const mcp = this.build(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, parsed);
  }
}
