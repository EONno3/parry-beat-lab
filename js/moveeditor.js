// 패턴 편집기: 선택한 패턴 하나를 짧은 박 격자 위에서 편집한다.
//  0박 = 패턴 시작점(정렬 박). 0박 왼쪽 회색 구간은 선딜이 시작되는 곳.
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  const GUTTER = 64;
  const RULER = 24;
  const FOOT = 20;

  class MoveEditor {
    constructor(canvas, app) {
      this.c = canvas;
      this.g = canvas.getContext('2d');
      this.app = app;
      this.drag = null;
      this.hover = null;
      this.resize();
      window.addEventListener('resize', () => this.resize());
      canvas.addEventListener('mousedown', (e) => this.onDown(e));
      window.addEventListener('mousemove', (e) => this.onMove(e));
      window.addEventListener('mouseup', () => this.onUp());
      canvas.addEventListener('mouseleave', () => { this.hover = null; });
      canvas.addEventListener('contextmenu', (e) => this.onContext(e));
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

    get move() {
      return this.app.project.getMove(this.app.selectedMoveId);
    }

    // 보이는 박 범위: 선딜 구간(-) ~ 패턴 길이 + 여유
    range() {
      const p = this.app.project;
      const m = p.monster;
      const bpb = p.grid.beatsPerBar;
      const mv = this.move;
      const maxLead = Math.max(m.meleeWindupBeats, m.castBeats + m.travelBeats, 1);
      const len = mv ? RP.moveLength(mv) : 0;
      const b0 = -Math.ceil(maxLead);
      const b1 = Math.max(bpb, Math.ceil((len + 1) / bpb) * bpb);
      return { b0, b1 };
    }
    // 공격 방식에 맞는 레인만 (근거리만 → 근거리 레인 하나). 다른 공격이 섞인 패턴이면 둘 다 보여줌
    lanes() {
      const top = RULER;
      const full = this.h - RULER - FOOT;
      const st = this.app.project.monster.style;
      const mv = this.move;
      const stray = mv && st !== 'mixed' && mv.notes.some((n) => n.attack !== st);
      if ((st === 'melee' || st === 'ranged') && !stray) {
        const one = { y: top, h: full };
        const none = { y: top + full, h: 0 };
        return st === 'melee' ? { melee: one, ranged: none } : { melee: none, ranged: one };
      }
      const hh = full / 2;
      return { melee: { y: top, h: hh }, ranged: { y: top + hh, h: hh } };
    }
    bx(b) {
      const { b0, b1 } = this.range();
      return GUTTER + ((b - b0) / (b1 - b0)) * (this.w - GUTTER - 12);
    }
    xb(x) {
      const { b0, b1 } = this.range();
      return b0 + ((x - GUTTER) / (this.w - GUTTER - 12)) * (b1 - b0);
    }
    snap(b) {
      const s = this.app.project.settings.snap || 2;
      return Math.round(b * s) / s;
    }
    laneAt(y) {
      const L = this.lanes();
      if (y >= L.melee.y && y < L.melee.y + L.melee.h) return 'melee';
      if (y >= L.ranged.y && y < L.ranged.y + L.ranged.h) return 'ranged';
      return null;
    }
    pos(e) {
      const r = this.c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    hitNote(x, y) {
      const mv = this.move;
      if (!mv) return null;
      const lane = this.laneAt(y);
      if (!lane) return null;
      let best = null;
      for (const n of mv.notes) {
        if (n.attack !== lane) continue;
        const x0 = this.bx(n.beat);
        const T = RP.NOTE_TYPES[n.type];
        if (T.hasLen) {
          const x1 = this.bx(n.beat + n.len);
          if (Math.abs(x - x1) <= 7) return { n, part: 'end' };
          if (x >= x0 - 10 && x <= x1) best = { n, part: 'body' };
        } else if (Math.abs(x - x0) <= 12) best = { n, part: 'body' };
      }
      return best;
    }

    edit(fn) {
      const p = this.app.project;
      const before = p.snapshotNotes();
      fn();
      const mv = this.move;
      if (mv) { mv.auto = false; RP.normalizeMove(mv); }
      p.pushUndo(before);
      p.changed('moves');
    }

    onDown(e) {
      if (e.button !== 0) return;
      const app = this.app;
      const p = app.project;
      const mv = this.move;
      if (!mv) return;
      const { x, y } = this.pos(e);
      const hit = this.hitNote(x, y);
      if (hit) {
        app.select(hit.n.id);
        this.drag = { mode: hit.part === 'end' ? 'resize' : 'move', id: hit.n.id, startX: x, beat0: hit.n.beat, len0: hit.n.len, before: p.snapshotNotes(), changed: false };
        return;
      }
      const lane = this.laneAt(y);
      if (!lane) return;
      const b = Math.max(0, this.snap(this.xb(x)));
      const before = p.snapshotNotes();
      const type = app.tool;
      const n = p.normalizeNote({ id: p.newNoteId(), type, attack: lane, beat: b, len: RP.NOTE_TYPES[type].hasLen ? 1 : 0, key: app.specialKey || 'L', hits: 0 });
      mv.notes.push(n);
      mv.auto = false;
      RP.normalizeMove(mv);
      p.pushUndo(before);
      p.changed('moves');
      app.select(n.id);
      if (RP.NOTE_TYPES[type].hasLen) this.drag = { mode: 'resize', id: n.id, startX: x, beat0: n.beat, len0: n.len, before: null, changed: true };
    }

    onMove(e) {
      const { x, y } = this.pos(e);
      const d = this.drag;
      if (!d) {
        if (e.target !== this.c) return;
        const hit = this.hitNote(x, y);
        this.hover = hit ? null : { lane: this.laneAt(y), b: Math.max(0, this.snap(this.xb(x))) };
        this.c.style.cursor = hit ? (hit.part === 'end' ? 'ew-resize' : 'grab') : this.laneAt(y) ? 'crosshair' : 'default';
        return;
      }
      const p = this.app.project;
      const f = p.findMoveNote(d.id);
      if (!f) return;
      const n = f.note;
      const db = this.xb(x) - this.xb(d.startX);
      if (d.mode === 'move') {
        const nb = Math.max(0, this.snap(d.beat0 + db));
        const lane = this.laneAt(y);
        if (nb !== n.beat || (lane && lane !== n.attack)) {
          n.beat = nb;
          if (lane) n.attack = lane;
          d.changed = true;
          f.move.auto = false;
          RP.normalizeMove(f.move);
          p.changed('moves');
        }
      } else {
        const s = p.settings.snap || 2;
        const nl = Math.max(1 / s, this.snap(d.beat0 + d.len0 + db) - n.beat);
        if (nl !== n.len) {
          n.len = nl;
          d.changed = true;
          f.move.auto = false;
          p.changed('moves');
        }
      }
    }

    onUp() {
      const d = this.drag;
      this.drag = null;
      if (d && d.before && d.changed) this.app.project.pushUndo(d.before);
    }

    onContext(e) {
      e.preventDefault();
      const { x, y } = this.pos(e);
      const hit = this.hitNote(x, y);
      if (hit) this.app.deleteNote(hit.n.id);
    }

    draw() {
      const g = this.g;
      const w = this.w;
      const h = this.h;
      const app = this.app;
      const p = app.project;
      const m = p.monster;
      const mv = this.move;
      const bpb = p.grid.beatsPerBar;
      g.fillStyle = '#0f131b';
      g.fillRect(0, 0, w, h);
      if (!mv) {
        g.fillStyle = '#868e96';
        g.font = '13px sans-serif';
        g.textAlign = 'center';
        g.fillText('위쪽 패턴 목록에서 패턴을 고르거나 [+ 새 패턴]을 눌러주세요', w / 2, h / 2);
        return;
      }
      const { b0, b1 } = this.range();
      const L = this.lanes();
      const snap = p.settings.snap || 2;

      // 선딜 구간 (0박 이전)
      g.fillStyle = 'rgba(255,255,255,0.03)';
      g.fillRect(GUTTER, RULER, this.bx(0) - GUTTER, h - RULER - FOOT);

      // 레인 배경
      g.fillStyle = 'rgba(255,135,135,0.05)';
      g.fillRect(GUTTER, L.melee.y, w - GUTTER, L.melee.h);
      g.fillStyle = 'rgba(116,192,252,0.05)';
      g.fillRect(GUTTER, L.ranged.y, w - GUTTER, L.ranged.h);

      // 격자
      g.font = '11px sans-serif';
      g.textAlign = 'center';
      for (let i = Math.ceil(b0 * snap); i <= b1 * snap; i++) {
        const b = i / snap;
        const x = this.bx(b);
        const isBeat = Math.abs(b - Math.round(b)) < 1e-6;
        const isBar = isBeat && Math.round(b) % bpb === 0;
        g.fillStyle = isBar ? 'rgba(255,255,255,0.28)' : isBeat ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)';
        g.fillRect(x, RULER, 1, h - RULER - FOOT);
        if (isBeat) {
          g.fillStyle = b < 0 ? '#5c6378' : isBar ? '#e9ecef' : '#868e96';
          g.fillText(b < 0 ? `${b}` : isBar ? `${b / bpb + 1}마디` : `${(b % bpb) + 1}`, x, 15);
        }
      }
      // 0박 = 패턴 시작
      g.fillStyle = '#ffd43b';
      g.fillRect(this.bx(0) - 1, RULER, 2, h - RULER - FOOT);

      // 레인 이름
      g.fillStyle = '#151a24';
      g.fillRect(0, 0, GUTTER, h);
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffb4a2';
      if (L.melee.h) g.fillText('근접 공격', 10, L.melee.y + L.melee.h / 2);
      g.fillStyle = '#a5d8ff';
      if (L.ranged.h) g.fillText('투사체', 10, L.ranged.y + L.ranged.h / 2);
      const distMode = m.travelMode === 'distance';
      g.fillStyle = '#5c6378';
      g.fillText('박', 10, 12);

      // 노트 + 선딜 막대
      const warnMove = app.simResult && app.simResult.moveWarn && app.simResult.moveWarn[mv.id];
      for (const n of mv.notes) {
        const lane = L[n.attack];
        const cy = lane.y + lane.h / 2;
        const T = RP.NOTE_TYPES[n.type];
        const xh = this.bx(n.beat);
        if (n.attack === 'ranged' && distMode) {
          // 비행은 거리마다 달라서 시전 구간만 그리고 비행 쪽은 점선으로
          const xc = this.bx(n.beat - m.travelBeats);
          g.fillStyle = T.color + '33';
          g.fillRect(this.bx(n.beat - m.travelBeats - m.castBeats), cy + 14, xc - this.bx(n.beat - m.travelBeats - m.castBeats), 5);
          g.fillStyle = T.color + '55';
          for (let x = xc; x < xh; x += 6) g.fillRect(x, cy + 16, 3, 1);
        } else {
          const xa = this.bx(n.beat - RP.leadBeats(n, m));
          g.fillStyle = T.color + '33';
          g.fillRect(xa, cy + 14, xh - xa, 5);
        }
        if (n.attack === 'ranged' && !distMode) {
          const xl = this.bx(n.beat - m.travelBeats);
          g.fillStyle = T.color + '88';
          g.fillRect(xl - 1, cy + 11, 2, 11); // 발사 시점
        }
        RP.drawNoteShape(g, n, xh, this.bx(n.beat + (T.hasLen ? n.len : 0)), cy, { selected: n.id === app.selectedId });
        // 동작(돌진·도약·급강하·빠지기) · 점프로 피함 표시
        const tag = [];
        if (n.attack === 'melee' && n.motion && n.motion !== 'none') tag.push(RP.MOTIONS[n.motion].label);
        if (n.jumpable) tag.push('⤒점프');
        if (tag.length) {
          g.font = 'bold 10px sans-serif';
          g.textAlign = 'center';
          g.fillStyle = n.jumpable ? '#ffe066' : '#ffd8a8';
          g.fillText(tag.join(' · '), xh, cy - 19);
          g.font = '11px sans-serif';
        }
      }
      // 마우스 위치 미리보기
      if (this.hover && this.hover.lane && !this.drag) {
        const lane = L[this.hover.lane];
        const n = { type: app.tool, attack: this.hover.lane, beat: this.hover.b, len: RP.NOTE_TYPES[app.tool].hasLen ? 1 : 0, key: 'L' };
        RP.drawNoteShape(g, n, this.bx(n.beat), this.bx(n.beat + n.len), lane.y + lane.h / 2, { alpha: 0.3 });
      }

      // 아래 정보줄
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.font = '11px sans-serif';
      g.fillStyle = '#868e96';
      const len = RP.moveLength(mv);
      const when = (mv.when || []).map((k) => RP.SITUATIONS[k].label).join('·');
      const info = `${mv.name} · ${(mv.bands || []).map((b) => RP.BANDS[b].label).join('·')}${when ? ` · 상황 ${when}` : ''} · 길이 ${+len.toFixed(2)}박 · ${RP.ALIGNS[mv.align]} · 쿨타임 ${mv.cooldownBeats}박`;
      g.fillText(info, GUTTER + 6, h - FOOT / 2);
      g.textAlign = 'right';
      g.fillStyle = '#5c6378';
      g.fillText(`노란 선 = 패턴 시작 · 옅은 막대 = 선딜(동작 포함)${distMode && L.ranged.h ? ' · 점선 = 비행' : ''} · 우클릭 삭제`, w - 10, h - FOOT / 2);
      if (warnMove) {
        g.fillStyle = '#ffa94d';
        g.textAlign = 'center';
        g.fillText(`⚠ ${warnMove.msg}`, (GUTTER + w) / 2, RULER + 10);
      }
      g.textBaseline = 'alphabetic';
    }
  }

  RP.MoveEditor = MoveEditor;
})();
