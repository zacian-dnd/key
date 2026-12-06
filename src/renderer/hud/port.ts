import type { KeyApi, PublicSettings } from '../../shared/events';
import { PORT_TOOL_LABEL, SKILL_SOURCE_LABEL, type ForeignProject, type PortScan } from '../../shared/skills';
import { esc } from './format';
import { openModal } from './modals';

export function ago(t: number): string {
  if (!t) return '';
  const d = (Date.now() - t) / 864e5;
  if (d < 1) return 'today';
  if (d < 2) return 'yesterday';
  if (d < 30) return `${Math.floor(d)} days ago`;
  if (d < 365) return `${Math.floor(d / 30)} mo ago`;
  return `${Math.floor(d / 365)} yr ago`;
}

/** "Claude Code, Codex and Cursor" */
export function toolList(scan: PortScan): string {
  const tools = [...new Set(scan.projects.filter((p) => !p.inKey).flatMap((p) => p.tools.map((t) => PORT_TOOL_LABEL[t.tool])))];
  if (tools.length <= 1) return tools[0] ?? '';
  return `${tools.slice(0, -1).join(', ')} and ${tools[tools.length - 1]}`;
}

/**
 * Port projects from the user's other AI coding tools: each becomes a star
 * system (with the current crew), optionally with the requests made there and
 * the tools' skills.
 */
export function openPort(api: KeyApi, onDone: (s: PublicSettings | null) => void, preScan?: PortScan): void {
  const { el, close: closeModal } = openModal('<div id="po-body"><h3>⇪ PORT PROJECTS</h3><p class="lead">Scanning this computer for your other AI coding tools…</p></div>', 'wide port');
  const body = () => el.querySelector('#po-body') as HTMLDivElement;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    closeModal();
  };

  const projRow = (p: ForeignProject) => {
    const badges = p.tools
      .map((t) => `<span class="po-tool ${t.tool}" title="${t.sessions ? `${t.sessions} conversation${t.sessions === 1 ? '' : 's'}` : 'opened here'}">${esc(PORT_TOOL_LABEL[t.tool])}${t.sessions ? ` · ${t.sessions}` : ''}</span>`)
      .join('');
    return `<li class="po-row ${p.inKey ? 'in' : ''}">
      <label>
        <input type="checkbox" data-path="${esc(p.path)}" ${p.inKey ? 'disabled' : 'checked'}/>
        <div class="po-main">
          <div class="po-name">${esc(p.name)} ${p.inKey ? '<span class="po-tool in">ALREADY IN KEY</span>' : ''}</div>
          <div class="po-path">${esc(p.path)}</div>
        </div>
        <div class="po-meta">${badges}<span class="po-when">${esc(ago(p.lastUsed))}</span></div>
      </label>
    </li>`;
  };

  const render = (scan: PortScan) => {
    const fresh = scan.projects.filter((p) => !p.inKey);
    const withHistory = fresh.filter((p) => p.sessions > 0).length;
    body().innerHTML = `
      <h3>⇪ PORT PROJECTS</h3>
      ${
        scan.projects.length
          ? `<p class="lead">Found ${fresh.length} project${fresh.length === 1 ? '' : 's'} you worked on with ${esc(toolList(scan) || 'other tools')}. Each one you pick becomes a star system with your current crew. Nothing in the folders changes.</p>`
          : '<p class="lead">No projects from Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI or OpenCode were found on this computer. You can still add folders with + NEW STAR SYSTEM.</p>'
      }
      ${
        fresh.length
          ? `<div class="po-bar"><button class="link-btn" id="po-all">SELECT ALL</button><button class="link-btn" id="po-none">NONE</button><button class="link-btn" id="po-recent" title="Projects used in the last 90 days">RECENT ONLY</button><span class="po-count" id="po-count"></span></div>`
          : ''
      }
      ${scan.projects.length ? `<ul class="po-list">${scan.projects.map(projRow).join('')}</ul>` : ''}
      ${
        fresh.length
          ? `<label class="check po-opt"><input type="checkbox" id="po-history" ${withHistory ? 'checked' : 'disabled'}/>
               Bring along what you asked for there <span class="opt">(${withHistory ? `recent requests from Claude Code / Codex in ${withHistory} project${withHistory === 1 ? '' : 's'}` : 'no saved conversations found'})</span></label>
             <p class="hint po-hint">The crew sees them as “earlier work in this project”, so it knows what was already done. They stay on this computer.</p>`
          : ''
      }
      ${
        scan.skills.length
          ? `<div class="sk-sec">SKILLS FROM THOSE TOOLS <span class="opt">· already shared with the crew · copy to KEY's library to edit them or keep them if you uninstall the tool</span></div>
             <ul class="po-list skills">${scan.skills
               .map(
                 (s) => `<li class="po-row"><label><input type="checkbox" data-skill="${esc(s.dir)}"/>
                   <div class="po-main"><div class="po-name">${esc(s.name)} <span class="po-tool">${esc(SKILL_SOURCE_LABEL[s.source])}</span></div><div class="po-path">${esc(s.description)}</div></div></label></li>`,
               )
               .join('')}</ul>`
          : ''
      }
      <p class="sk-status" id="po-status"></p>
      <div class="actions">
        <button class="btn" id="po-cancel">${fresh.length || scan.skills.length ? 'NOT NOW' : 'CLOSE'}</button>
        ${fresh.length || scan.skills.length ? '<button class="btn primary" id="po-go">PORT</button>' : ''}
      </div>`;

    const q = <T extends HTMLElement | null = HTMLElement>(s: string) => body().querySelector(s) as T;
    const boxes = () => [...body().querySelectorAll<HTMLInputElement>('input[data-path]:not(:disabled)')];
    const skillBoxes = () => [...body().querySelectorAll<HTMLInputElement>('input[data-skill]')];
    const count = () => {
      const n = boxes().filter((b) => b.checked).length;
      const k = skillBoxes().filter((b) => b.checked).length;
      const c = q('#po-count');
      if (c) c.textContent = `${n} of ${boxes().length} selected`;
      const go = q<HTMLButtonElement | null>('#po-go');
      if (go) {
        go.textContent = n || k ? `PORT ${n ? `${n} PROJECT${n === 1 ? '' : 'S'}` : ''}${n && k ? ' + ' : ''}${k ? `${k} SKILL${k === 1 ? '' : 'S'}` : ''}` : 'PORT';
        go.disabled = !n && !k;
      }
    };
    body().addEventListener('change', count);
    q('#po-all')?.addEventListener('click', () => (boxes().forEach((b) => (b.checked = true)), count()));
    q('#po-none')?.addEventListener('click', () => (boxes().forEach((b) => (b.checked = false)), count()));
    q('#po-recent')?.addEventListener('click', () => {
      const recent = new Set(fresh.filter((p) => p.lastUsed > Date.now() - 90 * 864e5).map((p) => p.path));
      boxes().forEach((b) => (b.checked = recent.has(b.dataset.path!)));
      count();
    });
    q('#po-cancel').addEventListener('click', () => {
      close();
      onDone(null);
    });
    q('#po-go')?.addEventListener('click', async () => {
      const go = q<HTMLButtonElement>('#po-go');
      go.disabled = true;
      go.textContent = 'PORTING…';
      const r = await api.portProjects({
        paths: boxes()
          .filter((b) => b.checked)
          .map((b) => b.dataset.path!),
        history: Boolean(q<HTMLInputElement | null>('#po-history')?.checked),
        skills: skillBoxes()
          .filter((b) => b.checked)
          .map((b) => b.dataset.skill!),
      });
      if (r.errors.length && !r.added && !r.skills) {
        q('#po-status').innerHTML = r.errors.map((e) => `<span class="warn-text">✕ ${esc(e)}</span>`).join('<br/>');
        go.disabled = false;
        count();
        return;
      }
      body().innerHTML = `
        <h3>⇪ PORT COMPLETE</h3>
        <p class="lead">${r.added} new star system${r.added === 1 ? '' : 's'} in your galaxy${r.skills ? ` · ${r.skills} skill${r.skills === 1 ? '' : 's'} copied to your library` : ''}${r.history ? ` · ${r.history} earlier request${r.history === 1 ? '' : 's'} brought along` : ''}.</p>
        ${r.errors.length ? `<p>${r.errors.map((e) => `<span class="warn-text">✕ ${esc(e)}</span>`).join('<br/>')}</p>` : ''}
        <div class="actions"><button class="btn primary" id="po-ok">VIEW GALAXY</button></div>`;
      const s = await api.getSettings();
      onDone(s);
      q('#po-ok').addEventListener('click', close);
    });
    count();
  };

  if (preScan) render(preScan);
  else
    void api
      .scanForeignProjects()
      .then(render)
      .catch((e) => {
        body().innerHTML = `<h3>⇪ PORT PROJECTS</h3><p class="warn-text">Scan failed: ${esc(String(e))}</p><div class="actions"><button class="btn" id="po-x">CLOSE</button></div>`;
        (body().querySelector('#po-x') as HTMLElement).addEventListener('click', close);
      });
}
