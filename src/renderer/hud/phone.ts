import QRCode from 'qrcode';
import type { KeyApi, RemoteInfo } from '../../shared/events';
import { esc } from './format';
import { openModal } from './modals';

/** Phone Link: pair a phone with a QR code and control KEY from it. */
export function openPhoneLink(api: KeyApi, onChange: (i: RemoteInfo) => void): void {
  const { el, close } = openModal('<div id="pl-body"></div>', 'wide');
  const body = () => el.querySelector('#pl-body') as HTMLDivElement;

  const render = async (info: RemoteInfo) => {
    onChange(info);
    const ts = info.urls.find((u) => u.kind === 'tailscale');
    const qrs = await Promise.all(
      info.urls.map(async (u) => ({ u, svg: await QRCode.toString(u.url, { type: 'svg', margin: 1, color: { dark: '#5fe9ff', light: '#02060b' } }) })),
    );
    body().innerHTML = `
      <h3>📱 PHONE LINK</h3>
      <p class="lead">Give KEY new missions, approve actions and watch the crew from your phone.</p>
      <div class="pl-toggle">
        <label class="check"><input type="checkbox" id="pl-on" ${info.enabled ? 'checked' : ''}/> Phone Link is <strong>${info.enabled ? 'ON' : 'OFF'}</strong></label>
        ${info.enabled ? `<span class="pl-clients">${info.clients} phone${info.clients === 1 ? '' : 's'} connected</span>` : ''}
      </div>
      ${info.error ? `<p class="warn-text">${esc(info.error)}</p>` : ''}
      ${
        info.enabled
          ? `<div class="pl-qrs">${qrs
              .map(
                ({ u, svg }) => `<div class="pl-qr ${u.kind}">
                  <div class="pl-qr-img">${svg}</div>
                  <div class="pl-qr-label">${esc(u.label)}</div>
                  <button class="btn small" data-copy="${esc(u.url)}">COPY LINK</button>
                </div>`,
              )
              .join('')}</div>
            <div class="note">
              <strong>Scan with your phone's camera</strong> and open the link. Then use your browser's “Add to Home Screen” to get a KEY app icon.<br/>
              ${
                ts
                  ? '✓ <strong>Tailscale is running</strong> — the Tailscale code works from anywhere, as long as Tailscale is on on your phone too.'
                  : '<strong>Away from home?</strong> Install the free <span class="mono">Tailscale</span> app on this computer and your phone and sign in to both with the same account. A “works anywhere” code then appears here. Without it, your phone must be on the same Wi-Fi.'
              }
            </div>
            <p class="hint">The QR code contains a secret pairing key. Anyone with it can control KEY — don't share it. Keep KEY running on this computer (and the computer awake) while you're out.</p>
            <div class="actions" style="justify-content:flex-start">
              <button class="btn danger" id="pl-reset">UNPAIR ALL PHONES (NEW KEY)</button>
            </div>`
          : '<p class="hint">When on, KEY listens on this computer’s network so your paired phone can reach it.</p>'
      }
      <div class="field">
        <label for="pl-ntfy">PHONE ALERTS <span class="opt">(optional · via the free ntfy app)</span></label>
        <div class="row">
          <input id="pl-ntfy" type="text" value="${esc(info.ntfyTopic)}" placeholder="topic name, e.g. key-${Math.random().toString(36).slice(2, 10)}" spellcheck="false" />
          <button class="btn" id="pl-ntfy-save">SAVE</button>
          <button class="btn" id="pl-ntfy-test" ${info.ntfyTopic ? '' : 'disabled'}>TEST</button>
        </div>
        <span class="hint">Get a notification when KEY needs approval or finishes a mission. Install <span class="mono">ntfy</span> on your phone and subscribe to the same topic name (make it long and random). Alert text (e.g. “Bash: npm test”) passes through ntfy.sh. Leave empty to turn alerts off.</span>
        <span class="hint" id="pl-ntfy-status"></span>
      </div>
      <div class="actions"><button class="btn primary" id="pl-close">DONE</button></div>`;

    const q = <T extends HTMLElement>(s: string) => body().querySelector(s) as T;
    q<HTMLInputElement>('#pl-on').addEventListener('change', async (e) => render(await api.setRemote((e.target as HTMLInputElement).checked)));
    q('#pl-close').addEventListener('click', close);
    q('#pl-reset')?.addEventListener('click', async () => {
      if (confirm('Unpair every phone? They will need to scan the new QR code.')) render(await api.resetRemoteKey());
    });
    body().querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) =>
      b.addEventListener('click', async () => {
        await navigator.clipboard.writeText(b.dataset.copy!);
        b.textContent = 'COPIED';
      }),
    );
    q('#pl-ntfy-save').addEventListener('click', async () => render(await api.setNtfyTopic(q<HTMLInputElement>('#pl-ntfy').value)));
    q('#pl-ntfy-test').addEventListener('click', async () => {
      const r = await api.testNtfy();
      q('#pl-ntfy-status').textContent = r.ok ? '✓ Test alert sent — check your phone.' : `✕ ${r.error}`;
    });
  };

  body().innerHTML = '<p class="lead">Loading…</p>';
  void api.getRemoteInfo().then(render);
}
