// 앱 조립: 파일 불러오기, 재생 루프, 단축키, 자동 저장, 내보내기
(function () {
  'use strict';
  const RP = window.RP;
  const $ = (id) => document.getElementById(id);
  const GAME_KEYS = new Set(['KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyJ', 'KeyK', 'KeyL', 'KeyU', 'Space', 'ArrowLeft', 'ArrowRight']);
  const AUTOSAVE_KEY = 'parry-beat-lab-autosave';

  const app = (RP.app = {
    project: new RP.Project(),
    player: new RP.Player(),
    analysis: null,
    tool: 'tap',
    specialKey: 'L',
    selectedId: null,
    auto: false,
    loop: null,
    keys: {},
    tapTimes: [],
    tapBpm: null,
    warnIds: new Set(),
    warnInfo: new Map(),
    pendingValidate: false,
    selectedMoveId: null,
    simResult: null,
    aiSeed: null, // null = 매번 무작위 (시뮬레이션은 고정 시드)
    forceMove: null,

    // ---- 모드: AI 전투 (패턴) / 고정 채보 ----
    get isAI() {
      return this.project.settings.mode !== 'chart';
    },
    setMode(mode) {
      const p = this.project;
      if (p.settings.mode === mode) return;
      if (this.player.playing) this.player.pause();
      p.settings.mode = mode;
      this.selectedId = null;
      p.changed('mode');
      this.game.reset(this.player.now(), true);
      requestAnimationFrame(() => { this.timeline.resize(); this.moveEditor.resize(); });
      this.runValidation();
    },
    selectMove(id) {
      this.selectedMoveId = id;
      if (this.selectedId != null && !this.project.findMoveNote(this.selectedId)) this.selectedId = null;
      const f = this.selectedId != null ? this.project.findMoveNote(this.selectedId) : null;
      if (f && f.move.id !== id) this.selectedId = null;
      RP.UI.refreshMoves();
      RP.UI.refreshSelection(true);
    },
    // 선택한 노트 → { note, move } (채보 노트면 move = null)
    getSelectedNote() {
      const p = this.project;
      if (this.selectedId == null) return null;
      if (this.isAI) return p.findMoveNote(this.selectedId);
      const n = p.getNote(this.selectedId);
      return n ? { note: n, move: null } : null;
    },

    // ---- 자동 생성 / 검증 ----
    generate() {
      if (!this.analysis) { RP.UI.toast('먼저 음악을 불러와 주세요'); return; }
      const s = this.project.settings;
      if (this.isAI) return this.generateMoves();
      let from = 0;
      let to = this.player.duration;
      if (s.genRange === 'loop') {
        if (!this.loop) { RP.UI.toast('타임라인 위쪽 줄을 Shift+드래그해서 반복 구간을 먼저 지정해 주세요'); return; }
        from = this.loop.a;
        to = this.loop.b;
      } else if (s.genRange === 'view') {
        from = Math.max(0, this.timeline.scroll);
        to = Math.min(this.player.duration, this.timeline.xt(this.timeline.w));
      }
      if (this.player.playing) this.player.pause();
      const t0 = performance.now();
      let r;
      try {
        r = RP.generateAndApply(this, {
          difficulty: s.genDifficulty, density: s.genDensity, seed: s.genSeed, keepManual: s.genKeepManual, from, to,
        });
      } catch (err) {
        console.error(err);
        RP.UI.toast('생성 실패: ' + err.message);
        return;
      }
      const v = this.runValidation();
      RP.UI.showGenResult(r, v, Math.round(performance.now() - t0));
      this.select(null);
      this.game.reset(this.player.now(), true);
      RP.UI.toast(`노트 ${r.count}개를 생성했어요 (시드 ${s.genSeed})`);
    },

    generateMoves() {
      const p = this.project;
      const s = p.settings;
      if (this.player.playing) this.player.pause();
      const t0 = performance.now();
      let r;
      try {
        r = RP.generateMovesAndApply(this, { difficulty: s.genDifficulty, seed: s.genSeed, keepManual: s.genKeepMoves });
      } catch (err) {
        console.error(err);
        RP.UI.toast('생성 실패: ' + err.message);
        return;
      }
      this.selectedId = null;
      this.selectedMoveId = p.monster.moves.length ? p.monster.moves[0].id : null;
      this.runValidation();
      RP.UI.showMoveGenResult(r, Math.round(performance.now() - t0));
      RP.UI.refreshMoves();
      RP.UI.refreshSelection(true);
      this.game.reset(this.player.now(), true);
      const T = RP.TIERS[p.monster.tier] || RP.TIERS.elite;
      RP.UI.toast(`${T.label}용 패턴 ${r.moves.length}개를 만들었어요 (시드 ${s.genSeed})`);
    },

    runValidation() {
      if (!this.hasSong()) return null;
      clearTimeout(this._valT);
      this.pendingValidate = false;
      if (this.isAI) {
        let sim = null;
        try {
          // 1) 패턴 확인: 전부 바로 전투, 안 죽음 → 패턴·박자감
          sim = RP.AI.simulate(this, { seconds: 60, seed: 7 });
          // 2) 실전: 필드/보스 방에서 자동 플레이어가 걸어가며 싸움 → 거리별 박자
          sim.run = RP.AI.simulate(this, { seed: 7, run: true, weapon: this.project.settings.weapon });
          // 3) 무기별 대결: 같은 필드에서 무기 4종으로 각각 싸워 봄 (봇 실력 = 설정값)
          sim.vs = RP.WEAPON_ORDER.map((w) => RP.AI.simulate(this, { seed: 11, run: true, weapon: w }));
        } catch (err) { console.error(err); }
        this.simResult = sim;
        RP.UI.refreshSim(sim);
        return sim;
      }
      const v = RP.validatePattern(this);
      this.warnIds = v.ids;
      this.warnInfo = v.warnInfo;
      RP.UI.refreshValidation(v);
      return v;
    },

    // 편집할 때마다 잠시 뒤 자동 검증 (재생 중이면 멈춘 뒤에)
    scheduleValidate() {
      clearTimeout(this._valT);
      this._valT = setTimeout(() => {
        if (this.player.playing) { this.pendingValidate = true; return; }
        this.runValidation();
      }, 600);
    },

    hasSong() {
      return !!this.player.buffer;
    },

    async loadAudioFile(file) {
      const ab = await file.arrayBuffer();
      await this.loadAudio(ab, file.name);
    },

    async loadAudio(ab, name) {
      const ui = RP.UI;
      let buffer;
      try {
        ui.progress(true, 0, '음악 디코딩 중');
        this.player.pause();
        buffer = await this.player.load(ab);
        this.analysis = await RP.analyzeAudio(buffer, (f, label) => ui.progress(true, f, label));
      } catch (err) {
        console.error(err);
        ui.progress(false);
        ui.toast('음악을 읽지 못했어요: ' + err.message);
        return;
      }
      ui.progress(false);
      const p = this.project;
      let restored = false;
      try {
        const saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null');
        if (saved && saved.song && saved.song.name === name && Math.abs(saved.song.duration - buffer.duration) < 0.5) {
          p.loadJSON(saved);
          restored = true;
        }
      } catch (e) { /* 저장본 없음 */ }
      if (!restored) {
        const keepMonster = p.monster;
        const keepSettings = p.settings;
        p.reset();
        p.monster = keepMonster;
        p.assignMoveNoteIds();
        p.settings = keepSettings;
        p.song = { name, duration: buffer.duration };
        this.applyAnalysisGrid(true);
      }
      p.song.duration = buffer.duration;
      this.selectedId = null;
      this.loop = null;
      $('welcome').hidden = true;
      this.timeline.scroll = -0.3;
      this.seek(0);
      p.changed('all');
      ui.toast(restored ? `이전 작업을 불러왔어요 (노트 ${p.notes.length}개)` : `분석 완료: ${this.analysis.bpm} BPM`);
    },

    applyAnalysisGrid(silent) {
      const an = this.analysis;
      if (!an) return;
      const p = this.project;
      p.grid.bpm = an.bpm;
      p.grid.offset = an.offset;
      p.grid.beatsPerBar = an.beatsPerBar;
      p.grid.downbeat = an.downbeat;
      p.changed('grid');
      if (!silent) RP.UI.toast('자동 분석 박자로 되돌렸어요');
    },

    seek(t) {
      this.player.seek(t);
      this.game.reset(this.player.now(), true);
    },

    togglePlay() {
      if (!this.hasSong()) return;
      if (this.player.playing) this.player.pause();
      else {
        if (this.player.pos >= this.player.duration - 0.01) this.seek(0);
        this.player.play();
      }
    },

    setLoop(a, b) {
      this.loop = a != null && b - a > 0.05 ? { a, b } : null;
    },

    // 플레이어 무기 바꾸기 (재생 중 1~4 키, 또는 화면 위 무기 버튼)
    setWeapon(key) {
      const W = RP.WEAPONS[key];
      if (!W) return;
      const s = this.project.settings;
      if (s.weapon === key) return;
      s.weapon = key;
      const P = this.game.player;
      if (P) { P.swing = 0; P.recover = 0; }
      this.project.changed('settings');
      RP.UI.refreshWeapon(true);
      if (this.simResult) RP.UI.refreshVs(this.simResult);
      RP.UI.toast(`무기: ${W.label}`);
    },

    setTool(k) {
      this.tool = k;
      RP.UI.refreshTool();
    },

    select(id) {
      this.selectedId = id;
      RP.UI.refreshSelection(true);
    },

    deleteNote(id) {
      const p = this.project;
      const before = p.snapshotNotes();
      const f = p.findMoveNote(id);
      if (f) {
        f.move.notes.splice(f.move.notes.indexOf(f.note), 1);
        f.move.auto = false;
        p.pushUndo(before);
        p.changed('moves');
        if (this.selectedId === id) this.select(null);
        return;
      }
      if (p.removeNote(id)) {
        p.pushUndo(before);
        if (this.selectedId === id) this.select(null);
      }
    },

    // 선택한 노트 복제 (한 칸 뒤에)
    duplicateNote(id) {
      const p = this.project;
      const before = p.snapshotNotes();
      const step = 1 / (p.settings.snap || 2);
      const f = p.findMoveNote(id);
      if (f) {
        const n = p.normalizeNote(Object.assign({}, f.note, { id: p.newNoteId(), beat: f.note.beat + Math.max(step, RP.NOTE_TYPES[f.note.type].hasLen ? f.note.len : 0) }));
        f.move.notes.push(n);
        f.move.auto = false;
        RP.normalizeMove(f.move);
        p.pushUndo(before);
        p.changed('moves');
        this.select(n.id);
        return;
      }
      const src = p.getNote(id);
      if (!src) return;
      const n = p.normalizeNote(Object.assign({}, src, { id: p.newNoteId(), beat: src.beat + step, auto: false }));
      p.notes.push(n);
      p.sortNotes();
      p.pushUndo(before);
      p.changed('notes');
      this.select(n.id);
    },
    // 편집 바 🗑 · Del: 노트를 골랐으면 노트, 아니면 (AI 모드) 패턴
    deleteSelection() {
      if (this.selectedId != null) { this.deleteNote(this.selectedId); return true; }
      if (this.isAI && this.selectedMoveId) { this.deleteMove(this.selectedMoveId); return true; }
      RP.UI.toast('지울 노트나 패턴을 먼저 골라주세요');
      return false;
    },
    duplicateSelection() {
      if (this.selectedId != null) { this.duplicateNote(this.selectedId); return; }
      if (this.isAI && this.selectedMoveId) { this.duplicateMove(this.selectedMoveId); return; }
      RP.UI.toast('복제할 노트나 패턴을 먼저 골라주세요');
    },
    // Q/E: 이전/다음 패턴
    cycleMove(dir) {
      const ms = this.project.monster.moves;
      if (!ms.length) return;
      const i = ms.findIndex((x) => x.id === this.selectedMoveId);
      const next = ms[(i + dir + ms.length) % ms.length];
      this.selectedId = null;
      this.selectMove(next.id);
    },
    // ↑/↓: 선택한 노트를 근거리 ↔ 원거리
    flipLane() {
      const p = this.project;
      const sel = this.getSelectedNote();
      if (!sel) return false;
      const m = p.monster;
      const to = sel.note.attack === 'melee' ? 'ranged' : 'melee';
      if (sel.move && m.style !== 'mixed' && to !== m.style) { RP.UI.toast(`${RP.STYLES[m.style]} 몬스터라 ${RP.ATTACKS[to]}(으)로 바꿀 수 없어요 (몬스터 탭 → 공격 방식)`); return true; }
      const before = p.snapshotNotes();
      sel.note.attack = to;
      p.normalizeNote(sel.note);
      p.pushUndo(before);
      if (sel.move) { sel.move.auto = false; RP.normalizeMove(sel.move); p.changed('moves'); } else { sel.note.auto = false; p.changed('notes'); }
      RP.UI.refreshSelection(true);
      return true;
    },

    moveSelected(dir) {
      const p = this.project;
      const sel = this.getSelectedNote();
      if (!sel) return false;
      const n = sel.note;
      const before = p.snapshotNotes();
      const s = p.settings.snap;
      n.beat = Math.round((n.beat + dir / s) * s) / s;
      if (sel.move) {
        n.beat = Math.max(0, n.beat);
        sel.move.auto = false;
        RP.normalizeMove(sel.move);
        p.pushUndo(before);
        p.changed('moves');
        return true;
      }
      p.pushUndo(before);
      p.sortNotes();
      p.changed('notes');
      this.timeline.ensureVisible(p.beatToTime(n.beat));
      return true;
    },

    // ---- 패턴 관리 ----
    addMove() {
      const p = this.project;
      const before = p.snapshotNotes();
      const mv = RP.normalizeMove({ name: `패턴 ${p.monster.moves.length + 1}`, notes: [], align: 'beat', cooldownBeats: 4, weight: 1, minPhase: 1, auto: false });
      p.monster.moves.push(mv);
      p.pushUndo(before);
      p.changed('moves');
      this.selectMove(mv.id);
      RP.UI.toast('새 패턴: 아래 레인을 클릭해 노트를 찍어주세요');
    },
    duplicateMove(id) {
      const p = this.project;
      const src = p.getMove(id);
      if (!src) return;
      const before = p.snapshotNotes();
      const mv = JSON.parse(JSON.stringify(src));
      mv.id = RP.newMoveId();
      mv.name = src.name + ' (복사)';
      mv.auto = false;
      for (const n of mv.notes) n.id = p.newNoteId();
      p.monster.moves.splice(p.monster.moves.indexOf(src) + 1, 0, RP.normalizeMove(mv));
      p.pushUndo(before);
      p.changed('moves');
      this.selectMove(mv.id);
    },
    deleteMove(id) {
      const p = this.project;
      const i = p.monster.moves.findIndex((x) => x.id === id);
      if (i < 0) return;
      const before = p.snapshotNotes();
      const [gone] = p.monster.moves.splice(i, 1);
      p.pushUndo(before);
      p.changed('moves');
      const next = p.monster.moves[Math.min(i, p.monster.moves.length - 1)];
      this.selectMove(next ? next.id : null);
      RP.UI.toast(`"${gone.name}" 패턴을 지웠어요 (Ctrl+Z로 되돌리기)`);
    },
    // 재생 중이면 다음 공격으로 이 패턴을 쓰게 하고, 멈춰 있으면 재생 시작
    tryMove(id) {
      if (!this.hasSong()) { RP.UI.toast('먼저 음악을 불러와 주세요'); return; }
      this.forceMove = id;
      const E = this.game.mons && this.game.mons.find((x) => x.def === this.project.monster && !x.dead);
      if (E && !E.plan) E.freeAt = Math.min(E.freeAt, this.project.timeToBeat(this.player.now()));
      if (!this.player.playing) this.togglePlay();
    },

    tapTempo() {
      const t = performance.now() / 1000;
      const last = this.tapTimes[this.tapTimes.length - 1];
      if (last && t - last > 2) this.tapTimes = [];
      this.tapTimes.push(t);
      if (this.tapTimes.length > 16) this.tapTimes.shift();
      if (this.tapTimes.length >= 4) {
        const n = this.tapTimes.length;
        this.tapBpm = (60 * (n - 1)) / (this.tapTimes[n - 1] - this.tapTimes[0]);
      }
      RP.UI.refreshTap();
    },

    // ---- 파일 ----
    baseName() {
      return (this.project.song.name || 'pattern').replace(/\.[^.]+$/, '');
    },
    download(name, obj) {
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
    saveProject() {
      this.download(`${this.baseName()}.project.json`, this.project.toJSON());
      RP.UI.toast('프로젝트 파일을 저장했어요');
    },
    exportChart() {
      if (!this.project.notes.length) { RP.UI.toast('노트가 없어요'); return; }
      this.download(`${this.baseName()}.chart.json`, this.project.exportChart());
      RP.UI.toast('채보(chart.json)를 내보냈어요');
    },
    exportMonster() {
      const m = this.project.monster;
      if (!m.moves.some((x) => x.notes.length)) { RP.UI.toast('노트가 있는 패턴이 없어요'); return; }
      const safe = (m.name || 'monster').replace(/[\\/:*?"<>|·\s]+/g, '_');
      this.download(`${safe}.monster.json`, this.project.exportMonster());
      RP.UI.toast('몬스터(monster.json)를 내보냈어요');
    },
    exportUnityCs() {
      this.downloadText('MonsterPatternData.cs', RP.exportUnityCs(), 'text/plain');
      RP.UI.toast('MonsterPatternData.cs — 유니티 Assets 폴더에 넣으세요');
    },
    exportGuide() {
      this.downloadText('monster-pattern-guide.md', RP.exportAIGuide(this.project), 'text/markdown');
      RP.UI.toast('AI 작성 가이드(md)를 내보냈어요');
    },
    exportAll() {
      this.exportMonster();
      setTimeout(() => this.exportUnityCs(), 300);
      setTimeout(() => this.exportGuide(), 600);
    },
    downloadText(name, text, type) {
      const blob = new Blob([text], { type: (type || 'text/plain') + ';charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
    exportQuick() {
      if (this.isAI) this.exportMonster(); else this.exportChart();
    },
    exportAnalysis() {
      if (!this.analysis) { RP.UI.toast('먼저 음악을 불러와 주세요'); return; }
      this.download(`${this.baseName()}.analysis.json`, RP.exportAnalysis(this.analysis, this.project));
      RP.UI.toast('분석 데이터(analysis.json)를 내보냈어요');
    },
    // monster.json(이 도구가 내보낸 것) → 몬스터 교체 / AI가 만든 moves 배열 → 지금 몬스터에 추가
    importMonsterData(o) {
      const p = this.project;
      const before = p.snapshotNotes();
      if (Array.isArray(o) || !o.monster) {
        const add = RP.movesFromExport(Array.isArray(o) ? o : o.moves);
        if (!add.length) { RP.UI.toast('불러올 패턴이 없어요 (notes가 있는 패턴 배열인지 확인)'); return; }
        p.monster.moves.push(...add);
        p.assignMoveNoteIds();
        p.pushUndo(before);
        p.changed('moves');
        this.selectedId = null;
        this.selectMove(add[0].id);
        RP.UI.toast(`패턴 ${add.length}개를 "${p.monster.name}"에 추가했어요 (Ctrl+Z로 되돌리기)`);
        return;
      }
      p.setMonster(Object.assign(RP.defaultMonster(), RP.monsterFromExport(o)));
      p.pushUndo(before);
      p.changed('monster');
      p.changed('moves');
      RP.UI.refreshMonster();
      RP.UI.refreshGenerator();
      this.selectedId = null;
      this.selectMove(p.monster.moves.length ? p.monster.moves[0].id : null);
      this.game.reset(this.player.now(), true);
      RP.UI.toast(`몬스터 "${p.monster.name}"을 불러왔어요 (패턴 ${p.monster.moves.length}개)`);
    },
    async loadProjectFile(file) {
      try {
        const o = JSON.parse(await file.text());
        if (o && (Array.isArray(o) || o.format === 'parry-beat-monster' || (Array.isArray(o.moves) && !o.grid))) { this.importMonsterData(o); return; }
        const keepName = this.project.song.name;
        const keepDur = this.project.song.duration;
        this.project.loadJSON(o);
        if (this.hasSong()) {
          if (o.song && o.song.name && o.song.name !== keepName) RP.UI.toast(`주의: 다른 곡(${o.song.name})의 프로젝트예요`);
          else RP.UI.toast(`프로젝트를 불러왔어요 (노트 ${this.project.notes.length}개)`);
          this.project.song.name = keepName;
          this.project.song.duration = keepDur;
        } else RP.UI.toast(`불러왔어요. 이제 "${o.song.name}" 음악 파일을 열어주세요`);
        this.select(null);
        this.game.reset(this.player.now(), true);
      } catch (err) {
        RP.UI.toast('불러오기 실패: ' + err.message);
      }
    },
  });

  function init() {
    app.timeline = new RP.Timeline($('timelineCanvas'), app);
    app.moveEditor = new RP.MoveEditor($('moveCanvas'), app);
    app.game = new RP.Game($('gameCanvas'), app);
    if (app.project.monster.moves.length) app.selectedMoveId = app.project.monster.moves[0].id;
    RP.UI.init(app);

    app.player.beatProvider = (from, to) => {
      const p = app.project;
      const out = [];
      for (let b = Math.ceil(p.timeToBeat(from) - 1e-9); p.beatToTime(b) < to; b++) {
        const t = p.beatToTime(b);
        if (t >= from) out.push({ t, down: p.isDownbeat(b) });
      }
      return out;
    };
    // AI 전투: 실제 게임처럼 BGM은 계속 반복되고 전투는 이어진다
    app.player.onEnded = () => {
      if (!app.isAI || app.loop) return;
      app.player.seek(0);
      app.game.rewind(0);
      app.player.play();
    };

    let saveT = null;
    app.project.onChange((kind) => {
      RP.UI.onProjectChanged(kind);
      if (kind !== 'settings' && kind !== 'mode') app.scheduleValidate();
      clearTimeout(saveT);
      saveT = setTimeout(() => {
        if (!app.project.song.name) return;
        try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(app.project.toJSON())); } catch (e) { /* 저장 불가 */ }
      }, 600);
    });

    // ---- 상단 버튼 ----
    $('btnOpen').addEventListener('click', (e) => { e.currentTarget.blur(); $('fileAudio').click(); });
    $('btnOpen2').addEventListener('click', () => $('fileAudio').click());
    $('fileAudio').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) app.loadAudioFile(f);
      e.target.value = '';
    });
    $('btnPlay').addEventListener('click', (e) => { app.togglePlay(); e.currentTarget.blur(); });
    $('btnStop').addEventListener('click', (e) => { app.player.pause(); app.seek(app.loop ? app.loop.a : 0); e.currentTarget.blur(); });
    $('btnUndo').addEventListener('click', (e) => { app.project.undo(); e.currentTarget.blur(); });
    $('btnRedo').addEventListener('click', (e) => { app.project.redo(); e.currentTarget.blur(); });

    // 파일 메뉴
    const menu = $('fileMenu');
    $('btnFile').addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; e.currentTarget.blur(); });
    menu.addEventListener('click', (e) => { if (e.target.closest('button')) menu.hidden = true; });
    document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('.menu')) menu.hidden = true; });
    $('btnExportQuick').addEventListener('click', (e) => { app.exportQuick(); e.currentTarget.blur(); });
    $('btnExportMonster').addEventListener('click', () => app.exportMonster());
    $('btnExportCs').addEventListener('click', () => app.exportUnityCs());
    $('btnExportGuide').addEventListener('click', () => app.exportGuide());
    $('btnExportAll').addEventListener('click', () => app.exportAll());
    $('btnDelNote').addEventListener('click', (e) => { e.currentTarget.blur(); if (!app.player.playing) app.deleteSelection(); });
    $('btnDupNote').addEventListener('click', (e) => { e.currentTarget.blur(); if (!app.player.playing) app.duplicateSelection(); });
    document.querySelectorAll('#modeSeg button').forEach((b) =>
      b.addEventListener('click', () => { app.setMode(b.dataset.mode); b.blur(); })
    );
    $('selRate').addEventListener('change', (e) => { app.player.setRate(parseFloat(e.target.value)); e.target.blur(); });
    $('chkMetro').addEventListener('change', (e) => {
      app.player.metroOn = e.target.checked;
      app.player.metroNext = app.player.now();
      e.target.blur();
    });
    $('chkAuto').addEventListener('change', (e) => { app.auto = e.target.checked; e.target.blur(); });
    $('btnSave').addEventListener('click', () => app.saveProject());
    $('btnLoad').addEventListener('click', () => $('fileProject').click());
    $('fileProject').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) app.loadProjectFile(f);
      e.target.value = '';
    });
    $('btnExportChart').addEventListener('click', () => app.exportChart());
    $('btnExportAnalysis').addEventListener('click', () => app.exportAnalysis());
    $('btnClearNotes').addEventListener('click', () => {
      const p = app.project;
      if (!p.notes.length) return;
      if (!confirm(`노트 ${p.notes.length}개를 모두 지울까요? (Ctrl+Z로 되돌릴 수 있어요)`)) return;
      const before = p.snapshotNotes();
      p.notes = [];
      p.pushUndo(before);
      p.changed('notes');
      app.select(null);
    });

    // ---- 끌어다 놓기 ----
    const drop = $('dropOverlay');
    window.addEventListener('dragover', (e) => { e.preventDefault(); drop.hidden = false; });
    window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.hidden = true; });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.hidden = true;
      const f = e.dataTransfer.files[0];
      if (!f) return;
      if (/\.json$/i.test(f.name)) app.loadProjectFile(f);
      else app.loadAudioFile(f);
    });

    // ---- 키보드 ----
    window.addEventListener('keydown', (e) => {
      const el = e.target;
      const tag = el.tagName;
      const typing = (tag === 'INPUT' && el.type !== 'checkbox') || tag === 'SELECT' || tag === 'TEXTAREA';
      if (typing) {
        if (e.key === 'Escape' || e.key === 'Enter') el.blur();
        return;
      }
      if (RP.UI.helpOpen) {
        if (e.key === 'Escape' || e.key === '?' || e.key === 'Enter') { e.preventDefault(); RP.UI.toggleHelp(false); }
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); app.project.undo(); }
        else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); app.project.redo(); }
        else if (k === 's') { e.preventDefault(); app.saveProject(); }
        else if (k === 'd') { e.preventDefault(); if (!app.player.playing) app.duplicateSelection(); }
        return;
      }
      if (e.key === '?' || e.code === 'F1') { e.preventDefault(); RP.UI.toggleHelp(true); return; }
      app.keys[e.code] = true;
      const playing = app.player.playing;
      if (e.code === 'Enter') { e.preventDefault(); app.togglePlay(); return; }
      if (e.code === 'Escape') {
        if (!$('fileMenu').hidden) { $('fileMenu').hidden = true; return; }
        if (!playing && app.selectedId != null) { app.select(null); return; }
        app.player.pause();
        return;
      }
      if (e.code === 'Home' && !playing) { app.seek(app.loop ? app.loop.a : 0); if (!app.isAI) app.timeline.ensureVisible(app.player.now()); return; }
      const widx = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code);
      if (playing && widx >= 0 && app.isAI) { e.preventDefault(); app.setWeapon(RP.WEAPON_ORDER[widx]); return; }
      if (playing && GAME_KEYS.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) app.game.keyDown(e.code, app.player.eventSongTime(e), app.keys);
        return;
      }
      if (e.code === 'Space') { e.preventDefault(); app.togglePlay(); return; }
      const idx = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].indexOf(e.code);
      if (idx >= 0) { app.setTool(RP.NOTE_ORDER[idx]); return; }
      if (e.code === 'KeyT') { app.tapTempo(); return; }
      if (e.code === 'KeyR' && app.isAI) { app.game.reset(app.player.now(), true); RP.UI.toast('몬스터를 다시 소환했어요'); return; }
      if (playing) return;
      if (e.code === 'Delete' || e.code === 'Backspace') {
        e.preventDefault();
        app.deleteSelection();
        return;
      }
      if (app.isAI && (e.code === 'KeyQ' || e.code === 'KeyE')) { app.cycleMove(e.code === 'KeyQ' ? -1 : 1); return; }
      if (app.isAI && e.code === 'KeyN') { app.addMove(); return; }
      if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        if (app.flipLane()) e.preventDefault();
        return;
      }
      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        const dir = e.code === 'ArrowLeft' ? -1 : 1;
        if (!app.moveSelected(dir)) {
          const p = app.project;
          const b = p.timeToBeat(app.player.now());
          const nb = dir > 0 ? Math.floor(b + 1e-6) + 1 : Math.ceil(b - 1e-6) - 1;
          app.seek(Math.max(0, p.beatToTime(nb)));
          if (!app.isAI) app.timeline.ensureVisible(app.player.now());
        }
      }
    });
    window.addEventListener('keyup', (e) => {
      app.keys[e.code] = false;
      if (app.player.playing && e.code === 'KeyJ') app.game.keyUp(e.code, app.player.eventSongTime(e));
    });
    window.addEventListener('blur', () => { app.keys = {}; });

    // ---- 메인 루프 ----
    // 게임은 곡 시간 기준으로 1/60초씩 나눠 진행 → 프레임이 느려도 몬스터 이동이 음악에 뒤처지지 않음
    const STEP = 1 / 60;
    let lastSong = null;
    let lastPlaying = false;
    function frame() {
      const pl = app.player;
      let now = pl.now();
      if (pl.playing) {
        if (app.loop && now >= app.loop.b) {
          pl.seek(app.loop.a);
          app.game.reset(app.loop.a, false);
          now = pl.now();
          lastSong = null;
        }
        pl.tick();
        let gdt = lastSong == null ? STEP : now - lastSong;
        if (gdt < 0 || gdt > 3) gdt = STEP; // 되감기 직후 (느린 PC에서 프레임이 0.5초 넘게 걸려도 시간은 다 따라간다)
        const n = Math.max(1, Math.ceil(gdt / STEP - 1e-6));
        for (let i = 1; i <= n; i++) app.game.update(gdt / n, now - gdt + (gdt * i) / n);
        lastSong = now;
      } else {
        lastSong = null;
      }
      if (pl.playing !== lastPlaying) { lastPlaying = pl.playing; RP.UI.onPlayChange(pl.playing); }
      if (!pl.playing && app.pendingValidate) {
        app.runValidation();
      }
      if (app.isAI) app.moveEditor.draw();
      else app.timeline.draw(now);
      app.game.draw(now);
      RP.UI.updateTime(now);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    // 개발용: ?audio=경로 로 음악 자동 불러오기 (로컬 서버에서 실행할 때)
    const q = new URLSearchParams(location.search).get('audio');
    if (q) {
      fetch(q)
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((ab) => app.loadAudio(ab, q.split('/').pop()))
        .catch((err) => RP.UI.toast('자동 불러오기 실패: ' + err.message));
    }
  }

  window.addEventListener('DOMContentLoaded', init);
})();
