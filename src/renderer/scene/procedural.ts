// Procedural stand-ins for every 3D asset. Each one can be replaced by a
// Blender model dropped into /models (see models.ts and public/models/README.md).
import * as THREE from 'three';
import { glowTexture } from './textures';

// ---------------------------------------------------------------- textures

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

export type SurfaceKind = 'gas' | 'rocky' | 'lava' | 'ice' | 'desert' | 'ocean';

/** An equirectangular planet surface drawn on a canvas. */
export function planetTexture(kind: SurfaceKind, base: number, seed: number): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const r = rng(seed);
  const col = new THREE.Color(base);
  const css = (k: number, a = 1) => {
    const x = col.clone().multiplyScalar(k);
    return `rgba(${Math.min(255, x.r * 255) | 0},${Math.min(255, x.g * 255) | 0},${Math.min(255, x.b * 255) | 0},${a})`;
  };
  ctx.fillStyle = css(kind === 'lava' ? 0.18 : 0.45);
  ctx.fillRect(0, 0, w, h);
  if (kind === 'gas') {
    for (let y = 0; y < h; y += 2) {
      const k = 0.35 + 0.55 * Math.abs(Math.sin(y * 0.045 + r() * 0.4) * Math.cos(y * 0.013));
      ctx.fillStyle = css(k, 0.9);
      ctx.fillRect(0, y, w, 2 + r() * 3);
    }
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = css(1.1, 0.35);
      ctx.beginPath();
      ctx.ellipse(r() * w, h * 0.3 + r() * h * 0.4, 20 + r() * 30, 8 + r() * 8, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const blobs = kind === 'ocean' ? 40 : 140;
    for (let i = 0; i < blobs; i++) {
      const x = r() * w;
      const y = r() * h;
      const rad = (kind === 'ice' ? 6 : 4) + r() * (kind === 'ocean' ? 40 : 22);
      ctx.fillStyle =
        kind === 'lava' ? `rgba(255,${120 + r() * 100},40,${0.25 + r() * 0.5})` : kind === 'ice' ? css(1.2 + r() * 0.4, 0.5) : css(0.25 + r() * 0.8, 0.55);
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    if (kind === 'lava') {
      ctx.strokeStyle = 'rgba(255,170,60,0.8)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 40; i++) {
        ctx.beginPath();
        let x = r() * w;
        let y = r() * h;
        ctx.moveTo(x, y);
        for (let k = 0; k < 6; k++) ctx.lineTo((x += (r() - 0.5) * 40), (y += (r() - 0.5) * 20));
        ctx.stroke();
      }
    }
    if (kind === 'rocky' || kind === 'desert') {
      for (let i = 0; i < 60; i++) {
        ctx.strokeStyle = css(0.2, 0.6);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(r() * w, r() * h, 2 + r() * 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // polar caps
    if (kind === 'ice' || kind === 'ocean') {
      ctx.fillStyle = 'rgba(235,250,255,0.8)';
      ctx.fillRect(0, 0, w, 14);
      ctx.fillRect(0, h - 14, w, 14);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

// ---------------------------------------------------------------- celestial bodies

export function makeSun(color = 0xffc46b, size = 1.6): THREE.Group {
  const g = new THREE.Group();
  const tex = planetTexture('lava', color, 7);
  const core = new THREE.Mesh(new THREE.SphereGeometry(size, 48, 32), new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff }));
  core.name = 'core';
  g.add(core);
  for (const [scale, op, c] of [
    [5.5, 0.85, color],
    [11, 0.35, 0xff9a3d],
    [20, 0.12, 0x5fe9ff],
  ] as const) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: c, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.scale.setScalar(size * scale);
    g.add(s);
  }
  return g;
}

export function makePlanet(kind: SurfaceKind, color: number, size: number, seed: number, ring = false): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    map: planetTexture(kind, color, seed),
    roughness: 0.85,
    metalness: 0.05,
    emissive: new THREE.Color(color),
    emissiveIntensity: kind === 'lava' ? 0.55 : 0.12,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(size, 40, 28), mat);
  body.name = 'body';
  g.add(body);
  // atmosphere rim
  const atm = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
  atm.scale.setScalar(size * 3.2);
  atm.name = 'atmo';
  g.add(atm);
  if (ring) {
    const rg = new THREE.RingGeometry(size * 1.5, size * 2.4, 96);
    const pos = rg.attributes.position as THREE.BufferAttribute;
    const uv = rg.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i);
      uv.setXY(i, (v.length() - size * 1.5) / (size * 0.9), 0.5);
    }
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 4;
    const ctx = c.getContext('2d')!;
    const r = rng(seed + 3);
    for (let x = 0; x < 256; x++) {
      ctx.fillStyle = `rgba(200,255,230,${(0.15 + r() * 0.5) * Math.sin((x / 256) * Math.PI)})`;
      ctx.fillRect(x, 0, 1, 4);
    }
    const ring3 = new THREE.Mesh(
      rg,
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), color, side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    ring3.rotation.x = -Math.PI / 2.3;
    g.add(ring3);
  }
  return g;
}

// ---------------------------------------------------------------- ships

function hullMat(color = 0x9fb7c4, emissive = 0x0a2a36): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness: 0.75, roughness: 0.35, emissive, emissiveIntensity: 0.6 });
}

function engineGlow(color: number, scale: number): THREE.Sprite {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
  s.scale.setScalar(scale);
  s.name = 'engine';
  return s;
}

/** The crew's mothership. Nose points along +Z. ~4 units long. */
export function makeMothership(accent = 0x5fe9ff): THREE.Group {
  const g = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.7, 3.2, 8, 1), hullMat());
  hull.rotation.x = Math.PI / 2;
  g.add(hull);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.2, 8), hullMat(0xb9cfd9));
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 2.2;
  g.add(nose);
  // command bridge dome
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 1.2, transparent: true, opacity: 0.85, metalness: 0.2, roughness: 0.1 }),
  );
  dome.position.set(0, 0.42, 1.0);
  g.add(dome);
  // wings
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.08, 1.1), hullMat(0x7f97a3));
    wing.position.set(side * 1.3, -0.1, -0.5);
    wing.rotation.y = side * -0.25;
    g.add(wing);
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.4, 10), hullMat(0x8aa3af));
    pod.rotation.x = Math.PI / 2;
    pod.position.set(side * 2.3, -0.1, -0.7);
    g.add(pod);
    const eg = engineGlow(accent, 0.9);
    eg.position.set(side * 2.3, -0.1, -1.5);
    g.add(eg);
    const nav = engineGlow(side < 0 ? 0xff4d5e : 0x6dffb3, 0.35);
    nav.name = 'nav';
    nav.position.set(side * 2.42, -0.05, -0.2);
    g.add(nav);
  }
  // spine fins + main engines
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.8, 1.2), hullMat(0x7f97a3));
  fin.position.set(0, 0.6, -1.0);
  g.add(fin);
  const main = engineGlow(accent, 1.6);
  main.position.set(0, 0, -1.9);
  g.add(main);
  // hangar light strip
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, 1.6), new THREE.MeshBasicMaterial({ color: accent }));
  strip.position.set(0, -0.5, 0.2);
  g.add(strip);
  return g;
}

/** A crew member's mini ship. Nose points along +Z. ~0.6 units long. */
export function makeShuttle(color: number): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.6, 6), hullMat(0xc9dde6, color));
  body.rotation.x = Math.PI / 2;
  g.add(body);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.03, 0.18), hullMat(0x9fb7c4, color));
  wing.position.z = -0.12;
  g.add(wing);
  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), new THREE.MeshBasicMaterial({ color }));
  cockpit.position.set(0, 0.06, 0.05);
  g.add(cockpit);
  const eg = engineGlow(color, 0.55);
  eg.position.z = -0.34;
  g.add(eg);
  return g;
}

// ---------------------------------------------------------------- bridge interior

export function makeChair(command = false, accent = 0x5fe9ff): THREE.Group {
  const g = new THREE.Group();
  const s = command ? 1.25 : 1;
  const mat = hullMat(0x34424b, 0x061820);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.8 * s, 0.14, 0.75 * s), mat);
  seat.position.y = 0.55;
  g.add(seat);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.8 * s, 1.1 * s, 0.14), mat);
  back.position.set(0, 1.12 * s, -0.36 * s);
  back.rotation.x = -0.12;
  g.add(back);
  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.65 * s), mat);
    arm.position.set(side * 0.45 * s, 0.82, 0.02);
    g.add(arm);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 0.22), new THREE.MeshBasicMaterial({ color: accent }));
    pad.position.set(side * 0.45 * s, 0.88, 0.2);
    g.add(pad);
  }
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.16, 0.5, 10), mat);
  post.position.y = 0.25;
  g.add(post);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.82 * s, 0.03, 0.03), new THREE.MeshBasicMaterial({ color: accent }));
  trim.position.set(0, 1.68 * s, -0.43 * s);
  g.add(trim);
  if (command) {
    // side consoles
    for (const side of [-1, 1]) {
      const con = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.4), mat);
      con.position.set(side * 0.85, 1.0, 0.35);
      con.rotation.z = side * 0.25;
      g.add(con);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.3), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
      screen.position.set(side * 0.85, 1.32, 0.42);
      screen.rotation.x = -0.5;
      screen.name = 'screen';
      g.add(screen);
    }
  }
  return g;
}

/** An abstract hologram standing in for an AI model (not a person). */
export function makeHologram(color: number): THREE.Group {
  const g = new THREE.Group();
  const tint = new THREE.Color(color).multiplyScalar(0.55);
  const mat = new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.45, 6, 12), mat);
  body.position.y = 1.05;
  g.add(body);
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.17, 1), mat.clone());
  head.position.y = 1.62;
  head.name = 'head';
  g.add(head);
  const wire = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.24, 0)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
  wire.position.y = 1.62;
  wire.name = 'wire';
  g.add(wire);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.015, 6, 40), mat.clone());
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.72;
  ring.name = 'ring';
  g.add(ring);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: tint, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.scale.setScalar(1.4);
  glow.position.y = 1.25;
  glow.name = 'glow';
  g.add(glow);
  return g;
}

/** The bridge room: floor, curved walls, a wide window to space and an elevated command platform. */
export function makeBridgeRoom(accent = 0x5fe9ff): { room: THREE.Group; commandPos: THREE.Vector3 } {
  const room = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x1b252c, metalness: 0.6, roughness: 0.55 });
  const floor = new THREE.Mesh(new THREE.CircleGeometry(9, 64), metal);
  floor.rotation.x = -Math.PI / 2;
  room.add(floor);
  const grid = new THREE.PolarGridHelper(9, 16, 6, 64, 0x1d5a6a, 0x123842);
  grid.position.y = 0.01;
  room.add(grid);
  // curved wall behind the command platform (back half), open window in front
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 5.5, 64, 1, true, Math.PI * 0.55, Math.PI * 0.9), new THREE.MeshStandardMaterial({ color: 0x141d23, metalness: 0.5, roughness: 0.6, side: THREE.BackSide }));
  wall.position.y = 2.75;
  room.add(wall);
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * 0.6 + (i / 8) * Math.PI * 0.8;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.12, 5.5, 0.3), metal);
    rib.position.set(Math.sin(a) * 8.85, 2.75, Math.cos(a) * 8.85);
    rib.lookAt(0, 2.75, 0);
    room.add(rib);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 3.2, 0.05), new THREE.MeshBasicMaterial({ color: accent }));
    lamp.position.set(Math.sin(a) * 8.7, 2.9, Math.cos(a) * 8.7);
    room.add(lamp);
  }
  // window frame across the front
  const frame = new THREE.Mesh(new THREE.TorusGeometry(9, 0.08, 6, 64, Math.PI * 1.1), new THREE.MeshBasicMaterial({ color: accent }));
  frame.rotation.x = Math.PI / 2;
  frame.rotation.z = -Math.PI * 0.05;
  frame.position.y = 5.3;
  room.add(frame);
  const sill = frame.clone();
  sill.position.y = 0.6;
  room.add(sill);
  // ceiling ring
  const ceil = new THREE.Mesh(new THREE.RingGeometry(3, 9, 64), new THREE.MeshStandardMaterial({ color: 0x10181d, side: THREE.DoubleSide, metalness: 0.4, roughness: 0.7 }));
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = 5.5;
  room.add(ceil);
  // elevated command platform at the back
  const commandPos = new THREE.Vector3(0, 1.1, -4.6);
  const plat = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.3, 1.1, 40), metal);
  plat.position.set(0, 0.55, -4.6);
  room.add(plat);
  const platRing = new THREE.Mesh(new THREE.TorusGeometry(2.12, 0.03, 6, 64), new THREE.MeshBasicMaterial({ color: accent }));
  platRing.rotation.x = Math.PI / 2;
  platRing.position.set(0, 1.11, -4.6);
  room.add(platRing);
  for (let i = 0; i < 3; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.36, 0.5), metal);
    step.position.set(0, 0.18 + i * 0.36, -2.25 - i * 0.45);
    room.add(step);
  }
  // central holo-table
  const table = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.6, 32), metal);
  table.position.set(0, 0.3, -1.2);
  room.add(table);
  const tableTop = new THREE.Mesh(new THREE.CircleGeometry(0.66, 40), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.25 }));
  tableTop.rotation.x = -Math.PI / 2;
  tableTop.position.set(0, 0.61, -1.2);
  room.add(tableTop);
  return { room, commandPos };
}

export const PROVIDER_COLORS: Record<string, number> = {
  anthropic: 0xffb27a,
  'claude-plan': 0xffc68f,
  openai: 0x6dffb3,
  chatgpt: 0x7dffc8,
  deepseek: 0x7aa2ff,
  local: 0xd59cff,
};
