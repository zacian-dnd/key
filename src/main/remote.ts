import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { HudEvent, PermissionDecision, RemoteUrl } from '../shared/events.ts';

// ---------------------------------------------------------------- addresses

/** Is this IPv4 address on a Tailscale network (100.64.0.0/10)? */
export function isTailscaleIp(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

export function isPrivateLanIp(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Addresses a phone can use, best first: Tailscale (works anywhere), then Wi-Fi. */
export function remoteUrls(port: number, token: string, ifaces = os.networkInterfaces()): RemoteUrl[] {
  const out: RemoteUrl[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const url = `http://${a.address}:${port}/#k=${token}`;
      if (isTailscaleIp(a.address)) out.push({ kind: 'tailscale', label: `Tailscale · works anywhere (${name})`, url });
      else if (isPrivateLanIp(a.address)) out.push({ kind: 'lan', label: `Wi-Fi / home network (${name})`, url });
    }
  }
  out.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'tailscale' ? -1 : 1));
  if (!out.length) out.push({ kind: 'local', label: 'This computer only (no network found)', url: `http://127.0.0.1:${port}/#k=${token}` });
  return out;
}

export function newPairingKey(): string {
  return randomBytes(24).toString('base64url');
}

export function keysMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- event relay

const FEED_KINDS = new Set<HudEvent['kind']>([
  'operator', 'text', 'tool_start', 'tool_end', 'agent_spawn', 'result', 'error', 'handoff', 'notice', 'todos', 'session', 'status', 'review', 'routed',
]);

/** Phones don't need whole file contents: keep tool inputs small. */
export function slimEvent(e: HudEvent): HudEvent {
  if (e.kind === 'tool_start') {
    const input: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e.input)) input[k] = typeof v === 'string' && v.length > 400 ? v.slice(0, 400) + '…' : v;
    return { ...e, input };
  }
  if (e.kind === 'tool_end' && e.summary.length > 600) return { ...e, summary: e.summary.slice(0, 600) + '…' };
  if (e.kind === 'permission_request') {
    const input: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e.input)) input[k] = typeof v === 'string' && v.length > 1500 ? v.slice(0, 1500) + '…' : v;
    return { ...e, input };
  }
  return e;
}

export interface RemoteState {
  projects: { id: string; name: string; cwd: string }[];
  activeProjectId: string;
  running: boolean;
}

export interface RemoteHandlers {
  runTask(prompt: string): void;
  stop(): void;
  respond(requestId: string, d: PermissionDecision): void;
  selectProject(id: string): Promise<void>;
  newSession(): void;
  refreshUsage(): void;
  applyMission(): Promise<{ ok: boolean; message: string }>;
  discardMission(): Promise<void>;
  state(): RemoteState;
  onClients(n: number): void;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Phone Link: serves the phone remote and relays KEY's live events to it.
 * Every API call needs the pairing key; repeated wrong keys get locked out.
 */
export class RemoteServer {
  private server: http.Server | null = null;
  private clients = new Set<http.ServerResponse>();
  private buffer: HudEvent[] = [];
  private crew: HudEvent | null = null;
  /** Latest mission state per project, so a phone that connects later can APPLY. */
  private missions = new Map<string, HudEvent>();
  private pending = new Map<string, HudEvent>();
  private fails = new Map<string, { n: number; until: number }>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private token = '';
  port = 0;

  private staticDir: string;
  private handlers: RemoteHandlers;

  constructor(staticDir: string, handlers: RemoteHandlers) {
    this.staticDir = staticDir;
    this.handlers = handlers;
  }

  get running(): boolean {
    return this.server !== null;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async start(port: number, token: string): Promise<void> {
    await this.stop();
    this.token = token;
    const server = http.createServer((req, res) => void this.route(req, res).catch(() => this.send(res, 500, { error: 'internal error' })));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => resolve());
    });
    this.server = server;
    this.port = port;
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) c.write(': ping\n\n');
    }, 20000);
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const c of this.clients) c.end();
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    this.handlers.onClients(0);
  }

  /** Change the pairing key: connected phones are disconnected. */
  rotate(token: string): void {
    this.token = token;
    for (const c of this.clients) c.end();
    this.clients.clear();
    this.handlers.onClients(0);
  }

  /** Called for every HUD event KEY produces. */
  relay(e: HudEvent): void {
    if (e.kind === 'crew') this.crew = e;
    else if (e.kind === 'mission') this.missions.set(e.projectId, e);
    else if (e.kind === 'permission_request') this.pending.set(e.requestId, slimEvent(e));
    else if (e.kind === 'permission_cancelled') this.pending.delete(e.requestId);
    else if (FEED_KINDS.has(e.kind)) {
      this.buffer.push(slimEvent(e));
      if (this.buffer.length > 400) this.buffer.splice(0, this.buffer.length - 400);
    }
    if (e.kind === 'login_url' || e.kind === 'spend' || e.kind === 'remote') return;
    this.push('hud', slimEvent(e));
  }

  clearHistory(): void {
    this.buffer = [];
  }

  private push(event: string, data: unknown): void {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) c.write(line);
  }

  private snapshot(): unknown {
    const state = this.handlers.state();
    return { events: this.buffer, crew: this.crew, mission: this.missions.get(state.activeProjectId) ?? null, pending: [...this.pending.values()], state };
  }

  /** `running` can be passed when the caller knows better than state() (e.g. the status just changed). */
  broadcastState(running?: boolean): void {
    const s = this.handlers.state();
    this.push('state', running === undefined ? s : { ...s, running });
  }

  // ---------------------------------------------------------------- http

  private send(res: http.ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  private authorized(req: http.IncomingMessage, url: URL): boolean | 'locked' {
    const ip = req.socket.remoteAddress ?? '?';
    const f = this.fails.get(ip);
    if (f && f.until > Date.now()) return 'locked';
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || url.searchParams.get('k') || '';
    if (keysMatch(given, this.token)) {
      this.fails.delete(ip);
      return true;
    }
    const n = (f?.n ?? 0) + 1;
    this.fails.set(ip, { n, until: n >= 10 ? Date.now() + 10 * 60_000 : 0 });
    return false;
  }

  private async body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 64 * 1024) throw new Error('too large');
    }
    try {
      const v = JSON.parse(raw || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }

  private serveFile(res: http.ServerResponse, rel: string): void {
    const full = path.normalize(path.join(this.staticDir, rel));
    if (!full.startsWith(path.normalize(this.staticDir + path.sep))) return this.send(res, 404, { error: 'not found' });
    fs.readFile(full, (err, data) => {
      if (err) return this.send(res, 404, { error: 'not found' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(full)] ?? 'application/octet-stream',
        'Cache-Control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(data);
    });
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;

    // the page itself and its assets need no key (the key lives in the #fragment on the phone)
    if (req.method === 'GET' && (p === '/' || p === '/remote.html')) return this.serveFile(res, 'remote.html');
    if (req.method === 'GET' && (p.startsWith('/assets/') || p === '/remote-icon.png' || p === '/manifest.webmanifest')) return this.serveFile(res, p.slice(1));
    if (!p.startsWith('/api/')) return this.send(res, 404, { error: 'not found' });

    const auth = this.authorized(req, url);
    if (auth === 'locked') return this.send(res, 429, { error: 'Too many wrong pairing keys. Try again in 10 minutes.' });
    if (!auth) return this.send(res, 401, { error: 'Not paired. Scan the QR code in KEY → PHONE.' });

    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`);
      this.clients.add(res);
      this.handlers.onClients(this.clients.size);
      req.on('close', () => {
        this.clients.delete(res);
        this.handlers.onClients(this.clients.size);
      });
      return;
    }
    if (req.method !== 'POST') return this.send(res, 405, { error: 'method not allowed' });
    const b = await this.body(req);
    switch (p) {
      case '/api/task': {
        const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
        if (!prompt) return this.send(res, 400, { error: 'empty task' });
        if (this.handlers.state().running) return this.send(res, 409, { error: 'A mission is already running. Stop it first.' });
        this.handlers.runTask(prompt.slice(0, 20000));
        return this.send(res, 200, { ok: true });
      }
      case '/api/stop':
        this.handlers.stop();
        return this.send(res, 200, { ok: true });
      case '/api/permission': {
        const id = typeof b.requestId === 'string' ? b.requestId : '';
        const d = b.decision;
        if (!id || (d !== 'allow' && d !== 'allow_always' && d !== 'deny')) return this.send(res, 400, { error: 'bad request' });
        this.handlers.respond(id, d);
        return this.send(res, 200, { ok: true });
      }
      case '/api/project': {
        if (typeof b.id !== 'string') return this.send(res, 400, { error: 'bad request' });
        if (this.handlers.state().running) return this.send(res, 409, { error: 'Finish or stop the mission before switching systems.' });
        await this.handlers.selectProject(b.id);
        this.broadcastState();
        return this.send(res, 200, { ok: true });
      }
      case '/api/new-session':
        this.handlers.newSession();
        return this.send(res, 200, { ok: true });
      case '/api/usage':
        this.handlers.refreshUsage();
        return this.send(res, 200, { ok: true });
      case '/api/mission/apply': {
        if (this.handlers.state().running) return this.send(res, 409, { error: 'Wait for the crew to finish first.' });
        const r = await this.handlers.applyMission();
        return this.send(res, r.ok ? 200 : 409, r.ok ? { ok: true, message: r.message } : { error: r.message });
      }
      case '/api/mission/discard':
        if (this.handlers.state().running) return this.send(res, 409, { error: 'Wait for the crew to finish first.' });
        await this.handlers.discardMission();
        return this.send(res, 200, { ok: true });
      default:
        return this.send(res, 404, { error: 'not found' });
    }
  }
}

// ---------------------------------------------------------------- phone alerts (ntfy)

/** Send a phone alert through ntfy.sh. Only short, non-sensitive text should be sent. */
export async function sendNtfy(topic: string, title: string, message: string, opts: { priority?: number; tags?: string; click?: string } = {}): Promise<void> {
  if (!/^[\w-]{6,64}$/.test(topic)) throw new Error('Invalid ntfy topic');
  const r = await fetch(`https://ntfy.sh/${topic}`, {
    method: 'POST',
    headers: {
      Title: title.replace(/[^\x20-\x7e]/g, ''),
      ...(opts.priority ? { Priority: String(opts.priority) } : {}),
      ...(opts.tags ? { Tags: opts.tags } : {}),
      ...(opts.click ? { Click: opts.click } : {}),
    },
    body: message.slice(0, 300),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`ntfy returned HTTP ${r.status}`);
}
