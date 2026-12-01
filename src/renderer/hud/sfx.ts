/** Quiet synthesized UI blips — no audio files needed. */
export class Sfx {
  enabled = true;
  private ctx: AudioContext | null = null;
  private last = 0;

  private ac(): AudioContext | null {
    if (!this.enabled) return null;
    try {
      this.ctx ??= new AudioContext();
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return this.ctx;
    } catch {
      return null;
    }
  }

  private tone(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.035, slide = 0): void {
    const ctx = this.ac();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  tick(): void {
    const now = performance.now();
    if (now - this.last < 60) return; // don't machine-gun
    this.last = now;
    this.tone(1400 + Math.random() * 400, 0.05, 'triangle', 0.02);
  }
  engage(): void {
    this.tone(520, 0.18, 'sine', 0.05, 1.8);
    setTimeout(() => this.tone(880, 0.22, 'sine', 0.04, 1.3), 90);
  }
  write(): void {
    this.tone(660, 0.09, 'square', 0.015, 0.8);
  }
  alert(): void {
    this.tone(880, 0.12, 'sawtooth', 0.025);
    setTimeout(() => this.tone(660, 0.16, 'sawtooth', 0.025), 140);
  }
  done(): void {
    [523, 659, 784].forEach((f, i) => setTimeout(() => this.tone(f, 0.25, 'sine', 0.04), i * 110));
  }
  error(): void {
    this.tone(220, 0.3, 'sawtooth', 0.03, 0.6);
  }
}
