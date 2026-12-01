import * as THREE from 'three';

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let glow: THREE.Texture | null = null;
/** Soft radial glow used for halos, pulse heads and stars. */
export function glowTexture(): THREE.Texture {
  return (glow ??= canvasTexture(128, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  }));
}

let ring: THREE.Texture | null = null;
/** Thin ring used for shockwaves and lock-on markers. */
export function ringTexture(): THREE.Texture {
  return (ring ??= canvasTexture(256, (ctx, s) => {
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s / 2 - 8, 0, Math.PI * 2);
    ctx.stroke();
  }));
}

let lock: THREE.Texture | null = null;
/** Segmented targeting reticle for nodes a tool is currently working on. */
export function lockTexture(): THREE.Texture {
  return (lock ??= canvasTexture(256, (ctx, s) => {
    ctx.strokeStyle = 'rgba(255,255,255,1)';
    ctx.lineWidth = 7;
    const r = s / 2 - 10;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + 0.25;
      ctx.beginPath();
      ctx.arc(s / 2, s / 2, r, a, a + Math.PI / 2 - 0.5);
      ctx.stroke();
    }
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, r - 20, 0, Math.PI * 2);
    ctx.setLineDash([6, 10]);
    ctx.stroke();
  }));
}
