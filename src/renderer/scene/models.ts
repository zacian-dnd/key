import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Optional Blender models. Drop a .glb with one of these names into
 * src/renderer/public/models/ and it replaces the procedural stand-in.
 * See public/models/README.md for orientation and scale.
 */
export const MODEL_SLOTS = ['mothership', 'shuttle', 'bridge', 'seat-command', 'seat', 'hologram', 'sun', 'planet'] as const;
export type ModelSlot = (typeof MODEL_SLOTS)[number];

const cache = new Map<ModelSlot, THREE.Object3D | null>();
let loaded = false;

async function exists(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'GET' });
    return r.ok;
  } catch {
    return false;
  }
}

/** Load whatever models are present. Missing ones simply stay procedural. */
export async function loadModels(): Promise<string[]> {
  if (loaded) return [...cache.entries()].filter(([, v]) => v).map(([k]) => k);
  loaded = true;
  const loader = new GLTFLoader();
  const found: string[] = [];
  await Promise.all(
    MODEL_SLOTS.map(async (slot) => {
      const url = `./models/${slot}.glb`;
      if (!(await exists(url))) {
        cache.set(slot, null);
        return;
      }
      try {
        const gltf = await loader.loadAsync(url);
        cache.set(slot, gltf.scene);
        found.push(slot);
      } catch (e) {
        console.warn(`Could not load ${url}:`, e);
        cache.set(slot, null);
      }
    }),
  );
  return found;
}

/**
 * A fresh copy of a loaded model scaled so its largest dimension equals `size`
 * and centred on its base, or null when no model was provided.
 */
export function modelInstance(slot: ModelSlot, size: number): THREE.Object3D | null {
  const src = cache.get(slot);
  if (!src) return null;
  const obj = src.clone(true);
  const box = new THREE.Box3().setFromObject(obj);
  const dims = box.getSize(new THREE.Vector3());
  const s = size / Math.max(dims.x, dims.y, dims.z, 1e-6);
  obj.scale.setScalar(s);
  const center = box.getCenter(new THREE.Vector3()).multiplyScalar(s);
  obj.position.sub(center);
  const wrap = new THREE.Group();
  wrap.add(obj);
  return wrap;
}

/** Use the Blender model for `slot` if there is one, otherwise the procedural fallback. */
export function modelOr(slot: ModelSlot, size: number, fallback: () => THREE.Object3D): THREE.Object3D {
  return modelInstance(slot, size) ?? fallback();
}
