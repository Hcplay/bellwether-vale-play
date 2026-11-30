export class Sound {
  constructor() {
    this.clips = new Map();
    this.loops = new Map();
    this.boot = 0;
    this.music = true;
    this.effects = true;
  }

  unlock() {
    if (!globalThis.AudioContext) return;
    this.context ??= new AudioContext();
    this.context.resume().catch(() => {});
  }

  async decode(name, raw) {
    if (!this.context) return;
    const copy = raw.slice();
    const buffer = await this.context.decodeAudioData(copy.buffer);
    this.clips.set(name, buffer);
  }

  loop(name, gain, pan = 0) {
    const audio = this.context;
    let loop = this.loops.get(name);
    if (!loop && gain > 0 && this.clips.has(name)) {
      const source = audio.createBufferSource();
      source.buffer = this.clips.get(name);
      source.loop = true;
      const volume = audio.createGain();
      const stereo = audio.createStereoPanner();
      volume.gain.value = 0;
      source.connect(volume).connect(stereo).connect(audio.destination);
      source.start();
      loop = { volume, stereo, gain: 0, pan: 0 };
      this.loops.set(name, loop);
    }
    if (!loop) return;
    if (Math.abs(loop.gain - gain) > .005) {
      loop.volume.gain.setTargetAtTime(gain, audio.currentTime, .16);
      loop.gain = gain;
    }
    if (Math.abs(loop.pan - pan) > .02) {
      loop.stereo.pan.setTargetAtTime(pan, audio.currentTime, .10);
      loop.pan = pan;
    }
  }

  ambience(hud, active) {
    if (!this.context) return;
    const vale = hud[12] >= 7 && hud[12] <= 14;
    const score = active && this.music ? .91 - hud[29] * .16 : 0;
    const fx = active && this.effects ? 1 : 0;
    this.loop("score_vale", vale ? score : 0);
    this.loop("score_citadel", vale ? 0 : score);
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
    if (!this.context || !this.effects) return;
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
