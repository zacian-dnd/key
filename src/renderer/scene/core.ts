import * as THREE from 'three';
import { glowTexture } from './textures';

export type CoreState = 'idle' | 'running' | 'waiting' | 'error' | 'done';

const STATE_COLORS: Record<CoreState, number> = {
  idle: 0x3fd8ff,
  running: 0x7af2ff,
  waiting: 0xffb547,
  error: 0xff4d5e,
  done: 0x6dffb3,
};

function arc(radius: number, tube: number, start: number, length: number, color: THREE.Color, opacity: number): THREE.Mesh {
  const geo = new THREE.TorusGeometry(radius, tube, 6, 96, length);
  geo.rotateZ(start);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
  return new THREE.Mesh(geo, mat);
}

/** The glowing "reactor" that represents an agent (main agent or a subagent). */
export class AgentCore {
  readonly group = new THREE.Group();
  readonly hit: THREE.Mesh;
  private color = new THREE.Color(STATE_COLORS.idle);
  private target = new THREE.Color(STATE_COLORS.idle);
  private inner: THREE.Mesh;
  private shell: THREE.LineSegments;
  private halo: THREE.Sprite;
  private rings: THREE.Group[] = [];
  private mats: (THREE.MeshBasicMaterial | THREE.LineBasicMaterial | THREE.SpriteMaterial)[] = [];
  private energy = 0.4;
  private spin = 0.3;
  private beat = 0;
  state: CoreState = 'idle';

  constructor(readonly scale = 1) {
    const s = scale;
    const innerMat = new THREE.MeshBasicMaterial({ color: this.color.clone(), transparent: true, opacity: 0.95 });
    this.inner = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42 * s, 2), innerMat);
    this.group.add(this.inner);

    const shellMat = new THREE.LineBasicMaterial({ color: this.color.clone(), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending });
    this.shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.95 * s, 1)), shellMat);
    this.group.add(this.shell);

    const haloMat = new THREE.SpriteMaterial({ map: glowTexture(), color: this.color.clone(), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    this.halo = new THREE.Sprite(haloMat);
    this.halo.scale.setScalar(2.6 * s);
    this.group.add(this.halo);

    // Three gimballed rings made of broken arcs, HUD style.
    const ringDefs = [
      { r: 1.45, arcs: [[0, 1.9], [2.2, 1.1], [3.6, 2.2]], tilt: [Math.PI / 2, 0, 0] },
      { r: 1.75, arcs: [[0.4, 0.8], [1.5, 0.3], [2.1, 2.6], [5.0, 0.9]], tilt: [Math.PI / 2.6, 0.5, 0] },
      { r: 2.1, arcs: [[0, 0.5], [0.9, 0.5], [1.8, 0.5], [2.7, 0.5], [3.6, 0.5], [4.5, 0.5], [5.4, 0.5]], tilt: [Math.PI / 1.7, -0.4, 0.3] },
    ];
    ringDefs.forEach((d, i) => {
      const g = new THREE.Group();
      for (const [a, l] of d.arcs) {
        const m = arc(d.r * s, (i === 2 ? 0.012 : 0.022) * s, a, l, this.color, i === 2 ? 0.5 : 0.8);
        this.mats.push(m.material as THREE.MeshBasicMaterial);
        g.add(m);
      }
      g.rotation.set(d.tilt[0], d.tilt[1], d.tilt[2]);
      this.rings.push(g);
      this.group.add(g);
    });
    this.mats.push(innerMat, shellMat, haloMat);

    // Invisible, generous hit target for picking.
    this.hit = new THREE.Mesh(new THREE.SphereGeometry(1.3 * s, 12, 12), new THREE.MeshBasicMaterial({ visible: false }));
    this.group.add(this.hit);
  }

  setState(s: CoreState): void {
    this.state = s;
    this.target.setHex(STATE_COLORS[s]);
  }

  /** Brief flash when the agent emits a tool call or thinks. */
  kick(amount = 0.6): void {
    this.energy = Math.min(1.6, this.energy + amount);
  }

  update(dt: number, t: number): void {
    this.color.lerp(this.target, Math.min(1, dt * 3));
    const busy = this.state === 'running' || this.state === 'waiting';
    const baseEnergy = busy ? 0.75 : 0.35;
    this.energy += (baseEnergy - this.energy) * Math.min(1, dt * 1.8);
    this.spin += ((busy ? 1.6 : 0.35) - this.spin) * Math.min(1, dt * 2);
    this.beat += dt * (busy ? 5 : 1.6);

    const pulse = 1 + Math.sin(this.beat) * 0.06 * (busy ? 1.4 : 1) + this.energy * 0.08;
    this.inner.scale.setScalar(pulse);
    this.halo.scale.setScalar(2.6 * this.scale * (0.85 + this.energy * 0.45));
    this.shell.rotation.y += dt * 0.25 * this.spin;
    this.shell.rotation.x += dt * 0.11 * this.spin;
    this.rings[0].rotation.z += dt * 0.6 * this.spin;
    this.rings[1].rotation.z -= dt * 0.45 * this.spin;
    this.rings[2].rotation.z += dt * 0.25 * this.spin;
    this.rings[1].rotation.x = Math.PI / 2.6 + Math.sin(t * 0.3) * 0.15;

    for (const m of this.mats) m.color.copy(this.color);
    (this.halo.material as THREE.SpriteMaterial).opacity = 0.3 + this.energy * 0.25;
    (this.inner.material as THREE.MeshBasicMaterial).color.copy(this.color).multiplyScalar(0.75 + this.energy * 0.4);
  }
}
