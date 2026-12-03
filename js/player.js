// 오디오 재생: Web Audio 시계 기준으로 정확한 곡 시간을 계산하고, 메트로놈·효과음을 예약한다.
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  class Player {
    constructor() {
      this.ctx = null;
      this.buffer = null;
      this.source = null;
      this.playing = false;
      this.rate = 1;
      this.startCtx = 0;
      this.startSong = 0;
      this.pos = 0;
      this.metroOn = false;
      this.metroNext = 0;
      this.beatProvider = null; // (from, to) => [{t, down}]
      this.onEnded = null;
    }

    ensure() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.musicGain = this.ctx.createGain();
      this.musicGain.connect(this.master);
      this.metroGain = this.ctx.createGain();
      this.metroGain.gain.value = 0.45;
      this.metroGain.connect(this.master);
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.35;
      this.sfxGain.connect(this.master);
    }

    async load(arrayBuffer) {
      this.ensure();
      this.stopSource();
      this.playing = false;
      this.pos = 0;
      this.buffer = await this.ctx.decodeAudioData(arrayBuffer);
      return this.buffer;
    }

    get duration() {
      return this.buffer ? this.buffer.duration : 0;
    }

    latency() {
      const c = this.ctx;
      return c ? (c.outputLatency || 0) + (c.baseLatency || 0) : 0;
    }

    // 지금 스피커에서 들리고 있는 곡 위치(초)
    now() {
      if (!this.playing) return this.pos;
      return this.startSong + (this.ctx.currentTime - this.latency() - this.startCtx) * this.rate;
    }

    // 키 입력 이벤트가 발생한 순간의 곡 위치
    eventSongTime(e) {
      if (!this.playing) return this.pos;
      const age = (performance.now() - e.timeStamp) / 1000;
      return this.now() - Math.max(0, Math.min(age, 0.1)) * this.rate;
    }

    play() {
      if (!this.buffer || this.playing) return;
      this.ensure();
      this.ctx.resume();
      if (this.pos >= this.duration - 0.01) this.pos = 0;
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.value = this.rate;
      src.connect(this.musicGain);
      this.startCtx = this.ctx.currentTime + 0.06;
      this.startSong = this.pos;
      src.start(this.startCtx, this.pos);
      src.onended = () => {
        if (this.source === src) {
          this.source = null;
          this.playing = false;
          this.pos = this.duration;
          if (this.onEnded) this.onEnded();
        }
      };
      this.source = src;
      this.playing = true;
      this.metroNext = this.pos;
    }

    pause() {
      if (!this.playing) return;
      this.pos = Math.min(this.duration, Math.max(0, this.now()));
      this.stopSource();
      this.playing = false;
    }

    stopSource() {
      if (!this.source) return;
      const s = this.source;
      this.source = null;
      s.onended = null;
      try { s.stop(); } catch (e) { /* 이미 정지됨 */ }
    }

    seek(t) {
      const was = this.playing;
      if (was) this.pause();
      this.pos = Math.max(0, Math.min(this.duration, t));
      if (was) this.play();
    }

    setRate(r) {
      const was = this.playing;
      if (was) this.pause();
      this.rate = r;
      if (was) this.play();
    }

    songToCtx(t) {
      return this.startCtx + (t - this.startSong) / this.rate;
    }

    // 매 프레임 호출: 메트로놈 클릭을 조금 앞서 예약
    tick() {
      if (!this.playing || !this.metroOn || !this.beatProvider) return;
      const horizonSong = this.startSong + (this.ctx.currentTime + 0.2 - this.startCtx) * this.rate;
      if (horizonSong <= this.metroNext) return;
      const beats = this.beatProvider(this.metroNext, horizonSong);
      for (const b of beats) {
        const when = this.songToCtx(b.t);
        if (when >= this.ctx.currentTime) this.click(when, b.down);
      }
      this.metroNext = horizonSong;
    }

    click(when, down) {
      const c = this.ctx;
      const o = c.createOscillator();
      const g = c.createGain();
      o.frequency.value = down ? 1760 : 1175;
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
      o.connect(g);
      g.connect(this.metroGain);
      o.start(when);
      o.stop(when + 0.06);
    }

    sfx(kind) {
      if (!this.ctx) return;
      const c = this.ctx;
      const t = c.currentTime;
      const spec = {
        PERFECT: [1568, 'triangle', 0.12],
        GOOD: [1046, 'triangle', 0.1],
        MISS: [140, 'sawtooth', 0.18],
        BREAK: [180, 'sawtooth', 0.15],
        DODGE: [660, 'sine', 0.05],
        shot: [520, 'square', 0.05],
        hit: [880, 'square', 0.07],
      }[kind];
      if (!spec) return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = spec[1];
      o.frequency.setValueAtTime(spec[0], t);
      if (kind === 'MISS' || kind === 'BREAK') o.frequency.exponentialRampToValueAtTime(60, t + spec[2]);
      g.gain.setValueAtTime(0.9, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + spec[2]);
      o.connect(g);
      g.connect(this.sfxGain);
      o.start(t);
      o.stop(t + spec[2] + 0.02);
    }
  }

  RP.Player = Player;
})();
