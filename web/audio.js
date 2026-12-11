// Procedural Web Audio API SFX (zero external assets)

export class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  _tone(freqStart, freqEnd, duration, type = "square", gainPeak = 0.08) {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + duration);
    gain.gain.setValueAtTime(gainPeak, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  shoot() {
    this._tone(680, 190, 0.075, "square", 0.055);
  }

  enemyShoot() {
    this._tone(340, 130, 0.09, "sawtooth", 0.045);
  }

  hit() {
    this._tone(210, 85, 0.06, "triangle", 0.07);
  }

  kill() {
    this._tone(260, 48, 0.22, "sawtooth", 0.1);
    this._tone(520, 120, 0.15, "square", 0.05);
  }

  dash() {
    this._tone(300, 740, 0.1, "sine", 0.06);
  }

  pickup() {
    this._tone(520, 880, 0.14, "sine", 0.08);
  }

  wave() {
    this._tone(330, 660, 0.25, "triangle", 0.09);
  }

  matchOver() {
    this._tone(440, 220, 0.35, "sawtooth", 0.09);
  }
}
