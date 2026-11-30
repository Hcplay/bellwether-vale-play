export class Sound {
  constructor() {
    this.clips = new Map();
    this.fallbackScores = new Map();
    this.loops = new Map();
    this.boot = 0;
    this.music = true;
    this.effects = true;
  }

  unlock() {
    const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (Audio) {
      try {
        if (!this.context) {
          const audio = this.context = new Audio();
          audio.addEventListener("statechange", () => this.onStateChange?.());
        }
        const audio = this.context;
        if (audio.state !== "running") {
          audio.resume().catch(() => this.onStateChange?.());
          // A short silent buffer unlocks Web Audio on browsers that need playback
          // to start directly inside the tap handler.
          const prime = audio.createBufferSource();
          prime.buffer = audio.createBuffer(1, 1, audio.sampleRate);
          prime.connect(audio.destination);
          prime.start();
        }
      } catch {
        this.onStateChange?.();
      }
    }
    for (const entry of this.fallbackScores.values()) {
      if (entry.active) this.playFallback(entry);
    }
  }

  needsGesture() {
    if (!this.music && !this.effects) return false;
    return Boolean((this.context && this.context.state !== "running") ||
      [...this.fallbackScores.values()].some(entry => entry.active && entry.blocked));
  }

  async decode(name, raw) {
    if (this.context) {
      try {
        const buffer = await this.context.decodeAudioData(raw.slice().buffer);
        this.clips.set(name, buffer);
        return;
      } catch {
        // Use the browser media player if Web Audio rejects a chapter MP3.
      }
    }
    if (name.startsWith("score_")) {
      const player = new Audio(URL.createObjectURL(new Blob([raw], {type: "audio/mpeg"})));
      player.loop = true;
      player.preload = "auto";
      this.fallbackScores.set(name, { player, active:false, blocked:false, pending:false });
    }
  }

  playFallback(entry) {
    if (entry.pending || !entry.player.paused) return;
    entry.pending = true;
    entry.player.play().then(() => {
      entry.blocked = false;
      if (!entry.active) entry.player.pause();
    }, error => {
      entry.blocked = error.name === "NotAllowedError";
    }).finally(() => {
      entry.pending = false;
      this.onStateChange?.();
    });
  }

  updateScore(name, gain) {
    const entry = this.fallbackScores.get(name);
    if (!entry) {
      this.loop(name, gain);
      return;
    }
    const active = gain > 0;
    entry.player.volume = Math.min(1, Math.max(0, gain));
    if (entry.active === active) return;
    entry.active = active;
    if (active) this.playFallback(entry);
    else {
      entry.player.pause();
      entry.blocked = false;
    }
  }

  loop(name, gain, pan = 0) {
    const audio = this.context;
    if (!audio) return;
    let loop = this.loops.get(name);
    if (!loop && gain > 0 && this.clips.has(name)) {
      const source = audio.createBufferSource();
      source.buffer = this.clips.get(name);
      source.loop = true;
      const volume = audio.createGain();
      const stereo = audio.createStereoPanner?.();
      volume.gain.value = 0;
      source.connect(volume);
      if (stereo) volume.connect(stereo).connect(audio.destination);
      else volume.connect(audio.destination);
      source.start();
      loop = { volume, stereo, gain: 0, pan: 0 };
      this.loops.set(name, loop);
    }
    if (!loop) return;
    if (Math.abs(loop.gain - gain) > .005) {
      loop.volume.gain.setTargetAtTime(gain, audio.currentTime, .16);
      loop.gain = gain;
    }
    if (loop.stereo && Math.abs(loop.pan - pan) > .02) {
      loop.stereo.pan.setTargetAtTime(pan, audio.currentTime, .10);
      loop.pan = pan;
    }
  }

  ambience(hud, active) {
    const vale = hud[12] >= 7 && hud[12] <= 14;
    const score = active && this.music ? .91 - hud[29] * .16 : 0;
    const fx = active && this.effects ? 1 : 0;
    this.updateScore("score_vale", vale ? score : 0);
    this.updateScore("score_citadel", vale ? 0 : score);
    this.loop("vale_wind", fx * .19);
    this.loop("vale_fire", fx * hud[30] * .72, hud[31]);
    this.loop("vale_drips", fx * hud[32] * .78, hud[33]);
  }

  note(hz, length, gain, type = "triangle", end = hz / 2) {
    const audio = this.context;
    const time = audio.currentTime;
    const source = audio.createOscillator();
    const level = audio.createGain();
    source.type = type;
    source.frequency.setValueAtTime(hz, time);
    source.frequency.exponentialRampToValueAtTime(end, time + length);
    level.gain.setValueAtTime(.0001, time);
    level.gain.exponentialRampToValueAtTime(gain, time + .012);
    level.gain.exponentialRampToValueAtTime(.0001, time + length);
    source.connect(level).connect(audio.destination);
    source.start(time);
    source.stop(time + length);
  }

  play(name, gain, pitch = 1) {
    const audio = this.context;
    const clip = this.clips.get(name);
    if (!clip) return;
    const source = audio.createBufferSource();
    const volume = audio.createGain();
    source.buffer = clip;
    source.playbackRate.value = pitch;
    volume.gain.value = gain;
    source.connect(volume).connect(audio.destination);
    source.start();
  }

  events(flags) {
    if (this.context?.state !== "running" || !this.effects) return;
    const maps = {2:"vale_clank", 12:"vale_bell_1", 13:"vale_bell_2", 14:"vale_bell_3",
      15:"vale_clank", 16:"vale_clank", 17:"vale_gate"};
    const steps = {5:["earth",6], 6:["stone",6], 18:["stone",6], 19:["water",2], 21:["wood",3]};
    const notes = {0:[185,.13,.11], 1:[92,.16,.16], 3:[80,.22,.20], 4:[138,.30,.16],
      7:[80,.10,.11], 8:[330,.28,.10,"sine",630], 9:[420,.45,.11,"sine",660],
      10:[280,.32,.13,"sawtooth",490], 11:[140,.10,.06], 20:[520,.36,.11,"sine",790]};
    for (let bit = 0; bit <= 21; bit++) {
      if (!(flags & (1 << bit))) continue;
      if (maps[bit]) this.play(maps[bit], .72, bit === 15 ? 1.09 : 1);
      else if (steps[bit]) {
        const [surface, count] = steps[bit];
        this.play(`boots/${surface}_${1 + (this.boot++ % count)}`, bit === 6 ? .22 : .43,
          bit === 6 ? .88 : .98 + Math.random() * .06);
      } else if (notes[bit]) this.note(...notes[bit]);
    }
  }
}
