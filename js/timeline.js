// 타임라인 편집기: 파형·타격 표시, 박자 격자, 근거리/원거리 레인에 노트 배치
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  const GUTTER = 64;
  const ROWS = [
    { id: 'ruler', h: 22, label: '' },
    { id: 'wave', h: 58, label: '파형' },
    { id: 'onset', h: 36, label: '타격' },
    { id: 'melee', h: 44, label: '근접 공격' },
    { id: 'ranged', h: 44, label: '투사체' },
  ];
  const ONSET_COLORS = { low: '#ff8a65', mid: '#ffe066', high: '#66d9e8' };
  const RESULT_COLORS = { PERFECT: '#ffe066', GOOD: '#8ce99a', MISS: '#ff6b6b', BREAK: '#ff922b', DODGE: '#adb5bd' };
  const RESULT_SHORT = { PERFECT: 'P', GOOD: 'G', MISS: 'M', BREAK: 'B', DODGE: '회' };

  function roundRect(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  RP.roundRect = roundRect;

  // 노트 모양 그리기 (타임라인과 게임 리듬 레인에서 공용)
  RP.drawNoteShape = function (g, n, x0, x1, cy, o) {
    o = o || {};
    const T = RP.NOTE_TYPES[n.type];
    const col = T.color;
    const s = o.scale || 1;
    g.save();
    g.globalAlpha = o.alpha == null ? 1 : o.alpha;
    if (T.hasLen) {
      const hh = (n.type === 'roll' ? 8 : 6.5) * s;
      const w = Math.max(2, x1 - x0);
      roundRect(g, x0, cy - hh, w, hh * 2, hh);
      g.fillStyle = col + '99';
      g.fill();
      if (n.type === 'roll') {
        g.save();
        roundRect(g, x0, cy - hh, w, hh * 2, hh);
        g.clip();
        g.strokeStyle = 'rgba(0,0,0,0.35)';
        g.lineWidth = 2 * s;
        for (let x = x0 - hh * 2; x < x0 + w; x += 9 * s) {
          g.beginPath();
          g.moveTo(x, cy + hh);
          g.lineTo(x + hh * 2, cy - hh);
          g.stroke();
        }
        g.restore();
      }
      g.fillStyle = col;
      g.fillRect(x0 + w - 3 * s, cy - hh, 3 * s, hh * 2);
    }
    g.beginPath();
    if (n.type === 'double') {
      g.arc(x0, cy, 12 * s, 0, Math.PI * 2);
    } else if (n.type === 'special') {
      const r = 11 * s;
      g.moveTo(x0, cy - r);
      g.lineTo(x0 + r, cy);
      g.lineTo(x0, cy + r);
      g.lineTo(x0 - r, cy);
      g.closePath();
    } else {
      g.arc(x0, cy, 8.5 * s, 0, Math.PI * 2);
    }
    g.fillStyle = col;
    g.fill();
    g.lineWidth = o.selected ? 2.5 : 1.2;
    g.strokeStyle = o.selected ? '#ffffff' : 'rgba(0,0,0,0.6)';
    g.stroke();
    if (n.type === 'double') {
      g.beginPath();
      g.arc(x0, cy, 6.5 * s, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(0,0,0,0.45)';
      g.lineWidth = 2 * s;
      g.stroke();
    }
    if (n.type === 'special') {
      g.fillStyle = '#1a1030';
      g.font = `bold ${Math.round(10 * s)}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(n.key, x0, cy + 0.5);
    }
    g.restore();
  };

  class Timeline {
    constructor(canvas, app) {
      this.c = canvas;
      this.g = canvas.getContext('2d');
      this.app = app;
      this.pps = 140; // 초당 픽셀
      this.scroll = -0.3; // 왼쪽 끝 시각
      this.manualUntil = 0;
      this.hover = null;
      this.drag = null;
      this.rows = {};
      let y = 0;
      for (const r of ROWS) {
        this.rows[r.id] = { y, h: r.h, label: r.label };
        y += r.h;
      }
      this.contentH = y;
      this.resize();
      window.addEventListener('resize', () => this.resize());
      canvas.addEventListener('mousedown', (e) => this.onDown(e));
      window.addEventListener('mousemove', (e) => this.onMove(e));
      window.addEventListener('mouseup', () => this.onUp());
      canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      canvas.addEventListener('contextmenu', (e) => this.onContext(e));
      canvas.addEventListener('mouseleave', () => { if (!this.drag) this.hover = null; });
    }

    resize() {
      const r = this.c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = r.width;
      this.h = r.height;
      this.c.width = Math.max(1, Math.round(r.width * dpr));
      this.c.height = Math.max(1, Math.round(r.height * dpr));
      this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    get viewSec() {
      return (this.w - GUTTER) / this.pps;
    }
    tx(t) {
      return GUTTER + (t - this.scroll) * this.pps;
    }
    xt(x) {
      return this.scroll + (x - GUTTER) / this.pps;
    }
    rowAt(y) {
      for (const id in this.rows) {
        const r = this.rows[id];
        if (y >= r.y && y < r.y + r.h) return id;
      }
      return null;
    }
    local(e) {
      const r = this.c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    snapBeat(t) {
      const p = this.app.project;
      const s = p.settings.snap;
      return Math.round(p.timeToBeat(t) * s) / s;
    }
    ensureVisible(t) {
      const x = this.tx(t);
      if (x < GUTTER + 20 || x > this.w - 40) this.scroll = t - this.viewSec * 0.3;
    }

    hitNote(x, lane) {
      const p = this.app.project;
      let found = null;
      for (const n of p.notes) {
        if (n.attack !== lane) continue;
        const x0 = this.tx(p.beatToTime(n.beat));
        const hasLen = RP.NOTE_TYPES[n.type].hasLen;
        const x1 = hasLen ? this.tx(p.beatToTime(n.beat + n.len)) : x0;
        if (hasLen && x1 - x0 > 14 && Math.abs(x - x1) <= 6) return { note: n, part: 'end' };
        if (x >= x0 - 11 && x <= Math.max(x0 + 11, x1)) found = { note: n, part: 'body' };
      }
      return found;
    }

    onDown(e) {
      if (e.button !== 0) return;
      const app = this.app;
      const p = app.project;
      if (!app.hasSong()) return;
      const { x, y } = this.local(e);
      if (x < GUTTER) return;
      const row = this.rowAt(y);
      const t = this.xt(x);
      e.preventDefault();
      if (row === 'ruler' || row === 'wave' || row === 'onset') {
        if (e.shiftKey) {
          this.drag = { mode: 'loop', t0: Math.max(0, t) };
          app.setLoop(null);
        } else {
          this.drag = { mode: 'seek' };
          app.seek(Math.max(0, t));
        }
        return;
      }
      if (row !== 'melee' && row !== 'ranged') return;
      const hit = this.hitNote(x, row);
      if (hit) {
        app.select(hit.note.id);
        this.drag = {
          mode: hit.part === 'end' ? 'resize' : 'move',
          id: hit.note.id,
          before: p.snapshotNotes(),
          grab: p.timeToBeat(t) - hit.note.beat,
          changed: false,
        };
      } else {
        const before = p.snapshotNotes();
        const n = p.addNote({ type: app.tool, attack: row, beat: this.snapBeat(t), key: app.specialKey || 'L' });
        p.pushUndo(before);
        app.select(n.id);
        if (RP.NOTE_TYPES[n.type].hasLen) this.drag = { mode: 'resize', id: n.id, before: null, changed: false };
      }
    }

    onMove(e) {
      const { x, y } = this.local(e);
      const p = this.app.project;
      const d = this.drag;
      if (d) {
        const t = this.xt(x);
        const s = p.settings.snap;
        if (d.mode === 'seek') this.app.seek(Math.max(0, t));
        else if (d.mode === 'loop') this.app.setLoop(Math.min(d.t0, t), Math.max(d.t0, t));
        else if (d.mode === 'move') {
          const n = p.getNote(d.id);
          if (!n) return;
          const nb = Math.round((p.timeToBeat(t) - d.grab) * s) / s;
          const row = this.rowAt(y);
          let ch = false;
          if (nb !== n.beat) { n.beat = nb; ch = true; }
          if ((row === 'melee' || row === 'ranged') && row !== n.attack) { n.attack = row; ch = true; }
          if (ch) { d.changed = true; n.auto = false; p.sortNotes(); p.changed('notes'); }
        } else if (d.mode === 'resize') {
          const n = p.getNote(d.id);
          if (!n) return;
          const eb = Math.round(p.timeToBeat(t) * s) / s;
          const len = Math.max(1 / s, eb - n.beat);
          if (len !== n.len) { n.len = len; n.auto = false; d.changed = true; p.changed('notes'); }
        }
        return;
      }
      const inside = x >= GUTTER && x <= this.w && y >= 0 && y <= this.h;
      const row = inside ? this.rowAt(y) : null;
      if (row === 'melee' || row === 'ranged') {
        const hit = this.hitNote(x, row);
        this.hover = { row, x, hit, beat: this.snapBeat(this.xt(x)) };
        this.c.style.cursor = hit ? (hit.part === 'end' ? 'ew-resize' : 'grab') : 'crosshair';
      } else {
        this.hover = null;
        this.c.style.cursor = row ? 'text' : 'default';
      }
    }

    onUp() {
      const d = this.drag;
      if (!d) return;
      if ((d.mode === 'move' || d.mode === 'resize') && d.before && d.changed) this.app.project.pushUndo(d.before);
      this.drag = null;
    }

    onWheel(e) {
      e.preventDefault();
      const { x } = this.local(e);
      if (e.ctrlKey || e.metaKey) {
        const t = this.xt(Math.max(GUTTER, x));
        const f = Math.exp(-e.deltaY * 0.0015);
        this.pps = Math.max(15, Math.min(3000, this.pps * f));
        this.scroll = t - (Math.max(GUTTER, x) - GUTTER) / this.pps;
      } else {
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.scroll += d / this.pps;
      }
      this.manualUntil = performance.now() + 1500;
    }

    onContext(e) {
      e.preventDefault();
      const { x, y } = this.local(e);
      const row = this.rowAt(y);
      if (row !== 'melee' && row !== 'ranged') return;
      const hit = this.hitNote(x, row);
      if (hit) this.app.deleteNote(hit.note.id);
    }

    draw(now) {
      const g = this.g;
      const w = this.w;
      const h = this.h;
      const app = this.app;
      const p = app.project;
      const an = app.analysis;
      g.fillStyle = '#0d1016';
      g.fillRect(0, 0, w, h);
      if (!app.hasSong()) {
        g.fillStyle = '#5c6378';
        g.font = '13px sans-serif';
        g.textAlign = 'center';
        g.fillText('음악을 불러오면 여기에 타임라인이 나타나요', w / 2, h / 2);
        return;
      }
      if (app.player.playing && performance.now() > this.manualUntil) {
        const x = this.tx(now);
        if (x > w - 60 || x < GUTTER) this.scroll = now - this.viewSec * 0.15;
      }
      const t0 = this.scroll;
      const t1 = this.xt(w);
      const R = this.rows;

      // 레인 배경
      for (const r of ROWS) {
        const row = R[r.id];
        g.fillStyle = r.id === 'ruler' ? '#151925' : r.id === 'melee' || r.id === 'ranged' ? '#141824' : '#10131b';
        g.fillRect(GUTTER, row.y, w - GUTTER, row.h);
        g.fillStyle = '#232838';
        g.fillRect(GUTTER, row.y + row.h - 1, w - GUTTER, 1);
      }
      // 곡 범위 밖 어둡게
      const xs = this.tx(0);
      const xe = this.tx(app.player.duration);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      if (xs > GUTTER) g.fillRect(GUTTER, 0, xs - GUTTER, this.contentH);
      if (xe < w) g.fillRect(Math.max(GUTTER, xe), 0, w - Math.max(GUTTER, xe), this.contentH);

      // 구간 반복
      if (app.loop) {
        const a = this.tx(app.loop.a);
        const b = this.tx(app.loop.b);
        g.fillStyle = 'rgba(94,200,255,0.10)';
        g.fillRect(a, 0, b - a, this.contentH);
        g.fillStyle = 'rgba(94,200,255,0.8)';
        g.fillRect(a, 0, 1.5, this.contentH);
        g.fillRect(b - 1.5, 0, 1.5, this.contentH);
      }

      // 박자 격자
      const spb = p.spb;
      const snap = p.settings.snap;
      const beatPx = spb * this.pps;
      const gridTop = R.wave.y;
      const gridBot = this.contentH;
      const b0 = Math.floor(p.timeToBeat(t0)) - 1;
      const b1 = Math.ceil(p.timeToBeat(t1)) + 1;
      if (snap > 1 && (beatPx / snap) >= 7) {
        g.fillStyle = 'rgba(255,255,255,0.045)';
        for (let b = b0; b <= b1; b++) {
          for (let k = 1; k < snap; k++) {
            const x = this.tx(p.beatToTime(b + k / snap));
            if (x >= GUTTER) g.fillRect(x, R.melee.y, 1, gridBot - R.melee.y);
          }
        }
      }
      g.font = '11px sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      const bpb = p.grid.beatsPerBar;
      const barPx = beatPx * bpb;
      const labelEvery = barPx < 28 ? Math.ceil(28 / barPx) : 1;
      for (let b = b0; b <= b1; b++) {
        const x = this.tx(p.beatToTime(b));
        if (x < GUTTER) continue;
        const down = p.isDownbeat(b);
        if (!down && beatPx < 5) continue;
        g.fillStyle = down ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.11)';
        g.fillRect(x, gridTop, 1, gridBot - gridTop);
        g.fillRect(x, R.ruler.h - (down ? 10 : 5), 1, down ? 10 : 5);
        if (down) {
          const bar = p.barBeat(b).bar;
          if ((bar - 1) % labelEvery === 0) {
            g.fillStyle = '#9aa3b8';
            g.fillText(String(bar), x + 3, 8);
          }
        }
      }

      // 파형 + 에너지
      if (an) {
        const r = R.wave;
        const mid = r.y + r.h / 2;
        const amp = (r.h / 2 - 3) / an.peakNorm;
        g.fillStyle = '#3d6e8f';
        const blocksPerSec = an.sampleRate / an.peakBlock;
        for (let x = GUTTER; x < w; x++) {
          const ta = this.xt(x);
          if (ta < 0 || ta > an.duration) continue;
          const i0 = Math.floor(ta * blocksPerSec);
          const i1 = Math.max(i0 + 1, Math.floor(this.xt(x + 1) * blocksPerSec));
          let m = 0;
          for (let i = i0; i < i1 && i < an.peaks.length; i++) if (an.peaks[i] > m) m = an.peaks[i];
          const hh = m * amp;
          if (hh > 0.3) g.fillRect(x, mid - hh, 1, hh * 2);
        }
        g.strokeStyle = 'rgba(255,169,77,0.75)';
        g.lineWidth = 1.2;
        g.beginPath();
        let started = false;
        for (let x = GUTTER; x < w; x += 2) {
          const ta = this.xt(x);
          if (ta < 0 || ta > an.duration) continue;
          const v = an.energy[Math.min(an.energy.length - 1, Math.round(ta * an.energyRate))] || 0;
          const yy = r.y + r.h - 2 - v * (r.h - 6);
          if (!started) { g.moveTo(x, yy); started = true; } else g.lineTo(x, yy);
        }
        g.stroke();

        // 대역별 타격
        const o = R.onset;
        const sub = o.h / 3;
        const lanes = ['high', 'mid', 'low'];
        lanes.forEach((k, li) => {
          const list = an.onsets[k];
          let lo = 0;
          let hi = list.length;
          while (lo < hi) {
            const m = (lo + hi) >> 1;
            if (list[m].t < t0) lo = m + 1; else hi = m;
          }
          g.fillStyle = ONSET_COLORS[k];
          for (let i = lo; i < list.length && list[i].t <= t1; i++) {
            const x = this.tx(list[i].t);
            g.globalAlpha = 0.25 + 0.75 * list[i].s;
            const hh = (sub - 4) * (0.4 + 0.6 * list[i].s);
            g.fillRect(x - 1, o.y + li * sub + (sub - hh) / 2, 2, hh);
          }
          g.globalAlpha = 1;
        });
      }

      // 노트
      const selId = app.selectedId;
      const results = app.game ? app.game.results : null;
      for (const n of p.notes) {
        const ta = p.beatToTime(n.beat);
        const te = p.beatToTime(p.noteEndBeat(n));
        if (te < t0 - 0.5 || ta > t1 + 0.5) continue;
        const row = R[n.attack];
        const cy = row.y + row.h / 2;
        const x0 = this.tx(ta);
        if (app.warnIds && app.warnIds.has(n.id)) {
          g.beginPath();
          g.arc(x0, cy, 16, 0, Math.PI * 2);
          g.fillStyle = 'rgba(255,169,77,0.18)';
          g.fill();
          g.strokeStyle = '#ffa94d';
          g.lineWidth = 1.5;
          g.stroke();
        }
        RP.drawNoteShape(g, n, x0, this.tx(te), cy, { selected: n.id === selId });
        if (app.warnIds && app.warnIds.has(n.id)) {
          g.fillStyle = '#ffa94d';
          g.font = 'bold 11px sans-serif';
          g.textAlign = 'left';
          g.fillText('⚠', x0 + 9, row.y + 9);
        }
        const res = results && results.get(n.id);
        if (res) {
          g.fillStyle = RESULT_COLORS[res];
          g.font = 'bold 10px sans-serif';
          g.textAlign = 'center';
          g.fillText(RESULT_SHORT[res], x0, row.y + 7);
        }
      }

      // 마우스 미리보기
      const hv = this.hover;
      if (hv && !hv.hit && !this.drag) {
        const row = R[hv.row];
        const x = this.tx(p.beatToTime(hv.beat));
        RP.drawNoteShape(g, { type: app.tool, len: 1, key: app.specialKey || 'L' }, x, this.tx(p.beatToTime(hv.beat + 1)), row.y + row.h / 2, { alpha: 0.35 });
        g.fillStyle = '#c9d1e3';
        g.font = '11px sans-serif';
        g.textAlign = 'left';
        g.fillText(p.formatBeat(hv.beat), x + 14, row.y + 9);
      }

      // 재생 위치
      const px = this.tx(now);
      if (px >= GUTTER && px <= w) {
        g.fillStyle = '#ff4d6d';
        g.fillRect(px - 1, 0, 2, this.contentH);
        g.beginPath();
        g.moveTo(px - 6, 0);
        g.lineTo(px + 6, 0);
        g.lineTo(px, 8);
        g.closePath();
        g.fill();
      }

      // 왼쪽 라벨
      g.fillStyle = '#151925';
      g.fillRect(0, 0, GUTTER, h);
      g.fillStyle = '#232838';
      g.fillRect(GUTTER - 1, 0, 1, h);
      g.font = '12px sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      for (const r of ROWS) {
        const row = R[r.id];
        if (!r.label) continue;
        g.fillStyle = r.id === 'melee' ? '#ffb4a2' : r.id === 'ranged' ? '#a5d8ff' : '#7d869c';
        g.fillText(r.label, 8, row.y + row.h / 2);
      }
      g.font = '9px sans-serif';
      const sub = R.onset.h / 3;
      ['고', '중', '저'].forEach((s, i) => {
        g.fillStyle = ONSET_COLORS[['high', 'mid', 'low'][i]];
        g.fillText(s, 44, R.onset.y + sub * i + sub / 2);
      });
    }
  }

  RP.Timeline = Timeline;
})();
