// 화면 패널: 편집 바, 사이드바 탭(패턴·몬스터·박자·설정), 상태 표시
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});
  // 오른쪽 패널용 짧은 상황 이름 (전체 이름·설명은 툴팁)
  const SIT_SHORT = { air: '공중', above: '발판 위', behind: '등 뒤', approach: '다가옴', retreat: '도망감', parried: '막힌 직후', lowHp: '체력↓', cornered: '벽 몰림' };
  const $ = (id) => document.getElementById(id);

  // [키, 이름, 종류, 단계, 클래스]
  const MONSTER_GROUPS = [
    ['기본', [
      ['name', '이름', 'text', null, 'wide'],
      ['hp', '체력 (검 1타 = 1.6)', 'number', 1],
      ['moveSpeed', '이동 속도 (m/s)', 'number', 0.1],
      ['preferredMin', '유지 거리 최소 (m)', 'number', 0.5],
      ['preferredMax', '유지 거리 최대 (m)', 'number', 0.5],
      ['farFrom', "'멀리' 구간 시작 (m)", 'number', 0.5],
      ['aggroRange', '어그로 범위 (m, 필드)', 'number', 1],
      ['phaseHp', '페이즈 전환 HP% (예: 60, 30)', 'list', null, 'wide phase-only'],
    ], null],
    ['근접 공격', [
      ['meleeWindupBeats', '선딜 (박)', 'number', 0.25],
      ['meleeRange', '사거리 (m)', 'number', 0.1],
      ['approachBeats', '접근 시작 (박 전)', 'number', 0.5],
    ], 'melee'],
    ['투사체 공격', [
      ['castBeats', '선딜 (박, 발사 전)', 'number', 0.25],
      ['travelMode', '투사체 비행 시간', 'select', { distance: '같은 속도 (멀면 일찍 쏨, 도착은 박 위)', fixed: '항상 같은 박 수' }, 'wide'],
      ['travelBeats', '비행 시간 (박, 고정일 때)', 'number', 0.25],
      ['attackRange', '투사체 최대 사거리 (m)', 'number', 0.5],
      ['projSpeedMin', '투사체 속도 최소 (m/s)', 'number', 0.5],
      ['projSpeedMax', '투사체 속도 최대 (m/s)', 'number', 0.5],
      ['tracking', '투사체 추적 (0~1)', 'number', 0.05],
    ], 'ranged'],
  ];
  const STYLE_DESC = {
    melee: '다가와서 베기만 해요. 투사체 스탯·레인은 숨겨요.',
    ranged: '사거리 안이면 그 자리에서 쏴요. 멀어도 비행 시간을 늘려서 박에 맞춰 도착해요.',
    mixed: '근접 패턴과 투사체 패턴을 둘 다 써요. 중간 보스·보스는 베다가 쏘는 콤보도 나와요.',
  };
  const MONSTER_FIELDS = MONSTER_GROUPS.flatMap((g) => g[1]);

  const PRESET_KEY = 'parry-beat-lab-presets';
  const TAB_KEY = 'parry-beat-lab-tab';
  const SNAPS = [[1, '1/1 박'], [2, '1/2 박'], [3, '1/3 박'], [4, '1/4 박'], [6, '1/6 박'], [8, '1/8 박']];
  const MAX_WARN_ITEMS = 60;

  const UI = {
    lastVal: null,

    init(app) {
      this.app = app;
      const p = app.project;

      this.initTabs();
      this.initSplitter();

      // ---- 박자 ----
      $('inBpm').addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        if (v >= 30 && v <= 400) { p.grid.bpm = v; p.changed('grid'); }
        else this.refreshGrid();
      });
      $('inOffset').addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        if (isFinite(v)) { p.grid.offset = v / 1000; p.changed('grid'); }
        else this.refreshGrid();
      });
      document.querySelectorAll('[data-nudge]').forEach((b) =>
        b.addEventListener('click', () => {
          p.grid.offset += parseFloat(b.dataset.nudge) / 1000;
          p.changed('grid');
        })
      );
      $('btnHalf').addEventListener('click', () => this.scaleBpm(0.5));
      $('btnDouble').addEventListener('click', () => this.scaleBpm(2));
      $('btnDownbeat').addEventListener('click', () => {
        p.grid.downbeat = (p.grid.downbeat + 1) % p.grid.beatsPerBar;
        p.changed('grid');
      });
      $('selBpb').addEventListener('change', (e) => {
        p.grid.beatsPerBar = parseInt(e.target.value, 10);
        p.grid.downbeat %= p.grid.beatsPerBar;
        p.changed('grid');
      });
      $('btnTapApply').addEventListener('click', () => {
        if (app.tapBpm) { p.grid.bpm = Math.round(app.tapBpm * 10) / 10; p.changed('grid'); }
      });
      $('btnReanalyze').addEventListener('click', () => app.applyAnalysisGrid());

      // ---- 편집 바: 노트 종류 + 스냅 ----
      const tb = $('toolButtons');
      for (const k of RP.NOTE_ORDER) {
        const T = RP.NOTE_TYPES[k];
        const b = document.createElement('button');
        b.className = 'tool';
        b.dataset.tool = k;
        b.style.setProperty('--tc', T.color);
        b.title = `${T.label} (${T.key}) — ${T.desc}`;
        b.innerHTML = `<span class="sw" style="background:${T.color}"></span><span class="tl">${T.label}</span><span class="ts">${T.short}</span><small>${T.key}</small>`;
        b.addEventListener('click', () => { app.setTool(k); b.blur(); });
        tb.appendChild(b);
      }
      const snapSel = $('selSnap');
      for (const [v, l] of SNAPS) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = l;
        snapSel.appendChild(o);
      }
      snapSel.addEventListener('change', (e) => {
        p.settings.snap = parseInt(e.target.value, 10);
        p.changed('settings');
        e.target.blur();
      });
      $('warnBadge').addEventListener('click', () => {
        if (app.isAI) {
          this.showTab('test');
          $('simResult').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          return;
        }
        if (!this.lastVal || !this.lastVal.ids.size) return;
        this.showTab('pattern');
        $('warnList').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const first = this.sortedWarnNotes()[0];
        if (first) this.jumpToNote(first.id);
      });

      // ---- 몬스터 스탯 (그룹별) ----
      const mf = $('monsterFields');
      for (const [title, fields, needs] of MONSTER_GROUPS) {
        const g = document.createElement('details');
        g.className = 'fgroup';
        g.open = title === '기본';
        if (needs) g.dataset.needs = needs;
        g.innerHTML = `<summary class="fgroup-title">${title}</summary>`;
        const grid = document.createElement('div');
        grid.className = 'fields';
        for (const [key, label, type, step, cls] of fields) {
          const l = document.createElement('label');
          if (cls) l.className = cls;
          l.textContent = label;
          let inp;
          if (type === 'select') {
            inp = document.createElement('select');
            inp.innerHTML = Object.entries(step).map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
          } else {
            inp = document.createElement('input');
            inp.type = type === 'list' ? 'text' : type;
            if (step) { inp.step = step; inp.min = 0; }
          }
          inp.id = 'm_' + key;
          inp.addEventListener(type === 'select' ? 'change' : 'input', () => {
            if (type === 'select') {
              p.monster[key] = inp.value;
            } else if (type === 'list') {
              // "60, 30" → [100, 60, 30]
              const vals = inp.value.split(/[,\s]+/).map(Number).filter((v) => v > 0 && v < 100).sort((a, b) => b - a);
              p.monster[key] = [100, ...vals];
            } else if (type === 'number') {
              const v = parseFloat(inp.value);
              if (!isFinite(v) || v < 0) return;
              p.monster[key] = v;
            } else p.monster[key] = inp.value;
            p.changed('monster');
          });
          l.appendChild(inp);
          grid.appendChild(l);
        }
        g.appendChild(grid);
        mf.appendChild(g);
      }
      $('btnApplyTravel').addEventListener('click', () => {
        const rec = this.recommendTravel();
        if (rec && rec.ok) {
          p.monster.travelBeats = rec.suggest;
          p.changed('monster');
          this.refreshMonster();
        }
      });

      // ---- 설정 ----
      const bindNum = (id, key) =>
        $(id).addEventListener('change', (e) => {
          const v = parseFloat(e.target.value);
          if (isFinite(v)) { p.settings[key] = v; p.changed('settings'); }
        });
      bindNum('inPerfect', 'perfectMs');
      bindNum('inGood', 'goodMs');
      bindNum('inInputOffset', 'inputOffsetMs');
      $('chkLane').addEventListener('change', (e) => { p.settings.laneHud = e.target.checked; p.changed('settings'); });
      $('chkDebug').addEventListener('change', (e) => { p.settings.debug = e.target.checked; p.changed('settings'); });
      $('btnCalib').addEventListener('click', () => {
        const offs = app.game.stats.offsets;
        if (offs.length < 4) { this.toast('패링을 4번 이상 해본 뒤에 눌러주세요'); return; }
        const avg = offs.reduce((a, b) => a + b, 0) / offs.length;
        p.settings.inputOffsetMs = Math.round(p.settings.inputOffsetMs + avg);
        p.changed('settings');
        app.game.stats.offsets = [];
        this.toast(`입력 보정을 ${p.settings.inputOffsetMs}ms로 맞췄어요`);
      });

      // ---- 단축키 도움말 ----
      for (const id of ['btnHelp', 'btnHelp2', 'welcomeHelp']) $(id).addEventListener('click', (e) => { e.preventDefault(); e.currentTarget.blur(); this.toggleHelp(true); });
      $('helpClose').addEventListener('click', () => this.toggleHelp(false));
      $('helpModal').addEventListener('click', (e) => { if (e.target.id === 'helpModal') this.toggleHelp(false); });

      this.initPresets();
      this.initGenerator();
      this.initAI();
      this.initPlayer();
      this.refreshAll();
    },

    // ---- 플레이어: 무기 선택 · 무기 수치 · 봇 실력 ----
    initPlayer() {
      const app = this.app;
      const p = app.project;
      for (const segId of ['weaponSeg', 'weaponSeg2']) {
        const seg = $(segId);
        RP.WEAPON_ORDER.forEach((k, i) => {
          const W = RP.WEAPONS[k];
          const b = document.createElement('button');
          b.dataset.weapon = k;
          b.title = `${W.label} (${i + 1}) — ${W.desc}`;
          b.innerHTML = `<small>${i + 1}</small>${segId === 'weaponSeg' ? W.short : W.label}`;
          b.addEventListener('click', () => { app.setWeapon(k); b.blur(); });
          seg.appendChild(b);
        });
      }
      $('lblCounterMul').textContent = RP.COUNTER_MUL;
      $('lblBeatMul').textContent = RP.BEAT_MUL;
      $('inBotSkill').addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        if (!(v >= 0.3 && v <= 1)) { this.refreshSettings(); return; }
        p.settings.botSkill = v;
        p.changed('settings');
        app.scheduleValidate();
      });
      $('btnWeaponReset').addEventListener('click', () => {
        const k = RP.weaponOf(p.settings, p.settings.weapon).key;
        if (p.settings.weapons) delete p.settings.weapons[k];
        p.changed('settings');
        this.refreshWeapon(true);
        app.scheduleValidate();
        this.toast(`${RP.WEAPONS[k].label} 수치를 기본값으로 되돌렸어요`);
      });
    },

    refreshWeapon(force) {
      const p = this.app.project;
      const W = RP.weaponOf(p.settings, p.settings.weapon);
      document.querySelectorAll('[data-weapon]').forEach((b) => b.classList.toggle('active', b.dataset.weapon === W.key));
      const SKILL = {
        sword: `<b>U</b> 베기 · <b>K</b> 정크젯 (탄약 필요) · 투사체를 패링하면 위로 튕겼다 떨어져요 → <b>점프로 잡거나 주우면 탄약 +1</b>`,
        katana: `<b>U</b> 베기 · <b>K</b> 없음 · 패링하면 <b>그 공격을 즉시 되돌려요</b> (근접 공격은 바로 반사 피해, 투사체는 되날림)`,
        axe: `<b>U</b> 내려찍기 (선딜 ${W.windup}초 · 휘두르는 중 패링 불가) · 패링할 때마다 게이지 +1, ${W.gaugePerLevel}번마다 1단계 (공격력 ×${(W.gaugeMul || []).slice(1).join(' / ×')}) · <b>2단계부터 가드 파괴</b> · 맞으면 게이지 −2`,
        pistol: `<b>U</b> 권총 (사거리 ${W.range}m, 약함) · 패링할 때마다 특수 탄 +1 (최대 ${W.chargeMax}) · <b>K</b> 샷건 (${W.shotgunRange}m 안, 가드 파괴, 밀쳐냄)`,
      };
      $('weaponInfo').innerHTML = `<div class="weapon-desc">${SKILL[W.key]}</div>`;
      const box = $('weaponFields');
      if (!force && box.dataset.weapon === W.key) {
        for (const inp of box.querySelectorAll('input')) this.setVal(inp.id, W[inp.dataset.key]);
        return;
      }
      box.dataset.weapon = W.key;
      const FIELDS = [
        ['range', '공격 사거리 (m)', 0.1], ['dmg', '공격력', 0.1], ['cooldown', '공격 간격 (초)', 0.05],
        ...(W.key === 'axe' ? [['windup', '선딜 (초)', 0.05], ['gaugePerLevel', '단계당 패링 수', 1]] : []),
        ...(W.key === 'sword' ? [['gunDmg', '정크젯 피해', 0.5]] : []),
        ...(W.key === 'katana' ? [['reflectDmg', '반사 피해', 0.5]] : []),
        ...(W.key === 'pistol' ? [['chargeMax', '특수 탄 최대', 1], ['shotgunRange', '샷건 사거리 (m)', 0.5], ['shotgunDmg', '샷건 피해', 0.5]] : []),
      ];
      box.innerHTML = FIELDS.map(([k, label, step]) => `<label>${label}<input type="number" id="w_${k}" data-key="${k}" min="0" step="${step}" value="${W[k]}"></label>`).join('');
      box.querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => {
        const v = parseFloat(inp.value);
        if (!(v >= 0)) return;
        const s = p.settings;
        s.weapons = s.weapons || {};
        s.weapons[W.key] = Object.assign({}, s.weapons[W.key], { [inp.dataset.key]: v });
        p.changed('settings');
        this.refreshWeapon();
        this.app.scheduleValidate();
      }));
    },

    // 무기별 대결 표 (몬스터가 각 무기를 이기는지)
    refreshVs(r) {
      const box = $('vsResult');
      const vs = r && r.vs;
      if (!vs || !vs.length) { box.innerHTML = '<div class="small muted">음악을 불러오면 자동으로 돌려봐요</div>'; return; }
      const cur = RP.weaponOf(this.app.project.settings, this.app.project.settings.weapon).key;
      const won = vs.filter((x) => x.died).length;
      const close = vs.filter((x) => !x.died && x.hpLeft <= 4).length;
      let html = '<table class="vs-table"><tr><th>무기</th><th>결과</th><th>시간</th><th>받은 피해</th><th>몬스터 남은 HP</th></tr>';
      for (const x of vs) {
        const W = RP.WEAPONS[x.weapon];
        const res = x.died ? '<b class="bad">봇 쓰러짐</b>' : x.cleared ? `<b class="ok">처치</b>` : '<b class="warn">시간 초과</b>';
        html += `<tr class="${x.weapon === cur ? 'cur' : ''}"><th>${W.short}</th><td>${res}</td><td>${x.fightSeconds.toFixed(0)}초</td><td>${x.hurt} / 10</td><td>${Math.round(x.bossHpLeft * 100)}%</td></tr>`;
      }
      html += '</table>';
      const verdict = won >= 2 ? `<span class="ok">위협적이에요</span> — 무기 ${won}종을 쓰러뜨렸어요`
        : won === 1 ? `<span class="ok">한 무기에 강해요</span> — ${RP.WEAPONS[vs.find((x) => x.died).weapon].label}을(를) 쓰러뜨렸어요`
        : close ? `<span class="warn">아슬아슬</span> — 쓰러뜨리진 못했지만 ${close}개 무기를 체력 4 이하로 몰았어요`
        : '<span class="muted">쉬운 상대</span> — 어떤 무기도 위협하지 못했어요 (일반 몹이면 정상)';
      html += `<div class="small vs-verdict">${verdict} · 봇 패링 성공률 ${vs[0].botSkill}</div>`;
      box.innerHTML = html;
    },

    // ---- AI 전투: 패턴 목록 · 패턴 속성 · 같이 나올 몬스터 · 시뮬레이션 ----
    initAI() {
      const app = this.app;
      const p = app.project;
      $('genKeepMoves').addEventListener('change', (e) => { p.settings.genKeepMoves = e.target.checked; p.changed('settings'); });
      $('btnSimulate').addEventListener('click', () => {
        const r = app.runValidation();
        if (!r) { this.toast('먼저 음악을 불러와 주세요'); return; }
        this.toast(`시뮬레이션: 분당 ${r.perMin.toFixed(0)}회 · 패턴당 ${r.avgCombo.toFixed(1)}타${r.run ? ` · 실전 ${r.run.cleared ? `${r.run.clearTime.toFixed(0)}초 클리어` : '못 깸'}` : ''}`);
      });
      $('btnRespawn').addEventListener('click', (e) => {
        e.currentTarget.blur();
        app.game.reset(app.player.now(), true);
        this.toast('몬스터를 다시 소환했어요');
      });
      const box = $('spawnSlots');
      const respawn = () => { if (!app.player.playing) app.game.reset(app.player.now(), true); };
      for (let i = 0; i < 3; i++) {
        const row = document.createElement('div');
        row.className = 'spawn-row';
        const sel = document.createElement('select');
        sel.dataset.slot = i;
        sel.addEventListener('change', () => {
          const vals = [...box.querySelectorAll('select')].map((s) => s.value).filter(Boolean);
          p.settings.spawn = vals.length ? vals : ['cur'];
          p.changed('spawn');
          respawn();
          sel.blur();
        });
        const x = document.createElement('input');
        x.type = 'number';
        x.min = 4;
        x.step = 1;
        x.className = 'field-only';
        x.title = '필드에서 이 몬스터가 서 있는 위치 (m). 플레이어는 3m에서 시작';
        x.addEventListener('change', () => {
          const v = parseFloat(x.value);
          if (!(v >= 0)) return;
          const arr = (p.settings.spawnX || [20, 32, 44]).slice();
          arr[i] = v;
          p.settings.spawnX = arr;
          p.changed('spawn');
          respawn();
        });
        const unit = document.createElement('span');
        unit.className = 'field-only small muted';
        unit.textContent = 'm';
        row.append(sel, x, unit);
        box.appendChild(row);
      }

      // 공격 방식
      document.querySelectorAll('#styleButtons button').forEach((b) => b.addEventListener('click', () => { this.setStyle(b.dataset.style); b.blur(); }));
      // 크기 · 이동
      const SIZE_ICON = { small: '◦', medium: '●', large: '⬤' };
      for (const k of Object.keys(RP.SIZES)) {
        const b = document.createElement('button');
        b.dataset.size = k;
        b.innerHTML = `${SIZE_ICON[k]} ${RP.SIZES[k].label}`;
        b.title = RP.SIZES[k].desc;
        b.addEventListener('click', () => { this.setBody('size', k); b.blur(); });
        $('sizeButtons').appendChild(b);
      }
      const LOCO_ICON = { ground: '🦶', flying: '🪽' };
      for (const k of Object.keys(RP.LOCOMOTION)) {
        const b = document.createElement('button');
        b.dataset.loco = k;
        b.innerHTML = `${LOCO_ICON[k]} ${RP.LOCOMOTION[k]}`;
        b.title = k === 'flying' ? '떠 있다가 급강하로 공격 (근접 첫 타 = 급강하)' : '걷고 돌진·도약';
        b.addEventListener('click', () => { this.setBody('locomotion', k); b.blur(); });
        $('locoButtons').appendChild(b);
      }
      $('chkPlatforms').addEventListener('change', (e) => {
        p.settings.platforms = e.target.checked;
        p.changed('settings');
        respawn();
        app.scheduleValidate();
        e.target.blur();
      });
      $('btnFillSets').addEventListener('click', (e) => {
        e.currentTarget.blur();
        const r = RP.completeMoveSetsAndApply(app);
        this.toast(r.added ? `빈 거리·상황 패턴 ${r.added}개를 채웠어요 (Ctrl+Z로 되돌리기)` : '비어 있는 칸이 없어요');
      });

      // 무대 · 화면 폭 · 필드 길이 · 자동 플레이어
      $('selStage').addEventListener('change', (e) => {
        p.settings.stage = e.target.value;
        p.changed('settings');
        this.refreshStage();
        respawn();
        app.scheduleValidate();
        e.target.blur();
      });
      const num = (id, key, lo, hi) => $(id).addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        if (!(v >= lo)) return;
        p.settings[key] = Math.min(hi, v);
        p.changed('settings');
        respawn();
        app.scheduleValidate();
      });
      num('inViewW', 'viewW', 8, 60);
      num('inFieldLen', 'fieldLen', 30, 200);
      $('chkPilot').addEventListener('change', (e) => { p.settings.pilot = e.target.checked; p.changed('settings'); });
    },

    toggleHelp(show) {
      const h = $('helpModal');
      if (show == null) show = h.classList.contains('hidden');
      h.classList.toggle('hidden', !show);
    },
    get helpOpen() {
      return !$('helpModal').classList.contains('hidden');
    },

    // 몸 크기 · 이동 방식
    setBody(key, v) {
      const app = this.app;
      const p = app.project;
      const m = p.monster;
      if (m[key] === v) return;
      m[key] = v;
      p.changed('monster');
      this.refreshGenerator();
      this.refreshMonsterInfo();
      app.game.reset(app.player.now(), true);
      const info = key === 'size' ? `${RP.SIZES[v].label} — ${RP.SIZES[v].desc}` : v === 'flying' ? '비행 — 떠 있다가 급강하로 공격해요' : '지상 — 걷고 돌진·도약해요';
      this.toast(`${info} · [＋ 빈 칸 자동 채우기] 또는 ⚡ 패턴 생성으로 맞는 패턴을 만들 수 있어요`);
    },

    setStyle(k) {
      const app = this.app;
      const p = app.project;
      const m = p.monster;
      if (!RP.STYLES[k]) return;
      if (m.style !== k) {
        m.style = k;
        m.meleeRatio = k === 'melee' ? 1 : k === 'ranged' ? 0 : 0.6;
        p.changed('monster');
        this.refreshMonster();
        app.game.reset(app.player.now(), true);
      }
      const bad = k === 'mixed' ? 0 : m.moves.filter((mv) => mv.notes.some((n) => n.attack !== k)).length;
      this.toast(`공격 방식: ${RP.STYLES[k]}${bad ? ` — 기존 패턴 ${bad}개에 다른 공격이 섞여 있어요. ⚡ 패턴 생성으로 다시 만드세요` : ''}`);
      this.refreshGenerator();
    },

    refreshStage() {
      const s = this.app.project.settings;
      const stage = s.stage === 'arena' ? 'arena' : 'field';
      document.body.classList.toggle('stage-field', stage === 'field');
      document.body.classList.toggle('stage-arena', stage === 'arena');
      $('selStage').value = stage;
      this.setVal('inViewW', s.viewW || 20);
      this.setVal('inFieldLen', s.fieldLen || 60);
      $('chkPilot').checked = s.pilot !== false;
      $('chkPlatforms').checked = s.platforms !== false;
    },

    refreshMode() {
      const app = this.app;
      const ai = app.isAI;
      document.body.classList.toggle('mode-ai', ai);
      document.body.classList.toggle('mode-chart', !ai);
      document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === (ai ? 'ai' : 'chart')));
      $('btnGenerate').innerHTML = ai ? '⚡<span class="gl"> 패턴</span> 생성' : '⚡<span class="gl"> 자동</span> 생성';
      $('btnGenerate').title = ai ? '곡에서 자주 나오는 리듬으로 몬스터 패턴 만들기' : '곡 전체 채보 자동 생성';
      $('btnSeed').title = ai ? '다른 시드로 패턴 다시 만들기' : '다른 시드로 다시 생성';
      $('btnExportQuick').title = ai ? 'monster.json (유니티 AI용)' : 'chart.json (유니티용 고정 채보)';
      const tb = $('tabPatternBtn');
      const dot = tb.querySelector('.dot');
      tb.textContent = ai ? '패턴' : '채보';
      if (dot) tb.appendChild(dot);
      if (!ai && this.tab === 'test') this.showTab('pattern');
      this._hint = null;
    },

    // 위쪽 패턴 칩 목록
    refreshMoves() {
      const app = this.app;
      const p = app.project;
      const m = p.monster;
      if (!m.moves.some((x) => x.id === app.selectedMoveId)) app.selectedMoveId = m.moves.length ? m.moves[0].id : null;
      const T = RP.TIERS[m.tier] || RP.TIERS.elite;
      const sim = app.simResult;
      const bar = $('movebar');
      let html = `<span class="mb-title" title="${esc(T.desc)}">${esc(m.name)} <small>${T.label} · ${RP.STYLES[m.style] || ''} · 패턴 ${m.moves.length}</small></span>`;
      for (const mv of m.moves) {
        const warn = sim && sim.moveWarn && sim.moveWarn[mv.id];
        const unused = sim && sim.moveUse && !sim.moveUse[mv.id] && mv.notes.length && (p.settings.spawn || ['cur']).includes('cur');
        const kinds = new Set(mv.notes.map((n) => n.attack));
        const icon = kinds.size === 2 ? '⚔🏹' : kinds.has('ranged') ? '🏹' : kinds.has('melee') ? '⚔' : '·';
        const bands = (mv.bands || []).map((b) => `<i style="color:${RP.BANDS[b].color}">${RP.BANDS[b].short}</i>`).join('');
        const when = (mv.when || []).map((k) => RP.SITUATIONS[k].label).join(', ');
        html += `<button class="move-chip${mv.id === app.selectedMoveId ? ' active' : ''}" data-id="${mv.id}" title="${esc(mv.name)} — 노트 ${mv.notes.length}개 · 거리 ${(mv.bands || []).map((b) => RP.BANDS[b].label).join('·')}${when ? ` · 상황: ${esc(when)}` : ''} · 쿨타임 ${mv.cooldownBeats}박">
          <span class="mi">${icon}</span>${esc(mv.name)}<span class="bt">${bands}</span>${when ? '<span class="wh" title="상황 패턴">◆</span>' : ''}${T.phases > 1 ? `<span class="ph">P${mv.minPhase}</span>` : ''}${warn ? '<span class="wd" title="시뮬레이션 경고">⚠</span>' : unused ? '<span class="ud" title="시뮬레이션에서 한 번도 안 나왔어요">∅</span>' : ''}</button>`;
      }
      html += '<button class="move-chip add" id="btnAddMove" title="빈 패턴 추가">+ 새 패턴</button>';
      bar.innerHTML = html;
      bar.querySelectorAll('.move-chip[data-id]').forEach((b) => b.addEventListener('click', () => { app.selectMove(b.dataset.id); b.blur(); }));
      $('btnAddMove').addEventListener('click', (e) => { e.currentTarget.blur(); app.addMove(); });
      this.refreshMoveProps();
      this.refreshSetOverview();
    },

    // 패턴 세트 한눈에: 거리 구간마다 / 상황마다 어떤 패턴이 있나, 비어 있는 칸은 경고
    refreshSetOverview() {
      const app = this.app;
      const p = app.project;
      const m = p.monster;
      const box = $('setOverview');
      if (!box) return;
      const moves = m.moves.filter((mv) => mv.notes.length);
      const chip = (mv) => {
        const f = mv.notes[0];
        const mo = f.attack === 'melee' && f.motion && f.motion !== 'none' ? RP.MOTIONS[f.motion].label : '';
        return `<button class="so-chip${mv.id === app.selectedMoveId ? ' active' : ''}" data-id="${mv.id}" title="${esc(mv.name)}${mo ? ` · 첫 타 ${mo}` : ''}">${f.attack === 'ranged' ? '🏹' : '⚔'}${esc(mv.name)}${mo ? `<small>${mo}</small>` : ''}</button>`;
      };
      const cl = m.meleeRange + 0.8;
      const mf = Math.max(m.meleeRange + 2, m.farFrom || 7);
      const range = { close: `~${+cl.toFixed(1)}m`, mid: `~${+mf.toFixed(1)}m`, far: `${+mf.toFixed(1)}m~` };
      let html = '<div class="so-grid">';
      for (const b of RP.BAND_ORDER) {
        const list = moves.filter((mv) => !(mv.when || []).length && (mv.bands || []).includes(b));
        html += `<div class="so-row"><div class="so-k" style="--c:${RP.BANDS[b].color}">${RP.BANDS[b].label}<small>${range[b]}</small></div><div class="so-v">`;
        html += list.length ? list.map(chip).join('') : `<span class="so-gap" title="${b === 'close' ? '붙어 있어도 아무 공격도 못 함' : '이 거리에선 걸어서 다가가기만 함'}">비어 있음</span>`;
        html += '</div></div>';
      }
      html += '</div><div class="so-sits">';
      let missing = 0;
      for (const k of RP.SITUATION_ORDER) {
        const list = moves.filter((mv) => (mv.when || []).includes(k));
        if (!list.length) missing++;
        const sel = list.some((mv) => mv.id === app.selectedMoveId);
        html += `<button class="so-sit${list.length ? '' : ' none'}${sel ? ' active' : ''}" data-id="${list.length ? list[0].id : ''}" title="${esc(RP.SITUATIONS[k].label + ' — ' + RP.SITUATIONS[k].desc)}${list.length ? '\n' + esc(list.map((mv) => mv.name).join(', ')) : '\n없음 — 이 상황에서도 평소 패턴을 씀'}">${SIT_SHORT[k]}<b>${list.length || '–'}</b></button>`;
      }
      html += '</div>';
      // 꼭 있어야 하는 상황 (닿는 패턴이 없으면 몬스터가 멈춰 기다림)
      const ground = m.locomotion !== 'flying';
      const reachAbove = moves.some((mv) => mv.notes[0].attack === 'ranged' || mv.notes[0].motion === 'leap' || mv.notes[0].motion === 'dive');
      const warns = [];
      if (ground && !reachAbove) warns.push('발판 위 플레이어를 칠 패턴이 없어요 (도약·투사체)');
      if (m.locomotion === 'flying' && !moves.some((mv) => mv.notes[0].motion === 'dive' || mv.notes[0].attack === 'ranged')) warns.push('비행인데 급강하·투사체 패턴이 없어요');
      const gaps = RP.BAND_ORDER.filter((b) => !moves.some((mv) => !(mv.when || []).length && (mv.bands || []).includes(b))).length;
      if (gaps || missing) html += `<div class="so-miss">빈 칸: 거리 ${gaps} · 상황 ${missing} — 생성 설정 ▾ 의 <b>＋ 빈 칸만 채우기</b>로 채울 수 있어요</div>`;
      for (const w of warns) html += `<div class="so-warn">⚠ ${esc(w)}</div>`;
      box.innerHTML = html;
      box.querySelectorAll('.so-chip, .so-sit').forEach((b) => b.addEventListener('click', () => { if (b.dataset.id) app.selectMove(b.dataset.id); b.blur(); }));
    },

    refreshMoveProps(force) {
      const app = this.app;
      const p = app.project;
      const box = $('moveProps');
      const mv = p.getMove(app.selectedMoveId);
      if (!force && box.contains(document.activeElement) && mv && box.dataset.id === mv.id) return;
      box.dataset.id = mv ? mv.id : '';
      if (!mv) {
        box.innerHTML = '<div class="empty">패턴이 없어요. 편집 바의 <b>⚡ 생성</b>으로 곡에 맞는 패턴을 만들거나 편집기 위 <b>+ 새 패턴</b>으로 직접 만들어 보세요.</div>';
        return;
      }
      const T = RP.TIERS[p.monster.tier] || RP.TIERS.elite;
      const sim = app.simResult;
      const use = sim && sim.moveUse ? sim.moveUse[mv.id] || 0 : null;
      const warn = sim && sim.moveWarn && sim.moveWarn[mv.id];
      const len = RP.moveLength(mv);
      const opt = (obj, cur) => Object.keys(obj).map((k) => `<option value="${k}" ${String(k) === String(cur) ? 'selected' : ''}>${obj[k]}</option>`).join('');
      const phases = {};
      for (let i = 1; i <= T.phases; i++) phases[i] = `${i}부터`;
      const meta = `${mv.auto ? '자동 생성' : '직접 만듦'} · ${+len.toFixed(2)}박 (${(len * p.spb).toFixed(2)}초) · 노트 ${mv.notes.length}${use != null ? ` · 1분에 ${use}번` : ''}`;
      box.innerHTML = `
        <div class="mp-head">
          <input id="mp_name" type="text" value="${esc(mv.name)}" title="패턴 이름">
          <button id="mp_try" class="icon-btn accent-ico" title="▶ 써보기 — 재생하면서 바로 이 패턴을 쓰게 해요">▶</button>
          <button id="mp_dup" class="icon-btn" title="패턴 복제 (Ctrl+D, 노트를 안 골랐을 때)">⧉</button>
          <button id="mp_del" class="icon-btn del-btn" title="패턴 삭제 (Del, 노트를 안 골랐을 때)">🗑</button>
        </div>
        <div class="mp-meta" title="${esc(mv.auto && mv.reason ? '근거: ' + mv.reason : '')}">${meta}</div>
        ${warn ? `<div class="np-warn">⚠ ${esc(warn.msg)}</div>` : ''}
        <div class="kv">
          <span class="kv-k" title="몬스터와 플레이어 사이가 이 구간일 때 고름 (여러 개 가능)">거리</span>
          <div class="chips eq3" id="mp_bands">${RP.BAND_ORDER.map((b) => `<button data-b="${b}" class="chip${(mv.bands || []).includes(b) ? ' on' : ''}" style="--c:${RP.BANDS[b].color}">${RP.BANDS[b].label}</button>`).join('')}</div>
          <span class="kv-k" title="고르면 그 상황에서 우선 사용 · 비워 두면 언제나">상황</span>
          <div class="chips eq4" id="mp_when">${RP.SITUATION_ORDER.map((k) => `<button data-k="${k}" class="chip sit${(mv.when || []).includes(k) ? ' on' : ''}" title="${esc(RP.SITUATIONS[k].label + ' — ' + RP.SITUATIONS[k].desc)}">${SIT_SHORT[k]}</button>`).join('')}</div>
        </div>
        <div class="mp-fields${T.phases > 1 ? ' four' : ''}">
          <label title="패턴 첫 박을 어디에 맞출지">시작<select id="mp_align">${opt(RP.ALIGNS, mv.align)}</select></label>
          <label title="한 번 쓰고 나서 다시 쓸 수 있을 때까지 (박)">쿨타임<input id="mp_cool" type="number" min="0" step="1" value="${mv.cooldownBeats}"></label>
          <label title="여러 패턴 중 고를 확률 비중 (가중치)">자주 쓰기<input id="mp_weight" type="number" min="0.1" step="0.5" value="${mv.weight}"></label>
          ${T.phases > 1 ? `<label title="보스 체력이 줄어 이 페이즈가 되면 쓰기 시작">페이즈<select id="mp_phase">${opt(phases, mv.minPhase)}</select></label>` : ''}
        </div>`;
      const edit = (fn, redraw) => {
        const before = p.snapshotNotes();
        fn(mv);
        mv.auto = false;
        RP.normalizeMove(mv);
        p.pushUndo(before);
        p.changed('moves');
        if (redraw) this.refreshMoveProps(true);
      };
      $('mp_name').addEventListener('change', (e) => edit((x) => { x.name = e.target.value.trim() || '패턴'; }, true));
      $('mp_align').addEventListener('change', (e) => edit((x) => { x.align = e.target.value; }));
      $('mp_cool').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v >= 0) edit((x) => { x.cooldownBeats = v; }); });
      $('mp_weight').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v > 0) edit((x) => { x.weight = v; }); });
      if ($('mp_phase')) $('mp_phase').addEventListener('change', (e) => edit((x) => { x.minPhase = +e.target.value; }));
      $('mp_bands').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.b;
        const set = new Set(mv.bands || []);
        if (set.has(k)) set.delete(k); else set.add(k);
        if (!set.size) { this.toast('거리 구간은 하나 이상 골라야 해요'); return; }
        edit((x) => { x.bands = RP.BAND_ORDER.filter((q) => set.has(q)); }, true);
      }));
      $('mp_when').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.k;
        const set = new Set(mv.when || []);
        if (set.has(k)) set.delete(k); else set.add(k);
        edit((x) => { x.when = RP.SITUATION_ORDER.filter((q) => set.has(q)); }, true);
      }));
      $('mp_try').addEventListener('click', (e) => { e.currentTarget.blur(); app.tryMove(mv.id); });
      $('mp_dup').addEventListener('click', () => app.duplicateMove(mv.id));
      $('mp_del').addEventListener('click', () => app.deleteMove(mv.id));
    },

    refreshSpawn() {
      const p = this.app.project;
      const spawn = p.settings.spawn && p.settings.spawn.length ? p.settings.spawn : ['cur'];
      const custom = this.customPresets();
      const xs = p.settings.spawnX || [20, 32, 44];
      [...$('spawnSlots').querySelectorAll('input')].forEach((inp, i) => {
        if (document.activeElement !== inp) inp.value = xs[i] != null ? xs[i] : 20 + i * 12;
        inp.max = p.settings.fieldLen || 60;
        inp.disabled = i > 0 && !spawn[i];
      });
      [...$('spawnSlots').querySelectorAll('select')].forEach((sel, i) => {
        let html = i ? '<option value="">— 없음 —</option>' : '';
        html += `<option value="cur">편집 중: ${esc(p.monster.name)}</option><optgroup label="기본 프리셋">`;
        RP.MONSTER_PRESETS.forEach((b, j) => { html += `<option value="b:${j}">${esc(b.name)}</option>`; });
        html += '</optgroup>';
        if (custom.length) {
          html += '<optgroup label="내 프리셋">';
          custom.forEach((c, j) => { html += `<option value="c:${j}">${esc(c.name)}</option>`; });
          html += '</optgroup>';
        }
        sel.innerHTML = html;
        sel.value = spawn[i] || '';
        if (sel.value !== (spawn[i] || '')) sel.value = i ? '' : 'cur';
      });
    },

    refreshSim(r) {
      const app = this.app;
      const p = app.project;
      const box = $('simResult');
      const badge = $('warnBadge');
      const tabBtn = $('tabTestBtn');
      const dot = tabBtn.querySelector('.dot');
      this.refreshVs(r);
      if (!r) {
        box.innerHTML = '<div class="small muted">음악을 불러오면 60초 동안 자동으로 싸워보고 결과를 보여줘요</div>';
        badge.hidden = true;
        if (dot) dot.remove();
        this.refreshMoves();
        return;
      }
      const mine = p.monster.moves;
      const warnMoves = mine.filter((mv) => r.moveWarn[mv.id]);
      const otherWarn = Object.keys(r.moveWarn).length - warnMoves.length;
      const curIn = (p.settings.spawn && p.settings.spawn.length ? p.settings.spawn : ['cur']).includes('cur');
      const unused = curIn ? mine.filter((mv) => mv.notes.length && !r.moveUse[mv.id]) : [];
      const issues = warnMoves.length + otherWarn + (r.overlap ? 1 : 0) + (r.run && (r.run.speedWarn || r.run.rangeWarn) ? 1 : 0);
      badge.hidden = false;
      badge.classList.toggle('ok', !issues);
      badge.innerHTML = issues ? `⚠<span class="bl"> 경고</span> ${issues}` : '✓<span class="bl"> 전투 테스트 통과</span>';
      badge.title = issues ? '눌러서 결과 보기' : '60초 시뮬레이션에서 문제가 없었어요';
      if (issues && !dot) tabBtn.insertAdjacentHTML('beforeend', '<span class="dot"></span>');
      if (!issues && dot) dot.remove();

      const T = RP.TIERS[p.monster.tier] || RP.TIERS.elite;
      let html = `<div class="sim-top">
        <div><b>${r.perMin.toFixed(0)}</b><span>분당 공격</span></div>
        <div><b>${r.maxIn4}</b><span>4초 안 최대</span></div>
        <div><b>${r.longest.toFixed(1)}s</b><span>가장 긴 쉼</span></div>
      </div>`;
      html += `<div class="sim-top sim-sub">
        <div><b>${r.avgCombo.toFixed(1)}</b><span>패턴당 타격</span></div>
        <div><b>${r.avgRest.toFixed(1)}s</b><span>패턴 사이 쉼</span></div>
        <div><b>${r.chains}</b><span>쉬지 않고 이어감</span></div>
      </div>`;
      html += `<div class="small muted">패턴 확인 ${r.seconds.toFixed(0)}초 · 전부 바로 전투 · 자동 플레이 · ${r.monsters.map(esc).join(', ')}${T.phases > 1 ? ` · ${T.phases}페이즈를 시간을 나눠 차례로 확인` : ''}</div>`;
      const ch = r.choice;
      if (ch && ch.picks) {
        const runCh = r.run && r.run.choice;
        const far = ch.far + (runCh ? runCh.far : 0);
        const farMelee = ch.farMelee + (runCh ? runCh.farMelee : 0);
        const near = ch.near + (runCh ? runCh.near : 0);
        const nearRanged = ch.nearRanged + (runCh ? runCh.nearRanged : 0);
        html += `<div class="sim-sec">패턴 선택 <span class="muted">· 거리·플레이어 움직임·직전 패턴을 보고 골라요</span></div>`;
        html += `<div class="small">같은 패턴 연속 <b>${ch.repeats}</b> / ${ch.picks}번`;
        if (far || near) html += ` · 섞어 쓰는 몹: 7m+에서 근접 시작 <b class="${farMelee ? 'warn' : 'ok'}">${farMelee}</b>/${far} · 붙어서 투사체 시작 ${nearRanged}/${near}`;
        if (ch.chases) html += ` · 쫓아간 뒤 공격 ${ch.chases}`;
        html += '</div>';
        if (ch.why.length) html += `<div class="small muted">고른 이유: ${ch.why.map(([w, c]) => `${esc(w)} ${c}`).join(' · ')}</div>`;
        const outran = ch.outran + (runCh ? runCh.outran : 0);
        if (outran) html += `<div class="small muted">플레이어가 멀리 빠져서 근접이 빗나감 ${outran}번 (회피 성공, 경고 아님)</div>`;
      }
      const run = r.run;
      if (run) {
        const stage = run.stage === 'arena' ? '보스 방' : '필드';
        html += `<div class="sim-sec">${stage} 실전 ${run.cleared ? `<b class="ok">${run.clearTime.toFixed(0)}초에 클리어</b>` : `<b class="warn">${run.seconds.toFixed(0)}초 안에 못 깸</b>`} <span class="muted">· 자동 플레이어가 걸어가서 패링·반격</span></div>`;
        html += '<table class="dist-table sim-dist"><tr><th>공격 시작 거리</th><th>횟수</th><th>투사체 속도</th><th>최대 비행</th></tr>';
        for (const b of run.byDist) {
          if (!b.count) continue;
          html += `<tr><th>${esc(b.label)}</th><td>${b.count}${b.off ? ` <small class="muted">(화면 밖 ${b.off})</small>` : ''}</td><td>${b.vMin != null ? `${b.vMin.toFixed(1)}~${b.vMax.toFixed(1)} m/s` : '—'}</td><td>${b.tbMax ? `${+b.tbMax.toFixed(2)}박` : '—'}</td></tr>`;
        }
        html += '</table>';
        const far = run.byDist.slice(2).reduce((s, b) => s + b.ranged, 0); // 7~12m, 12m+
        html += `<div class="small muted">${far ? `멀리(7m+)서 쏜 공격 ${far}번도 비행을 늘려서 박 위에 도착했어요` : '7m 넘게 떨어져서 쏜 공격은 없었어요'}${run.offScreen ? ` · 화면 밖에서 시작한 공격 ${run.offScreen}번 (화면 가장자리에 ▶ 표시)` : ''}</div>`;
        if (run.speedWarn || run.rangeWarn) html += `<div class="small warn">⚠ 실전에서 속도 경고 ${run.speedWarn || 0} · 사거리 경고 ${run.rangeWarn || 0}</div>`;
      }
      if (r.monsters.length > 1) {
        html += r.overlap
          ? `<div class="small warn">⚠ 몬스터끼리 타격이 반 박 안으로 붙은 곳 ${r.overlap}번</div>`
          : '<div class="small ok">✓ 여러 마리여도 타격이 겹치지 않아요 (박 예약)</div>';
      }
      const maxU = Math.max(1, ...mine.map((mv) => r.moveUse[mv.id] || 0));
      if (!curIn) html += '<div class="small muted">편집 중인 몬스터는 소환 목록에 없어서 패턴별 사용 횟수는 생략했어요</div>';
      for (const mv of curIn ? mine : []) {
        const c = r.moveUse[mv.id] || 0;
        const w = r.moveWarn[mv.id];
        html += `<button class="bar-row sim-move${mv.id === app.selectedMoveId ? ' sel' : ''}" data-id="${mv.id}"><span>${esc(mv.name)}${T.phases > 1 ? ` <small>P${mv.minPhase}</small>` : ''}</span><div class="bar"><i style="width:${(c / maxU) * 100}%"></i></div><span class="n">${w ? '⚠' : ''}${c}</span></button>`;
      }
      if (unused.length) {
        html += `<div class="small warn">∅ 1분 동안 안 나온 패턴: ${unused.map((mv) => esc(mv.name)).join(', ')} — 쿨타임을 줄이거나 가중치를 올려보세요</div>`;
      }
      for (const mv of warnMoves) html += `<div class="small warn">⚠ ${esc(mv.name)}: ${esc(r.moveWarn[mv.id].msg)}</div>`;
      if (otherWarn) html += `<div class="small warn">⚠ 같이 나온 몬스터 패턴 경고 ${otherWarn}개</div>`;
      box.innerHTML = html;
      box.querySelectorAll('.sim-move').forEach((b) => b.addEventListener('click', () => { app.selectMove(b.dataset.id); b.blur(); }));
      this.refreshMoves();
    },

    showMoveGenResult(r, ms) {
      const p = this.app.project;
      const s = p.settings;
      const T = RP.TIERS[p.monster.tier] || RP.TIERS.elite;
      let html = `<div><b>패턴 ${r.moves.length}개</b> 생성 · ${T.label} · Lv${s.genDifficulty} · 시드 ${s.genSeed} · ${ms}ms</div>`;
      html += `<div class="muted">곡 리듬 패턴 ${r.rhythm != null ? r.rhythm : r.moves.length}개 (리듬 덩어리 ${r.groups}개 → 모양 ${r.candidates}개 중) + 거리·상황 패턴 ${r.added || 0}개${r.kept ? ` · 직접 만든 패턴 ${r.kept}개 유지` : ''}</div>`;
      $('genResult').innerHTML = html;
    },

    // ---- 탭 ----
    // 테스트 화면 ↔ 패턴 편집기 높이 (끌기 · 더블클릭 · 기억)
    onPlayChange() {},
    toggleGenPop() {},
    initSplitter() {
      const stage = document.querySelector('.stage');
      const bar = $('splitter');
      const KEY = 'rp-edit-h';
      // 편집기 최대 높이 = 왼쪽 높이 − 막대들(테스트·편집 바, 패턴 목록, 안내줄) − 테스트 화면 최소 260px
      const maxH = () => {
        let fixed = 0;
        for (const el of stage.children) {
          if (el.classList.contains('move-wrap') || el.classList.contains('timeline-wrap') || el.classList.contains('game-wrap')) continue;
          const cs = getComputedStyle(el);
          if (cs.position === 'absolute' || cs.display === 'none') continue;
          fixed += el.offsetHeight;
        }
        return Math.max(150, stage.clientHeight - fixed - 260);
      };
      const apply = (h, save) => {
        h = Math.round(Math.min(maxH(), Math.max(150, h)));
        stage.style.setProperty('--edit-h', h + 'px');
        if (save) { try { localStorage.setItem(KEY, String(h)); } catch (e) { /* 저장 불가 */ } }
        window.dispatchEvent(new Event('resize'));
        return h;
      };
      let saved = 0;
      try { saved = +localStorage.getItem(KEY) || 0; } catch (e) { /* 저장 불가 */ }
      const def = () => Math.round(stage.clientHeight * 0.42);
      apply(saved || def(), false);
      let drag = null;
      bar.addEventListener('pointerdown', (e) => {
        drag = { y: e.clientY, h: parseFloat(getComputedStyle(stage).getPropertyValue('--edit-h')) || def() };
        bar.setPointerCapture(e.pointerId);
        bar.classList.add('drag');
        e.preventDefault();
      });
      bar.addEventListener('pointermove', (e) => { if (drag) apply(drag.h - (e.clientY - drag.y), false); });
      const end = () => {
        if (!drag) return;
        drag = null;
        bar.classList.remove('drag');
        beforePlay = 0; // 재생 중에 직접 끌었으면 그 높이를 유지
        apply(parseFloat(getComputedStyle(stage).getPropertyValue('--edit-h')), true);
      };
      bar.addEventListener('pointerup', end);
      bar.addEventListener('pointercancel', end);
      bar.addEventListener('dblclick', () => {
        const cur = parseFloat(getComputedStyle(stage).getPropertyValue('--edit-h')) || def();
        const big = Math.round(stage.clientHeight * 0.6);
        apply(cur < big - 20 ? big : 190, true);
      });
      // 재생 중: 편집기를 줄여 테스트 화면을 크게 (멈추면 내가 정한 높이로 돌아옴)
      let beforePlay = 0;
      this.onPlayChange = (playing) => {
        if (drag) return;
        const cur = parseFloat(getComputedStyle(stage).getPropertyValue('--edit-h')) || def();
        if (playing) {
          if (!this.app.isAI || cur <= 190) { beforePlay = 0; return; }
          beforePlay = cur;
          apply(170, false);
        } else if (beforePlay) {
          apply(beforePlay, false);
          beforePlay = 0;
        }
      };
      window.addEventListener('resize', () => {
        const cur = parseFloat(getComputedStyle(stage).getPropertyValue('--edit-h'));
        const max = maxH();
        if (cur > max + 0.5) {
          stage.style.setProperty('--edit-h', max + 'px');
          requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); // 캔버스 크기 다시 맞춤
        }
      });
    },
    initTabs() {
      document.querySelectorAll('.tabs button[data-tab]').forEach((b) =>
        b.addEventListener('click', () => { this.showTab(b.dataset.tab); b.blur(); })
      );
      document.querySelectorAll('a[data-goto]').forEach((a) =>
        a.addEventListener('click', (e) => { e.preventDefault(); this.showTab(a.dataset.goto); })
      );
      let saved = 'pattern';
      try { saved = localStorage.getItem(TAB_KEY) || 'pattern'; } catch (e) { /* 저장 불가 */ }
      this.showTab(saved);
    },
    showTab(name) {
      let fold = null;
      if (name === 'player' || name === 'tempo' || name === 'weapon') { fold = name; name = 'settings'; }
      if (!document.querySelector(`.tab-body[data-tab="${name}"]`)) name = 'pattern';
      if (fold) {
        const d = document.querySelector(`details[data-fold="${fold}"]`);
        if (d) { d.open = true; setTimeout(() => d.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0); }
      }
      document.querySelectorAll('.tabs button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
      document.querySelectorAll('.tab-body[data-tab]').forEach((d) => { d.hidden = d.dataset.tab !== name; });
      this.tab = name;
      try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* 저장 불가 */ }
    },

    // ---- 몬스터 프리셋 ----
    customPresets() {
      try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '[]'); } catch (e) { return []; }
    },
    initPresets() {
      const p = this.app.project;
      $('selPreset').addEventListener('change', (e) => {
        const v = e.target.value;
        if (!v) return;
        const [kind, idx] = v.split(':');
        const src = kind === 'b' ? RP.MONSTER_PRESETS[+idx] : this.customPresets()[+idx];
        if (!src) return;
        const app = this.app;
        if (app.player.playing) app.player.pause();
        const before = p.snapshotNotes();
        p.setMonster(src);
        p.pushUndo(before);
        app.selectedId = null;
        app.selectedMoveId = p.monster.moves.length ? p.monster.moves[0].id : null;
        p.changed('monster');
        p.changed('moves');
        this.refreshMonster();
        this.refreshGenerator();
        app.game.reset(app.player.now(), true);
        this.toast(`"${p.monster.name}" 프리셋을 적용했어요 (패턴 ${p.monster.moves.length}개)`);
      });
      $('btnPresetSave').addEventListener('click', () => {
        const list = this.customPresets();
        let name = (p.monster.name || '내 몬스터').trim();
        if (RP.MONSTER_PRESETS.some((b) => b.name === name)) name += ' (수정)';
        const data = JSON.parse(JSON.stringify(p.monster));
        data.name = name;
        p.monster.name = name;
        const i = list.findIndex((x) => x.name === name);
        if (i >= 0) list[i] = data; else list.push(data);
        try { localStorage.setItem(PRESET_KEY, JSON.stringify(list)); } catch (e) { /* 저장 불가 */ }
        this.refreshMonster();
        this.refreshPresets(`c:${i >= 0 ? i : list.length - 1}`);
        this.toast(`"${name}" 프리셋을 저장했어요`);
      });
      $('btnPresetDel').addEventListener('click', () => {
        const v = $('selPreset').value;
        if (!v.startsWith('c:')) { this.toast('직접 저장한 프리셋만 지울 수 있어요'); return; }
        const list = this.customPresets();
        const [gone] = list.splice(+v.slice(2), 1);
        try { localStorage.setItem(PRESET_KEY, JSON.stringify(list)); } catch (e) { /* 저장 불가 */ }
        this.refreshPresets('');
        if (gone) this.toast(`"${gone.name}" 프리셋을 지웠어요`);
      });
      this.refreshPresets('');
    },
    refreshPresets(selected) {
      const sel = $('selPreset');
      const name = this.app.project.monster.name;
      const custom = this.customPresets();
      let html = '<option value="">— 프리셋 불러오기 —</option><optgroup label="기본">';
      RP.MONSTER_PRESETS.forEach((b, i) => { html += `<option value="b:${i}">${esc(b.name)}</option>`; });
      html += '</optgroup>';
      if (custom.length) {
        html += '<optgroup label="내 프리셋">';
        custom.forEach((c, i) => { html += `<option value="c:${i}">${esc(c.name)}</option>`; });
        html += '</optgroup>';
      }
      sel.innerHTML = html;
      if (selected != null) sel.value = selected;
      else {
        const bi = RP.MONSTER_PRESETS.findIndex((b) => b.name === name);
        const ci = custom.findIndex((c) => c.name === name);
        sel.value = ci >= 0 ? `c:${ci}` : bi >= 0 ? `b:${bi}` : '';
      }
    },

    // ---- 자동 생성 ----
    initGenerator() {
      const app = this.app;
      const p = app.project;
      {
        const sel = $('genDiff');
        for (const k of Object.keys(RP.DIFFICULTIES)) {
          const o = document.createElement('option');
          o.value = k;
          o.textContent = `${k}. ${RP.DIFFICULTIES[k].label}`;
          sel.appendChild(o);
        }
        sel.addEventListener('change', (e) => { p.settings.genDifficulty = +e.target.value; p.changed('settings'); e.target.blur(); });
      }
      // 몬스터 등급 (몬스터 탭)
      const tbx = $('tierButtons');
      for (const k of RP.TIER_ORDER) {
        const T = RP.TIERS[k];
        const b = document.createElement('button');
        b.dataset.tier = k;
        b.textContent = T.label;
        b.title = T.desc;
        b.addEventListener('click', () => { this.setTier(k); b.blur(); });
        tbx.appendChild(b);
      }
      $('genSeed').addEventListener('change', (e) => {
        const v = parseInt(e.target.value, 10);
        if (v > 0) { p.settings.genSeed = v; p.changed('settings'); }
      });
      $('btnSeed').addEventListener('click', (e) => {
        e.currentTarget.blur();
        if (!app.analysis) { this.toast('먼저 음악을 불러와 주세요'); return; }
        p.settings.genSeed = 1 + Math.floor(Math.random() * 99999);
        p.changed('settings');
        app.generate();
      });
      $('genDensity').addEventListener('input', (e) => { p.settings.genDensity = +e.target.value; this.refreshGenerator(); });
      $('genDensity').addEventListener('change', () => p.changed('settings'));
      $('genMelee').addEventListener('input', (e) => { p.monster.meleeRatio = +e.target.value; this.refreshGenerator(); });
      $('genMelee').addEventListener('change', () => p.changed('monster'));
      $('genAggr').addEventListener('input', (e) => { p.monster.aggression = +e.target.value; this.refreshGenerator(); });
      $('genAggr').addEventListener('change', () => p.changed('monster'));
      const tc = $('genTypes');
      for (const k of RP.NOTE_ORDER) {
        const T = RP.NOTE_TYPES[k];
        const l = document.createElement('label');
        l.title = T.desc;
        l.innerHTML = `<input type="checkbox" data-type="${k}"><span class="sw" style="background:${T.color}"></span>${T.label}`;
        l.querySelector('input').addEventListener('change', (e) => {
          const set = new Set(p.monster.allowedTypes || RP.NOTE_ORDER);
          if (e.target.checked) set.add(k); else set.delete(k);
          p.monster.allowedTypes = RP.NOTE_ORDER.filter((x) => set.has(x));
          p.changed('monster');
        });
        tc.appendChild(l);
      }
      $('genRange').addEventListener('change', (e) => { p.settings.genRange = e.target.value; p.changed('settings'); });
      $('genKeep').addEventListener('change', (e) => { p.settings.genKeepManual = e.target.checked; p.changed('settings'); });
      $('btnGenerate').addEventListener('click', (e) => { e.currentTarget.blur(); app.generate(); });
      $('btnGenerate2').addEventListener('click', (e) => { e.currentTarget.blur(); app.generate(); });
      const pop = $('genPop');
      const place = () => {
        const r = $('btnGenMenu').getBoundingClientRect();
        pop.style.top = Math.round(r.bottom + 6) + 'px';
        pop.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth))) + 'px';
        // 아래 공간이 모자라면 버튼 위로
        if (r.bottom + 6 + pop.offsetHeight > window.innerHeight - 8) pop.style.top = Math.max(8, Math.round(r.top - 6 - pop.offsetHeight)) + 'px';
      };
      this.toggleGenPop = (show) => {
        show = show == null ? pop.hidden : show;
        pop.hidden = !show;
        $('btnGenMenu').classList.toggle('active', show);
        if (show) place();
      };
      $('btnGenMenu').addEventListener('click', (e) => { e.currentTarget.blur(); this.toggleGenPop(); });
      $('genPopClose').addEventListener('click', () => this.toggleGenPop(false));
      document.addEventListener('mousedown', (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== $('btnGenMenu')) this.toggleGenPop(false); });
      document.addEventListener('keydown', (e) => { if (!pop.hidden && e.code === 'Escape') { e.stopPropagation(); e.preventDefault(); this.toggleGenPop(false); } }, true);
      window.addEventListener('resize', () => { if (!pop.hidden) place(); });
      $('btnValidate').addEventListener('click', () => {
        const v = app.runValidation();
        if (!v) { this.toast('먼저 음악을 불러와 주세요'); return; }
        this.toast(v.ids.size ? `경고 ${v.ids.size}개 — 목록을 눌러 확인하세요` : '문제없어요. 몬스터가 모든 노트를 소화할 수 있어요');
      });
    },
    // 등급을 바꾸면 사용할 노트도 그 등급 기본값으로 (이후 직접 바꿀 수 있음)
    setTier(k) {
      const p = this.app.project;
      const T = RP.TIERS[k];
      if (!T || p.monster.tier === k) { this.refreshGenerator(); return; }
      p.monster.tier = k;
      p.monster.allowedTypes = T.types.slice();
      p.monster.hp = T.hp;
      p.changed('monster');
      if (T.stage && p.settings.stage !== T.stage) {
        p.settings.stage = T.stage;
        p.changed('settings');
        this.refreshStage();
      }
      this.refreshMonster();
      this.refreshGenerator();
      this.refreshMoves();
      this.app.game.reset(this.app.player.now(), true);
      const stageLabel = p.settings.stage === 'arena' ? '보스 방' : '필드';
      this.toast(`등급: ${T.label} — 체력 ${T.hp}, 노트 ${T.types.map((t) => RP.NOTE_TYPES[t].label).join('·')}${this.app.isAI ? ` · ⚡ 패턴 생성하면 ${T.moveCount}개 · 무대 ${stageLabel}` : ''}`);
    },
    refreshGenerator() {
      const p = this.app.project;
      const s = p.settings;
      const m = p.monster;
      const tier = RP.TIERS[m.tier] ? m.tier : 'boss';
      document.querySelectorAll('#tierButtons button').forEach((b) => b.classList.toggle('active', b.dataset.tier === tier));
      $('tierDesc').textContent = RP.TIERS[tier].desc;
      $('genDiff').value = s.genDifficulty;
      this.setVal('genSeed', s.genSeed);
      $('genDensity').value = s.genDensity;
      $('genDensityVal').textContent = `×${(+s.genDensity).toFixed(1)}`;
      const style = RP.STYLES[m.style] ? m.style : 'mixed';
      document.querySelectorAll('#styleButtons button').forEach((b) => b.classList.toggle('active', b.dataset.style === style));
      $('styleDesc').textContent = STYLE_DESC[style];
      const size = RP.SIZES[m.size] ? m.size : 'medium';
      const loco = m.locomotion === 'flying' ? 'flying' : 'ground';
      document.querySelectorAll('#sizeButtons button').forEach((b) => b.classList.toggle('active', b.dataset.size === size));
      document.querySelectorAll('#locoButtons button').forEach((b) => b.classList.toggle('active', b.dataset.loco === loco));
      $('kindSummary').textContent = `${RP.TIERS[tier].label} · ${RP.SIZES[size].label} ${loco === 'flying' ? '비행' : '지상'} · ${RP.STYLES[style]}`;
      $('sizeDesc').textContent = `${RP.SIZES[size].desc}${loco === 'flying' ? ' · 비행: 떠 있다가 급강하, 점프한 플레이어를 요격' : ''}`;
      $('genMeleeRow').hidden = style !== 'mixed';
      $('genMelee').value = m.meleeRatio;
      $('genMeleeVal').textContent = `근접 ${Math.round(m.meleeRatio * 100)}% · 투사체 ${Math.round((1 - m.meleeRatio) * 100)}%`;
      $('genAggr').value = m.aggression;
      $('genAggrVal').textContent = `${Math.round(m.aggression * 100)}%`;
      const types = new Set(m.allowedTypes || RP.NOTE_ORDER);
      document.querySelectorAll('#genTypes input').forEach((i) => { i.checked = types.has(i.dataset.type); });
      $('genRange').value = s.genRange;
      $('genKeep').checked = !!s.genKeepManual;
      $('genKeepMoves').checked = !!s.genKeepMoves;
    },
    showGenResult(r, v, ms) {
      const s = this.app.project.settings;
      const parts = RP.NOTE_ORDER.filter((k) => r.byType[k]).map((k) => `${RP.NOTE_TYPES[k].label} ${r.byType[k]}`);
      const T = RP.TIERS[this.app.project.monster.tier] || RP.TIERS.boss;
      let html = `<div><b>노트 ${r.count}개</b> 생성 · ${T.label} · Lv${s.genDifficulty} · 시드 ${s.genSeed} · ${ms}ms</div>`;
      if (parts.length) html += `<div class="muted">${parts.join(' · ')}</div>`;
      if (r.removed) html += `<div class="muted">소화할 수 없는 노트 ${r.removed}개는 자동으로 뺐어요</div>`;
      $('genResult').innerHTML = html;
    },

    // ---- 검증 ----
    sortedWarnNotes() {
      const app = this.app;
      const p = app.project;
      if (!this.lastVal) return [];
      return p.notes.filter((n) => this.lastVal.ids.has(n.id) && app.warnInfo.has(n.id));
    },
    refreshValidation(v) {
      this.lastVal = v;
      const app = this.app;
      const p = app.project;
      const badge = $('warnBadge');
      const sum = $('valSummary');
      const list = $('warnList');
      const tabBtn = document.querySelector('.tabs button[data-tab="pattern"]');
      const dot = tabBtn.querySelector('.dot');
      if (!v) {
        badge.hidden = true;
        sum.className = 'small muted';
        sum.textContent = '음악을 불러오면 자동으로 검사해요';
        list.innerHTML = '';
        if (dot) dot.remove();
        return;
      }
      const cnt = v.ids.size;
      badge.hidden = !p.notes.length;
      badge.classList.toggle('ok', !cnt);
      badge.innerHTML = cnt ? `⚠<span class="bl"> 경고</span> ${cnt}` : '✓<span class="bl"> 검증 통과</span>';
      badge.title = cnt ? '눌러서 첫 경고로 이동' : '몬스터가 모든 노트를 소화할 수 있어요';
      if (cnt && !dot) tabBtn.insertAdjacentHTML('beforeend', '<span class="dot"></span>');
      if (!cnt && dot) dot.remove();

      if (!p.notes.length) {
        sum.className = 'small muted';
        sum.textContent = '노트가 없어요. ⚡ 자동 생성을 누르거나 레인을 클릭해 찍어보세요.';
        list.innerHTML = '';
        return;
      }
      if (!cnt) {
        sum.className = 'small ok';
        sum.textContent = `✓ 노트 ${p.notes.length}개 모두 몬스터가 소화할 수 있어요`;
        list.innerHTML = '';
        return;
      }
      const parts = [];
      if (v.speedWarn) parts.push(`투사체 속도 ${v.speedWarn}`);
      if (v.rangeWarn) parts.push(`근접 사거리 ${v.rangeWarn}`);
      sum.className = 'small warn';
      sum.textContent = `⚠ 경고 ${cnt}개${parts.length ? ` (${parts.join(' · ')})` : ''} — 눌러서 해당 노트로 이동`;
      const notes = this.sortedWarnNotes();
      let html = '';
      for (const n of notes.slice(0, MAX_WARN_ITEMS)) {
        const T = RP.NOTE_TYPES[n.type];
        html += `<button class="warn-item${n.id === app.selectedId ? ' sel' : ''}" data-id="${n.id}">
          <span class="sw" style="background:${T.color}"></span>
          <span><span class="w-pos">${esc(p.formatBeat(n.beat))}</span> · ${T.label} · ${RP.ATTACKS[n.attack]}
          <span class="w-msg">${esc(app.warnInfo.get(n.id))}</span></span></button>`;
      }
      if (notes.length > MAX_WARN_ITEMS) html += `<div class="warn-more">… 외 ${notes.length - MAX_WARN_ITEMS}개</div>`;
      list.innerHTML = html;
      list.querySelectorAll('.warn-item').forEach((b) =>
        b.addEventListener('click', () => { this.jumpToNote(+b.dataset.id); b.blur(); })
      );
      this.refreshSelection(false);
    },
    jumpToNote(id) {
      const app = this.app;
      const p = app.project;
      const n = p.getNote(id);
      if (!n) return;
      const tm = p.noteTiming(n);
      if (app.player.playing) app.player.pause();
      app.seek(Math.max(0, tm.windup - p.spb));
      app.timeline.ensureVisible(tm.hit);
      app.select(id);
    },

    // ---- 패턴 요약 ----
    refreshStats() {
      const app = this.app;
      const p = app.project;
      const box = $('patternStats');
      const notes = p.notes;
      if (!notes.length) {
        box.innerHTML = '<div class="empty">아직 노트가 없어요.</div>';
        return;
      }
      const by = {};
      let melee = 0;
      let auto = 0;
      for (const n of notes) {
        by[n.type] = (by[n.type] || 0) + 1;
        if (n.attack === 'melee') melee++;
        if (n.auto) auto++;
      }
      const ranged = notes.length - melee;
      const dur = p.song.duration || app.player.duration || 0;
      const npm = dur > 0 ? (notes.length / dur) * 60 : 0;
      const maxT = Math.max(...Object.values(by));
      let html = `<div class="stat-top">
        <div><b>${notes.length}</b><span>노트</span></div>
        <div><b>${npm.toFixed(0)}</b><span>분당 공격</span></div>
        <div><b>${auto}</b><span>자동 생성 · 직접 ${notes.length - auto}</span></div>
      </div>`;
      for (const k of RP.NOTE_ORDER) {
        const T = RP.NOTE_TYPES[k];
        const c = by[k] || 0;
        html += `<div class="bar-row"><span>${T.label}</span><div class="bar"><i style="width:${(c / maxT) * 100}%;background:${T.color}"></i></div><span class="n">${c}</span></div>`;
      }
      const mp = (melee / notes.length) * 100;
      html += `<div class="split"><div class="m" style="width:${mp}%"></div><div class="r" style="width:${100 - mp}%"></div></div>
        <div class="split-label"><span>근접 ${melee} (${mp.toFixed(0)}%)</span><span>투사체 ${ranged} (${(100 - mp).toFixed(0)}%)</span></div>`;
      box.innerHTML = html;
    },

    scaleBpm(f) {
      const p = this.app.project;
      const before = p.snapshotNotes();
      p.grid.bpm = +(p.grid.bpm * f).toFixed(3);
      // 노트가 같은 시각에 머물도록 박 위치도 함께 변환
      for (const n of p.notes) {
        n.beat *= f;
        if (n.len) n.len *= f;
      }
      p.pushUndo(before);
      p.changed('grid');
    },

    refreshAll() {
      this.refreshMode();
      this.refreshGrid();
      this.refreshTool();
      this.refreshMoves();
      this.refreshSelection(true);
      this.refreshMonster();
      this.refreshSettings();
      this.refreshGenerator();
      this.refreshPresets();
      this.refreshSpawn();
      this.refreshStage();
      this.refreshStats();
      const has = this.app.hasSong();
      if (this.app.isAI) this.refreshSim(has ? this.app.simResult : null);
      else this.refreshValidation(has ? this.lastVal : null);
    },

    onProjectChanged(kind) {
      if (kind === 'all') return this.refreshAll();
      if (kind === 'mode') { this.refreshAll(); return; }
      if (kind === 'grid') { this.refreshGrid(); this.refreshMonsterInfo(); this.refreshSelection(true); this.refreshStats(); this.refreshMoveProps(); }
      // 되돌리기는 'notes'로 알려오므로 패턴 목록도 같이 갱신
      if (kind === 'notes') { this.refreshSelection(false); this.refreshStats(); this.refreshMoves(); }
      if (kind === 'moves') { this.refreshMoves(); this.refreshSelection(false); }
      if (kind === 'monster') { this.refreshMonsterInfo(); this.refreshGenerator(); this.refreshSpawn(); this.refreshMoves(); }
      if (kind === 'settings') { this.refreshSettings(); this.refreshGenerator(); this.refreshStage(); this.refreshSpawn(); }
      if (kind === 'spawn') this.refreshSpawn();
    },

    setVal(id, v) {
      const el = $(id);
      if (document.activeElement !== el) el.value = v;
    },

    refreshGrid() {
      const app = this.app;
      const p = app.project;
      this.setVal('inBpm', p.grid.bpm);
      this.setVal('inOffset', +(p.grid.offset * 1000).toFixed(1));
      $('selBpb').value = p.grid.beatsPerBar;
      const has = app.hasSong() && p.song.name;
      $('songName').textContent = has ? `${p.song.name} (${fmtTime(p.song.duration)})` : '음악 없음';
      $('songChip').innerHTML = has
        ? `<span class="name" title="${esc(p.song.name)}">${esc(p.song.name.replace(/\.[^.]+$/, ''))}</span><span class="bpm">${+(+p.grid.bpm).toFixed(2)} BPM</span>`
        : '<span class="muted">음악 없음</span>';
      const an = app.analysis;
      const c = $('tempoCands');
      c.innerHTML = '';
      if (an) {
        const s = document.createElement('span');
        s.textContent = `자동 분석 ${an.bpm} BPM · 다른 후보 `;
        c.appendChild(s);
        for (const b of an.candidates.slice(1)) {
          const btn = document.createElement('button');
          btn.textContent = b;
          btn.title = '이 BPM으로 바꾸기 (첫 박 위치는 그대로)';
          btn.addEventListener('click', () => { p.grid.bpm = b; p.changed('grid'); });
          c.appendChild(btn);
        }
      }
    },

    refreshTool() {
      document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === this.app.tool));
    },

    refreshTap() {
      const app = this.app;
      $('tapBpm').value = app.tapBpm ? app.tapBpm.toFixed(1) : '-';
      $('btnTapApply').disabled = !app.tapBpm;
    },

    refreshSelection(force) {
      const app = this.app;
      const p = app.project;
      const box = $('noteProps');
      const sel = app.getSelectedNote();
      const n = sel ? sel.note : null;
      const mv = sel ? sel.move : null;
      if (!n && app.selectedId != null) app.selectedId = null; // 되돌리기 등으로 사라진 노트
      $('noteCard').hidden = !n && app.isAI; // 노트를 고르면 나타남 (방법은 아래 안내줄)
      document.querySelectorAll('.warn-item').forEach((b) => b.classList.toggle('sel', +b.dataset.id === app.selectedId));
      if (!force && box.contains(document.activeElement) && box.dataset.id === String(app.selectedId)) {
        const pos = $('np_pos');
        if (pos && n) pos.textContent = this.posText(n, mv);
        return;
      }
      box.dataset.id = n ? n.id : '';
      if (!n) {
        box.innerHTML = app.isAI
          ? '<div class="empty">선택된 노트가 없어요.<br>아래 패턴 편집기의 근접 공격·투사체 레인을 클릭하면 지금 고른 종류의 노트가 패턴에 들어가요.</div>'
          : '<div class="empty">선택된 노트가 없어요.<br>타임라인의 근접 공격·투사체 레인을 클릭하면 지금 고른 종류의 노트가 생기고, 노트를 클릭하면 여기서 고칠 수 있어요.</div>';
        return;
      }
      const T = RP.NOTE_TYPES[n.type];
      const opt = (obj, cur) => Object.keys(obj).map((k) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${typeof obj[k] === 'string' ? obj[k] : obj[k].label}</option>`).join('');
      const warn = !mv && app.warnInfo && app.warnInfo.has(n.id) ? app.warnInfo.get(n.id) : null;
      const auto = mv ? mv.auto : n.auto;
      box.innerHTML = `
        <div class="np-head"><span class="sw" style="background:${T.color}"></span><span class="tname">노트 · ${T.label}</span>
          <span class="tag ${auto ? 'auto' : ''}">${mv ? esc(mv.name) : n.auto ? '자동 생성' : '직접 찍음'}</span>
          <span class="np-act"><button id="np_dup" class="icon-btn" title="노트 복제 (Ctrl+D)">⧉</button><button id="np_del" class="icon-btn del-btn" title="노트 삭제 (Del · 우클릭)">🗑</button></span></div>
        <div class="np-pos" id="np_pos">${this.posText(n, mv)}</div>
        ${warn ? `<div class="np-warn">⚠ ${esc(warn)}</div>` : ''}
        ${!mv && n.auto && n.reason ? `<div class="np-reason"><span class="muted">근거</span> ${esc(n.reason)}</div>` : ''}
        <div class="grid2">
          ${mv ? `<label>위치 (박)<input id="np_beat" type="number" step="0.25" min="0" value="${+n.beat.toFixed(4)}"></label>` : ''}
          <label>종류<select id="np_type">${opt(RP.NOTE_TYPES, n.type)}</select></label>
          <label>공격<select id="np_attack">${opt(RP.ATTACKS, n.attack)}</select></label>
          ${T.hasLen ? `<label>길이 (박)<input id="np_len" type="number" step="0.25" min="0.125" value="${+n.len.toFixed(4)}"></label>` : ''}
          ${n.type === 'special' ? `<label>특수키<select id="np_key">${opt(RP.SPECIAL_KEYS, n.key)}</select></label>` : ''}
          ${n.type === 'roll' ? `<label>필요 연타 (0=자동 ${Math.max(2, Math.round(n.len * 4))})<input id="np_hits" type="number" min="0" step="1" value="${n.hits}"></label>` : ''}
          ${mv && n.attack === 'melee' ? `<label title="타격을 넣으려고 몸이 어떻게 움직이나${n.motion && n.motion !== 'none' ? ' — ' + esc(RP.MOTIONS[n.motion].desc) + (RP.MOTIONS[n.motion].maxDist ? ' · 최대 ' + RP.MOTIONS[n.motion].maxDist + 'm' : '') : ''}">동작<select id="np_motion">${opt(RP.MOTIONS, n.motion || 'none')}</select></label>` : ''}
          ${mv ? `<label class="check checkpad" title="그 박에 플레이어가 공중이면 빗나감 (하단·돌진·땅 파동)"><input type="checkbox" id="np_jump" ${n.jumpable ? 'checked' : ''}> ⤒ 점프로 피함</label>` : ''}
        </div>
        `;
      const edit = (fn) => {
        const before = p.snapshotNotes();
        fn(n);
        p.normalizeNote(n);
        p.pushUndo(before);
        if (mv) {
          mv.auto = false;
          RP.normalizeMove(mv);
          p.changed('moves');
          return;
        }
        n.auto = false;
        p.sortNotes();
        p.changed('notes');
      };
      if ($('np_beat')) $('np_beat').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v >= 0) edit((x) => { x.beat = v; }); });
      $('np_type').addEventListener('change', (e) => { edit((x) => { x.type = e.target.value; }); this.refreshSelection(true); });
      $('np_attack').addEventListener('change', (e) => { edit((x) => { x.attack = e.target.value; }); this.refreshSelection(true); });
      if ($('np_len')) $('np_len').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v > 0) edit((x) => { x.len = v; }); });
      if ($('np_key')) $('np_key').addEventListener('change', (e) => { app.specialKey = e.target.value; edit((x) => { x.key = e.target.value; }); });
      if ($('np_hits')) $('np_hits').addEventListener('change', (e) => { const v = parseInt(e.target.value, 10); if (v >= 0) edit((x) => { x.hits = v; }); });
      if ($('np_motion')) $('np_motion').addEventListener('change', (e) => { edit((x) => { x.motion = e.target.value; if (x.motion === 'dash') x.jumpable = true; }); this.refreshSelection(true); });
      if ($('np_jump')) $('np_jump').addEventListener('change', (e) => edit((x) => { x.jumpable = e.target.checked; }));
      $('np_dup').addEventListener('click', () => app.duplicateNote(n.id));
      $('np_del').addEventListener('click', () => app.deleteNote(n.id));
    },

    posText(n, mv) {
      const p = this.app.project;
      if (mv) {
        const lead = RP.leadBeats(n, p.monster);
        return `패턴 시작 +${+n.beat.toFixed(3)}박 · ${RP.ATTACKS[n.attack]} · 선딜 ${+lead.toFixed(2)}박 전부터`;
      }
      const tm = p.noteTiming(n);
      return `${p.formatBeat(n.beat)} · ${tm.hit.toFixed(2)}초 · ${RP.ATTACKS[n.attack]}`;
    },

    refreshMonster() {
      const m = this.app.project.monster;
      for (const [key, , type] of MONSTER_FIELDS) this.setVal('m_' + key, type === 'list' ? (m[key] || []).slice(1).join(', ') : m[key]);
      const T = RP.TIERS[m.tier] || RP.TIERS.elite;
      document.querySelectorAll('#monsterFields .phase-only').forEach((el) => { el.hidden = T.phases < 2; });
      // 공격 방식에 안 쓰는 스탯 묶음은 숨김
      document.querySelectorAll('#monsterFields .fgroup[data-needs]').forEach((el) => { el.hidden = m.style !== 'mixed' && m.style !== el.dataset.needs; });
      this.refreshMonsterInfo();
    },

    // 유지 거리 전체에서 투사체 속도가 허용 범위 안에 들어오는 비행 시간 범위
    recommendTravel() {
      const p = this.app.project;
      const m = p.monster;
      const spb = p.spb;
      if (!(m.projSpeedMax > 0) || !(m.projSpeedMin > 0)) return null;
      const lo = m.preferredMax / m.projSpeedMax / spb; // 이보다 짧으면 먼 거리에서 너무 빠름
      const hi = m.preferredMin / m.projSpeedMin / spb; // 이보다 길면 가까운 거리에서 너무 느림
      if (lo > hi) return { ok: false, lo, hi };
      // 1/4박 단위로 가운데 값 제안
      let suggest = Math.round(((lo + hi) / 2) * 4) / 4;
      if (suggest < lo) suggest = Math.ceil(lo * 4) / 4;
      if (suggest > hi) suggest = Math.floor(hi * 4) / 4;
      return { ok: suggest >= lo - 1e-9 && suggest <= hi + 1e-9 && suggest > 0, lo, hi, suggest };
    },

    refreshMonsterInfo() {
      const p = this.app.project;
      const m = p.monster;
      const spb = p.spb;
      const travel = m.travelBeats * spb;
      const vMin = travel > 0 ? m.preferredMin / travel : Infinity;
      const vMax = travel > 0 ? m.preferredMax / travel : Infinity;
      const okRange = vMin >= m.projSpeedMin && vMax <= m.projSpeedMax;
      const rec = this.recommendTravel();
      let html = `<div>${+(+p.grid.bpm).toFixed(2)} BPM → <b>1박 = ${spb.toFixed(3)}초</b></div>`;
      const sz = RP.SIZES[m.size] || RP.SIZES.medium;
      const cl = m.meleeRange + 0.8;
      const mf = Math.max(m.meleeRange + 2, m.farFrom || 7);
      html += `<div>거리 구간: <b style="color:${RP.BANDS.close.color}">가까이</b> ~${+cl.toFixed(1)}m · <b style="color:${RP.BANDS.mid.color}">중간</b> ~${+mf.toFixed(1)}m · <b style="color:${RP.BANDS.far.color}">멀리</b> 그 밖</div>`;
      html += `<div>${sz.label}: 몸 폭 ${+(sz.half * 2).toFixed(1)}m · 키 ${sz.height}m · 제자리 공격이 위로 ${sz.reachUp}m까지${m.locomotion === 'flying' ? ` · 비행 (높이 ${RP.FLY_HEIGHT}m)` : ''}</div>`;
      if (m.style !== 'ranged') html += `<div>근접: 선딜 ${m.meleeWindupBeats}박 = ${(m.meleeWindupBeats * spb).toFixed(3)}초</div>`;
      if (m.style === 'melee') {
        $('monsterInfo').innerHTML = html;
        return;
      }
      if (m.travelMode === 'distance') {
        // 거리마다 비행 시간이 달라짐 → 표로 보여주기
        const ds = [2, 4, 7, 10, 13, 16].filter((d) => d <= Math.max(m.attackRange || 12, m.preferredMax) + 0.01);
        html += `<div>투사체: 시전 ${m.castBeats}박 + <b>투사체 속도 항상 ${RP.projSpeedOf(m).toFixed(1)} m/s</b> — 멀면 일찍 쏘고, 플레이어 판정선에 박 위에 도착</div>`;
        html += '<table class="dist-table"><tr><th>거리</th>' + ds.map((d) => `<td>${d}m</td>`).join('') + '</tr>';
        const rows = ds.map((d) => { const b = RP.travelFor(m, d, spb); return { b, v: d / (b * spb) }; });
        html += '<tr><th>비행</th>' + rows.map((r) => `<td>${+r.b.toFixed(2)}박</td>`).join('') + '</tr>';
        html += '<tr><th>속도</th>' + rows.map((r) => `<td class="${r.v < m.projSpeedMin - 1e-6 || r.v > m.projSpeedMax + 1e-6 ? 'warn' : ''}">${r.v.toFixed(1)}</td>`).join('') + '</tr></table>';
        html += `<div class="small muted">속도 = 최소·최대의 기하평균 (${m.projSpeedMin}~${m.projSpeedMax}) · 최대 사거리 ${m.attackRange}m · 쏘기 직전 거리를 다시 재서 발사 시점을 고쳐요</div>`;
        $('monsterInfo').innerHTML = html;
        return;
      }
      html += `<div>투사체: 시전 ${(m.castBeats * spb).toFixed(3)}초 + 비행 ${travel.toFixed(3)}초 = 동작부터 패링까지 ${((m.castBeats + m.travelBeats) * spb).toFixed(3)}초</div>`;
      html += `<div>유지 거리 ${m.preferredMin}~${m.preferredMax}m의 투사체 속도 <b class="${okRange ? 'ok' : 'warn'}">${fmtNum(vMin)}~${fmtNum(vMax)} m/s</b> (허용 ${m.projSpeedMin}~${m.projSpeedMax})</div>`;
      if (rec) {
        if (!rec.ok) {
          html += `<div class="bad">⚠ 유지 거리 폭이 너무 넓어서 어떤 비행 시간으로도 허용 속도를 지킬 수 없어요. 유지 거리를 좁히거나 허용 속도 범위를 넓혀주세요.</div>`;
        } else if (!okRange) {
          html += `<div class="warn">⚠ 추천 비행 시간 ${rec.lo.toFixed(2)}~${rec.hi.toFixed(2)}박 <button id="btnApplyTravelInline">${rec.suggest}박 적용</button></div>`;
        } else {
          html += `<div class="ok">✓ 유지 거리 안에서 속도가 허용 범위를 지켜요 (가능 ${rec.lo.toFixed(2)}~${rec.hi.toFixed(2)}박)</div>`;
        }
      }
      $('monsterInfo').innerHTML = html;
      const b = $('btnApplyTravelInline');
      if (b) b.addEventListener('click', () => $('btnApplyTravel').click());
    },

    refreshSettings() {
      const s = this.app.project.settings;
      this.setVal('inPerfect', s.perfectMs);
      this.setVal('inGood', s.goodMs);
      this.setVal('inInputOffset', s.inputOffsetMs);
      $('chkLane').checked = !!s.laneHud;
      $('chkDebug').checked = !!s.debug;
      $('selSnap').value = s.snap;
      this.setVal('inBotSkill', s.botSkill != null ? s.botSkill : 0.85);
      this.refreshWeapon();
    },

    updateTime(now) {
      const app = this.app;
      const p = app.project;
      $('timeLabel').textContent = fmtTime(now, true);
      if (app.hasSong()) {
        const b = Math.floor(p.timeToBeat(now) + 1e-6);
        const bb = p.barBeat(b);
        $('beatLabel').textContent = `${bb.bar}마디 ${Math.round(bb.beat)}박`;
      } else $('beatLabel').textContent = '-';
      const playing = app.player.playing;
      if (this._playing !== playing) {
        this._playing = playing;
        $('btnPlay').textContent = playing ? '❚❚' : '▶';
      }
      this.updateHint();
    },

    // 상황에 맞는 조작 안내 (재생 중 / 편집 중 / 노트 선택)
    updateHint() {
      const app = this.app;
      let key;
      if (!app.hasSong()) key = 'none';
      else if (app.player.playing) key = app.auto ? 'auto' : 'play';
      else if (app.selectedId != null) key = 'sel';
      else key = 'edit';
      if (app.isAI && key !== 'none') key = 'ai_' + key;
      if (key === this._hint) return;
      this._hint = key;
      const H = {
        none: '<b>음악 열기</b>로 시작하세요 · mp3를 창에 끌어다 놓아도 돼요',
        play: '<b>J</b> 패링 (줄어드는 원이 점이 될 때) · <b>A/D</b> 이동 · <b>Space</b> 점프 · <b>L/W/S+J</b> 특수 공격 · <b>U</b> 공격 · <b>K</b> 보조 공격 · <b>1~4</b> 무기 · <b>Enter</b> 일시정지',
        auto: '자동 플레이로 구경 중 · <b>Enter</b> 일시정지 · 직접 해보려면 화면 아래 [자동 플레이]를 끄세요',
        sel: '선택한 노트: <b>드래그</b> 이동 · 끝을 끌어 길이 · <b>←/→</b> 한 칸 이동 · <b>↑/↓</b> 근접↔투사체 · <b>Del</b> 삭제 · <b>Ctrl+D</b> 복제 · <b>?</b> 단축키',
        edit: '레인 <b>클릭</b>으로 노트 추가 · <b>1~5</b> 종류 · 우클릭 삭제 · 위쪽 줄 클릭 이동 · <b>Shift</b>+드래그 반복 구간 · <b>Ctrl</b>+휠 확대 · <b>Enter</b> 재생',
        ai_play: '전투 중 — <b>J</b> 패링 (원이 점이 될 때) · <b>Space</b> 점프 (⤒ 공격 피하기 · 발판) · <b>U</b> 공격 · <b>K</b> 보조 · <b>A/D</b> 이동 · <b>1~4</b> 무기',
        ai_auto: '자동 플레이로 구경 중 — 봇이 패링·공격해요 · <b>1~4</b> 무기 바꾸기 · <b>Enter</b> 일시정지',
        ai_sel: '선택한 노트: <b>드래그</b> 이동 · <b>←/→</b> 한 칸 · <b>↑/↓</b> 근접↔투사체 · <b>Del</b> 삭제 · <b>Ctrl+D</b> 복제 · <b>Esc</b> 선택 해제 · <b>?</b> 단축키',
        ai_edit: '레인 <b>클릭</b> 노트 추가 · <b>우클릭</b>/<b>Del</b> 삭제 · <b>Q/E</b> 패턴 넘기기 · <b>N</b> 새 패턴 · <b>Ctrl+D</b> 패턴 복제 · <b>Enter</b> 전투 · <b>?</b> 단축키',
      };
      $('hintbar').innerHTML = H[key];
    },

    toast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(this._toastT);
      this._toastT = setTimeout(() => t.classList.remove('show'), 2600);
    },

    progress(show, frac, label) {
      $('progress').classList.toggle('hidden', !show);
      if (show) {
        $('progBar').value = frac || 0;
        $('progLabel').textContent = label || '';
      }
    },
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtNum(v) {
    return isFinite(v) ? v.toFixed(1) : '∞';
  }
  function fmtTime(t, ms) {
    const neg = t < 0;
    t = Math.abs(t);
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    const str = ms ? `${m}:${s.toFixed(3).padStart(6, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
    return (neg ? '-' : '') + str;
  }

  RP.UI = UI;
})();
