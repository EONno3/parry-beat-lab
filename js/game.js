// 테스트 플레이: 간이 횡스크롤 화면에서 몬스터가 공격하고, 플레이어가 패링한다.
//  - AI 전투: 몬스터가 패턴을 골라 박에 맞춰 공격 (여러 마리 가능)
//  - 고정 채보: 몬스터 1마리가 타임라인 채보대로 공격 (보스 연출용)
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  const WORLD_W = 24; // 보스 방 / 고정 채보 무대 너비 (m). 필드는 설정의 필드 길이
  const PLAYER_SPEED = 6;
  const GRAVITY = 30;
  const JUMP_V = 12.5; // 점프 높이 약 2.6m → 발판(2m)에 올라갈 수 있음
  const MOD_GRACE = 0.08; // 특수키를 패링 키보다 조금 늦게 눌러도 인정 (초)
  const PLAYER_HP = 10;
  const BODY_HALF = 0.35; // 플레이어 몸 반폭 (m). 무기 범위는 몸 앞쪽 끝 ~ 무기 사거리
  const MON_HALF = 0.65; // 중형 몬스터 몸 반폭 (m) — 크기별 값은 RP.SIZES
  const sizeOf = (def) => RP.SIZES[(def && def.size) || 'medium'] || RP.SIZES.medium;
  const PICKUP_LIFE = 8; // 튕겨낸 투사체가 바닥에 남는 시간 (초)

  const JUDGE_COLORS = { PERFECT: '#ffe066', GOOD: '#8ce99a', MISS: '#ff6b6b', BREAK: '#ff922b', DODGE: '#ced4da' };
  const JUDGE_TEXT = { PERFECT: 'PERFECT', GOOD: 'GOOD', MISS: 'MISS', BREAK: 'BREAK', DODGE: '회피' };
  const MON_COLORS = ['#c0392b', '#b5651d', '#8e44ad'];

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  class Game {
    constructor(canvas, app) {
      this.c = canvas;
      this.g = canvas.getContext('2d');
      this.app = app;
      this.results = new Map();
      this.stats = null;
      this.lastJudge = null;
      this.reset(0, true);
      this.resize();
      window.addEventListener('resize', () => this.resize());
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

    get isAI() {
      return this.mode === 'ai';
    }

    makeEntity(def, x, idx) {
      return {
        uid: idx, def, x, y: def.locomotion === 'flying' ? RP.FLY_HEIGHT : 0, vy: 0, face: -1, flash: 0, stagger: 0, damage: 0, chanceUntil: -1, seek: null,
        hp: def.hp, maxHp: def.hp, dead: false, deadAt: 0, cool: {}, freeAt: -Infinity, plan: null, phase: 1,
        color: MON_COLORS[idx % MON_COLORS.length],
      };
    }

    // time 이후의 노트를 다시 판정할 수 있도록 상태 초기화
    reset(time, clearStats) {
      const p = this.app.project;
      this.mode = p.settings.mode === 'chart' ? 'chart' : 'ai';
      this.worldW = this.isAI ? RP.AI.worldOf(p) : WORLD_W;
      this.field = this.isAI && p.settings.stage !== 'arena';
      this.plats = this.layoutPlatforms();
      this.pilotKeys = {};
      this.pilotLastAct = -9;
      this.player = {
        x: this.field ? 3 : 5, y: 0, vy: 0, ground: 0, face: 1, hp: PLAYER_HP, maxHp: PLAYER_HP,
        ammo: 0, gauge: 0, charge: 0, // 정크젯 탄약 / 도끼 게이지(점) / 권총 특수 탄
        parryFlash: 0, hurt: 0, slash: 0, slashCd: 0, swing: 0, recover: 0, lastParryAt: -99,
      };
      this.pickups = []; // 검으로 튕겨낸 투사체 (위로 떴다가 떨어짐 → 주우면 탄약)
      this.presses = [];
      this.releases = [];
      this.modPresses = { L: [], W: [], S: [] };
      this.state = new Map();
      this.shots = [];
      this.popups = [];
      this.startTime = time;
      this.live = [];
      this.liveSeq = 0;
      if (this.isAI) {
        this.mons = RP.AI.spawn(this, time);
      } else {
        this.mons = [this.makeEntity(p.monster, 13, 0)];
        this.mons[0].hp = this.mons[0].maxHp = Infinity;
        this.mons[0].aggro = true;
      }
      this.monster = this.mons[0];
      if (clearStats || !this.stats) {
        this.stats = {
          PERFECT: 0, GOOD: 0, MISS: 0, BREAK: 0, DODGE: 0, offsets: [], speedWarn: 0, rangeWarn: 0, shots: 0, onBeat: 0, damage: 0,
          kills: 0, moveUse: {}, moveWarn: {}, chains: 0, rests: [], combos: [],
          hurt: 0, deaths: 0, guarded: 0, punishes: 0, behind: 0, swingHit: 0, reflects: 0, pickups: 0,
        };
        this.lastJudge = null;
        this.warnIds = new Set();
        this.warnInfo = new Map();
      }
      for (const id of [...this.results.keys()]) {
        const n = typeof id === 'number' ? p.getNote(id) : null;
        if (!n || p.beatToTime(n.beat) >= time - 0.05) this.results.delete(id);
      }
    }

    // AI 전투에서 곡이 처음으로 돌아갈 때: 몬스터 HP·위치는 그대로, 예약된 공격만 비운다
    // (실제 게임에서도 BGM은 반복되고 전투는 끊기지 않으니까)
    rewind(time) {
      if (!this.isAI) { this.reset(time, false); return; }
      const p = this.app.project;
      const nb = p.timeToBeat(time);
      this.live = [];
      this.state = new Map();
      this.shots = [];
      this.presses = [];
      this.releases = [];
      this.modPresses = { L: [], W: [], S: [] };
      for (const E of this.mons) {
        E.plan = null;
        E.cool = {};
        E.seek = null;
        E.prevEnd = E.restEnd = null;
        E.freeAt = nb + 1 + this.rng() * 2;
      }
    }

    // ---------- 발판 (한쪽 방향: 아래에서 뚫고 올라가 위에 선다) ----------
    //  필드: 13m마다 낮은 발판(2m), 그 옆에 높은 발판(3.8m) / 보스 방: 양옆 낮은 발판 + 가운데 높은 발판
    layoutPlatforms() {
      const p = this.app.project;
      if (!this.isAI || p.settings.platforms === false) return [];
      const W = this.worldW;
      const out = [];
      if (this.field) {
        for (let x = 10, i = 0; x < W - 6; x += 13, i++) {
          out.push({ x0: x, x1: x + 4, y: 2 });
          if (i % 2 === 1) out.push({ x0: x + 4.5, x1: x + 7.5, y: 3.8 });
        }
      } else {
        out.push({ x0: 2.5, x1: 6.5, y: 2 }, { x0: W - 6.5, x1: W - 2.5, y: 2 }, { x0: W / 2 - 2.5, x1: W / 2 + 2.5, y: 3.8 });
      }
      return out;
    }
    // x에서 y 높이 이하로 가장 높은 발판 윗면 (없으면 바닥 0)
    supportAt(x, y) {
      let best = 0;
      for (const q of this.plats || []) if (x >= q.x0 && x <= q.x1 && q.y <= y + 0.05 && q.y > best) best = q.y;
      return best;
    }
    // 몬스터 크기
    halfOf(M) {
      return sizeOf(M.def).half;
    }
    // 플레이어가 공중에 떠 있나 (발판·바닥에서 0.4m 이상)
    get airborne() {
      const P = this.player;
      return P.y - P.ground > 0.4;
    }

    schedule() {
      if (this.isAI) return this.live;
      const p = this.app.project;
      if (this.schedVersion !== p.version) {
        this.sched = p.notes.map((n) => Object.assign({ n }, p.noteTiming(n))).sort((a, b) => a.hit - b.hit);
        this.schedVersion = p.version;
      }
      const M = this.mons[0];
      if (this.sched.length && this.sched[0].owner !== M) for (const s of this.sched) { s.owner = M; s.def = p.monster; }
      return this.sched;
    }

    st(id) {
      let s = this.state.get(id);
      if (!s) {
        s = { done: false, launched: false, connectKnown: false, connect: false, holding: false, count: 0 };
        this.state.set(id, s);
      }
      return s;
    }

    alive() {
      return this.mons.filter((E) => !E.dead);
    }
    nearest(x) {
      let best = null;
      for (const E of this.mons) if (!E.dead && (!best || Math.abs(E.x - x) < Math.abs(best.x - x))) best = E;
      return best;
    }

    // ---------- 무기 ----------
    get weapon() {
      const s = this.app.project.settings;
      return RP.weaponOf(s, this.app.weaponOverride || s.weapon);
    }

    // ---------- 입력 ----------
    keyDown(code, t, keys) {
      const off = (this.app.project.settings.inputOffsetMs / 1000) * this.app.player.rate;
      const tt = t - off;
      if (code === 'KeyJ') {
        if (this.player.swing > 0) { this.popup('휘두르는 중 — 패링 불가', this.player.x, 2.4, '#ff922b', 0.6, 12); return; }
        this.presses.push({ t: tt, used: false, mods: { L: !!keys.KeyL, W: !!keys.KeyW, S: !!keys.KeyS } });
        this.player.parryFlash = 0.14;
      } else if (code === 'KeyL' || code === 'KeyW' || code === 'KeyS') {
        this.modPresses[code.slice(3)].push(tt);
      } else if (code === 'KeyK') {
        this.fire(t);
      } else if (code === 'KeyU') {
        this.attack(t);
      } else if (code === 'Space') {
        const P = this.player;
        if (P.y - P.ground > 0.05 || P.vy > 0.1) return;
        if ((keys.KeyS || keys.ArrowDown) && P.ground > 0) { P.dropUntil = this.now + 0.25; P.y -= 0.06; return; } // 발판에서 내려가기
        P.vy = JUMP_V;
      }
    }

    keyUp(code, t) {
      if (code === 'KeyJ') {
        const off = (this.app.project.settings.inputOffsetMs / 1000) * this.app.player.rate;
        this.releases.push(t - off);
      }
    }

    // K: 보조 공격 — 검: 정크젯(탄약) / 권총: 샷건(특수 탄) / 태도·도끼: 없음
    fire(t) {
      const P = this.player;
      const W = this.weapon;
      if (t == null) t = this.now || 0;
      if (W.key === 'pistol') {
        if (P.charge <= 0) { this.popup('특수 탄 없음 (패링으로 충전)', P.x, 2.4, '#868e96', 0.6, 12); return; }
        P.charge--;
        P.slash = 0.18;
        P.shotgun = 0.18;
        this.stats.shots++;
        const beat = this.onBeat(t);
        for (const E of this.mons) {
          const d = (E.x - P.x) * P.face;
          const hf = this.halfOf(E);
          if (E.dead || d < -hf || d - hf > W.shotgunRange || !this.vOverlap(E)) continue; // 몸 가장자리 기준
          const fall = 1 - clamp((d - hf - 1) / Math.max(0.1, W.shotgunRange - 1), 0, 0.6); // 가까울수록 강함
          this.hitMonster(E, W.shotgunDmg * fall * (beat ? RP.BEAT_MUL : 1), t, { guardBreak: true, label: '샷건', beat });
          E.x = clamp(E.x + P.face * 1.2, 0.6, this.worldW - 0.6); // 밀쳐내기
        }
        RP.AI.onPlayerAction(this, 'shotgun', t);
        this.app.player.sfx('shot');
        return;
      }
      if (W.key !== 'sword') { this.popup(`${W.label}: 보조 공격 없음`, P.x, 2.4, '#868e96', 0.6, 12); return; }
      if (P.ammo <= 0) { this.popup('탄약 없음 (튕겨낸 투사체를 주우세요)', P.x, 2.4, '#868e96', 0.7, 12); return; }
      P.ammo--;
      this.stats.shots++;
      this.shots.push({ x: P.x + P.face * 0.5, y: P.y + 1.0, dir: P.face, speed: 18, dmg: W.gunDmg, kind: 'junk', beat: this.onBeat(t) });
      RP.AI.onPlayerAction(this, 'shoot', t);
      this.app.player.sfx('shot');
    }

    // 박에 맞춘 입력인지 (판정 GOOD 범위)
    onBeat(t) {
      const p = this.app.project;
      const win = (p.settings.goodMs / 1000) * this.app.player.rate;
      const nb = Math.round(p.timeToBeat(t));
      return Math.abs(t - p.beatToTime(nb)) <= win;
    }

    // U: 기본 공격 — 근접 무기는 휘두르기(도끼는 선딜이 있음), 권총은 사격
    attack(t) {
      const P = this.player;
      const W = this.weapon;
      if (P.slashCd > 0 || P.swing > 0) return;
      P.slashCd = W.cooldown;
      if (W.ranged) {
        P.slash = 0.08;
        this.stats.shots++;
        this.shots.push({ x: P.x + P.face * 0.5, y: P.y + 1.1, dir: P.face, speed: 26, dmg: W.dmg, kind: 'pistol', beat: this.onBeat(t), range: W.range, x0: P.x });
        RP.AI.onPlayerAction(this, 'shoot', t);
        this.app.player.sfx('shot');
        return;
      }
      if (W.windup > 0.1) {
        // 도끼: 선딜 동안은 패링 불가 → 몬스터가 노리는 빈틈
        P.swing = W.windup;
        P.swingT = t;
        RP.AI.onPlayerAction(this, 'swing', t);
        return;
      }
      this.meleeHit(t);
      RP.AI.onPlayerAction(this, 'slash', t);
    }

    meleeHit(t) {
      const P = this.player;
      const W = this.weapon;
      P.slash = 0.14;
      P.recover = W.key === 'axe' ? 0.25 : 0; // 도끼는 휘두른 뒤 잠깐 후딜
      let hit = null;
      for (const E of this.mons) {
        if (E.dead) continue;
        const d = (E.x - P.x) * P.face;
        // 무기 범위 = 몸 앞 끝(BODY_HALF) ~ 사거리. 몬스터 몸(가장자리)이 그 안에 들어오면 맞는다 — 패링 판정선과 같은 곳
        const hf = this.halfOf(E);
        if (d > -hf && d - hf <= W.range && this.vOverlap(E) && (!hit || d < (hit.x - P.x) * P.face)) hit = E;
      }
      if (!hit) return;
      const chance = hit.chanceUntil > t;
      const beat = this.onBeat(t);
      const lv = W.key === 'axe' ? this.gaugeLevel() : 0;
      const mul = (W.key === 'axe' ? W.gaugeMul[lv] || 1 : 1) * (chance ? RP.COUNTER_MUL : 1) * (beat ? RP.BEAT_MUL : 1);
      this.hitMonster(hit, W.dmg * mul, t, { counter: chance, guardBreak: lv >= 2, beat, label: chance ? '반격' : lv ? `도끼 ${lv}단계` : '' });
    }

    // 플레이어 무기 높이(몸통)와 몬스터 몸이 위아래로 겹치나 (비행 몬스터는 점프해서 치거나 내려올 때)
    vOverlap(E) {
      const P = this.player;
      const h = sizeOf(E.def).height;
      return P.y + 1.9 >= E.y - 0.1 && P.y <= E.y + h + 0.1;
    }

    gaugeLevel() {
      const W = this.weapon;
      return Math.min(3, Math.floor(this.player.gauge / Math.max(1, W.gaugePerLevel || 2)));
    }

    // 몬스터가 맞는 곳: 공격 중이 아니면 등급별 확률로 가드 (반격·가드 파괴는 못 막음)
    hitMonster(E, dmg, t, o) {
      o = o || {};
      if (this.isAI && E.aggro && !o.counter && !o.guardBreak && !this.isAttacking(E, t)) {
        const T = RP.TIERS[E.def.tier] || RP.TIERS.elite;
        // 가드 전진: 붙으러 오는(압박) 몬스터는 총알을 막으며 다가온다 → 권총으로 멀리서 쏘기만 하면 못 이김
        const g = o.shot && E.intent === 'press' ? Math.max(T.guard || 0, T.guardAdv || 0) : T.guard || 0;
        if (g > 0 && this.rng() < g) {
          E.guardFlash = 0.25;
          this.stats.guarded++;
          this.popup('가드', E.x, 2.7, '#adb5bd', 0.6, 15);
          RP.AI.onGuard(this, E, t);
          return false;
        }
      }
      this.damage(E, dmg, t);
      const tags = [o.label, o.guardBreak && !o.counter ? '가드 파괴' : '', o.beat ? '박 ×' + RP.BEAT_MUL : ''].filter(Boolean).join(' · ');
      this.popup(`${tags ? tags + ' ' : ''}-${+dmg.toFixed(1)}`, E.x, 2.6, o.counter || o.beat ? '#ffd43b' : '#e9ecef', 0.7, o.counter ? 16 : 13);
      if (o.beat) this.stats.onBeat++;
      this.app.player.sfx('hit');
      return true;
    }

    // 선딜~타격 중인 몬스터는 가드 못 함
    isAttacking(E, t) {
      for (const s of this.live) if (s.owner === E && s.windup <= t && t <= s.end + 0.05) return true;
      return false;
    }

    rng() {
      return this._rng ? this._rng() : Math.random();
    }

    damage(E, dmg, t) {
      if (this.isAI && !E.aggro) RP.AI.alert(this, E, t);
      E.damage += dmg;
      E.flash = 0.18;
      this.stats.damage += dmg;
      if (!this.isAI || E.dead) return;
      E.hp -= dmg;
      if (E.hp <= 0) {
        E.hp = 0;
        E.dead = true;
        E.deadAt = performance.now();
        this.stats.kills++;
        // 아직 선딜을 시작하지 않은 공격은 취소
        this.live = this.live.filter((s) => s.owner !== E || s.windup <= t);
        this.popup('처치!', E.x, 3.2, '#ffd43b', 1.2, 20);
      } else {
        const ph = RP.AI.phaseOf(E);
        if (ph > E.phase) {
          E.phase = ph;
          this.popup(`${ph}페이즈!`, E.x, 3.4, '#ff8787', 1.4, 20);
        }
      }
    }

    popup(text, x, y, color, dur, size) {
      if (this.headless) return;
      this.popups.push({ text, x, y, color, born: performance.now(), dur: (dur || 0.8) * 1000, size: size || 18 });
    }

    // ---------- 갱신 ----------
    get piloting() {
      return this.isAI && this.app.auto && (this.app.pilot || this.app.project.settings.pilot);
    }

    update(dt, now) {
      this.now = now;
      if (this.isAI) RP.AI.think(this, now);
      if (this.piloting) RP.AI.pilot(this, now);
      const sched = this.schedule();
      this.updatePlayer(dt);
      for (const E of this.mons) this.updateMonster(E, dt, now, sched);
      this.separate();
      this.updateNotes(now, sched);
      this.updateShots(dt, now);
      const cutoff = now - 3;
      if (this.presses.length > 64) this.presses = this.presses.filter((p) => p.t > cutoff);
      if (this.releases.length > 64) this.releases = this.releases.filter((r) => r > cutoff);
      if (this.isAI && this.live.length > 80) {
        // 끝난 공격 정리
        this.live = this.live.filter((s) => s.end > now - 4 || !(this.state.get(s.n.id) || {}).done);
      }
    }

    updatePlayer(dt) {
      const P = this.player;
      const k = this.piloting ? this.pilotKeys : this.app.keys;
      const dir = (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0);
      P.x = clamp(P.x + dir * PLAYER_SPEED * dt, 0.5, this.worldW - 0.5);
      // 중력 + 한쪽 방향 발판: 떨어질 때만 발판 윗면에 걸림
      const below = this.supportAt(P.x, P.dropUntil > this.now ? P.y - 0.3 : P.y);
      P.vy -= GRAVITY * dt;
      const ny = P.y + P.vy * dt;
      if (P.vy <= 0 && ny <= below) { P.y = below; P.vy = 0; P.ground = below; }
      else { P.y = ny; if (P.y < 0) { P.y = 0; P.vy = 0; } P.ground = this.supportAt(P.x, P.y); }
      const tgt = this.nearest(P.x);
      // 이동하면 그쪽을 봄. 가만히 있으면 가장 가까운 적을 봄 (자동 플레이는 봇이 직접 돌아봄)
      if (P.swing > 0) { /* 휘두르는 중엔 방향 고정 */ } else if (dir) P.face = dir;
      else if (tgt && !this.piloting) P.face = Math.sign(tgt.x - P.x) || P.face;
      P.parryFlash = Math.max(0, P.parryFlash - dt);
      if (this.spark) this.spark.t = Math.max(0, this.spark.t - dt);
      P.hurt = Math.max(0, P.hurt - dt);
      P.slash = Math.max(0, P.slash - dt);
      P.shotgun = Math.max(0, (P.shotgun || 0) - dt);
      P.slashCd = Math.max(0, P.slashCd - dt);
      P.recover = Math.max(0, P.recover - dt);
      if (P.swing > 0) {
        // 도끼 선딜이 끝나는 순간 타격
        P.swing -= dt;
        if (P.swing <= 0) { P.swing = 0; this.meleeHit(this.now); }
      }
      // 도끼 게이지: 6초 동안 패링이 없으면 1점씩 줄어듦
      if (P.gauge > 0 && this.now - P.lastParryAt > 6) { P.gauge--; P.lastParryAt = this.now - 3; }
      this.updatePickups(dt);
    }

    // 검으로 튕겨낸 투사체: 위로 떴다가 떨어짐. 공중에서 점프로 잡거나 떨어진 뒤 주우면 탄약 +1
    updatePickups(dt) {
      const P = this.player;
      for (const k of this.pickups) {
        if (!k.landed) {
          k.vy -= GRAVITY * 0.55 * dt;
          k.y += k.vy * dt;
          if (k.y <= 0.25) { k.y = 0.25; k.landed = true; k.landedAt = this.now; }
        }
        const touch = Math.abs(P.x - k.x) < 0.8 && k.y >= P.y - 0.2 && k.y <= P.y + 1.9;
        if (touch) {
          k.dead = true;
          P.ammo++;
          this.stats.pickups++;
          this.popup(k.landed ? '+1 탄약' : '공중 캐치! +1 탄약', P.x, 2.9, '#74c0fc', 0.8, 14);
        } else if (k.landed && this.now - k.landedAt > PICKUP_LIFE) k.dead = true;
      }
      this.pickups = this.pickups.filter((k) => !k.dead);
    }

    // 몬스터끼리 겹치지 않게 살짝 밀어냄
    separate() {
      const A = this.alive();
      for (let i = 0; i < A.length; i++) {
        for (let j = i + 1; j < A.length; j++) {
          const d = A[j].x - A[i].x;
          // 쉬는 몬스터끼리만 살짝 벌린다. 공격하러 가는 몬스터는 다른 몬스터를 통과
          // (할로우 나이트처럼 적끼리는 충돌하지 않음 → 서로 밀어서 사거리가 틀어지지 않게)
          if (Math.abs(d) < 1.1 && !A[i].prio && !A[j].prio) {
            const push = (1.1 - Math.abs(d)) / 2;
            const s = Math.sign(d) || 1;
            A[i].x = clamp(A[i].x - s * push, 0.6, this.worldW - 0.6);
            A[j].x = clamp(A[j].x + s * push, 0.6, this.worldW - 0.6);
          }
        }
      }
    }

    updateMonster(M, dt, now, sched) {
      if (M.dead) return;
      const P = this.player;
      const m = M.def;
      const spb = this.app.project.spb;
      M.flash = Math.max(0, M.flash - dt);
      M.guardFlash = Math.max(0, (M.guardFlash || 0) - dt);
      const dx = P.x - M.x;
      const dist = Math.abs(dx);
      if (M.stagger > 0) M.stagger -= dt;
      const flying = m.locomotion === 'flying';
      // 동작(돌진·도약·급강하·치고 빠지기) 중이면 그 경로를 따라 움직이고 다른 이동은 하지 않는다
      if (M.aggro && this.isAI && this.runMotion(M, dt, now, sched)) return;
      // 높이: 비행은 떠 있는 높이로 천천히 복귀(패턴 중엔 그 높이 유지), 지상은 중력 + 발판
      if (flying) {
        const inMove = M.plan && now <= M.plan.endTime + 0.05;
        const hy = Math.max(RP.FLY_HEIGHT, this.player.ground + 2.4);
        if (!inMove) M.y += clamp(hy - M.y, -3 * dt, 3 * dt);
      } else {
        const sup = this.supportAt(M.x, M.y);
        if (M.y > sup + 0.001) { M.vy -= GRAVITY * dt; M.y = Math.max(sup, M.y + M.vy * dt); }
        if (M.y <= sup + 0.001) { M.y = sup; M.vy = 0; }
      }
      if (!M.aggro) {
        // 아직 플레이어를 못 봄: 제자리 근처를 천천히 순찰
        const home = M.home != null ? M.home : M.x;
        if (M.patrolDir == null) M.patrolDir = 1;
        if (M.x > home + 1.5) M.patrolDir = -1;
        if (M.x < home - 1.5) M.patrolDir = 1;
        M.x += M.patrolDir * m.moveSpeed * 0.25 * dt;
        M.face = M.patrolDir;
        M.prio = 0;
        return;
      }
      M.face = Math.sign(dx) || M.face;

      let committed = null; // 'melee' | 'ranged'
      let next = null;
      for (const s of sched) {
        if (s.owner !== M) continue;
        const hasLen = RP.NOTE_TYPES[s.n.type].hasLen;
        const commitEnd = s.n.attack === 'melee' || hasLen ? s.end : s.launch;
        if (now >= s.windup && now <= commitEnd + 0.02) {
          committed = committed === 'ranged' ? 'ranged' : s.n.attack;
          if (RP.motionBeats(s.n) > 0 && now < s.hit) committed = 'motion'; // 돌진·도약 준비 자세: 제자리에서 웅크림
        }
        if (s.windup > now && (!next || s.windup < next.windup)) next = s;
      }
      const side = Math.sign(dx) || 1; // 플레이어가 몬스터 기준 어느 쪽인지
      const want = m.meleeRange * 0.6;
      M.prio = committed ? 1 : 0; // 몬스터끼리 부딪히면 지금 공격하는 쪽이 우선
      // 원거리 동작 중에는 제자리, 근접 동작 중에는 사거리 밖이면 한 걸음씩 파고든다
      if (committed === 'ranged' || committed === 'motion') return;
      if (committed === 'melee') {
        if (dist > want) M.x += clamp(P.x - side * want - M.x, -m.moveSpeed * dt, m.moveSpeed * dt);
        return;
      }
      if (M.stagger > 0) return; // 패링당해 경직 중

      let desired = null;
      const T = RP.TIERS[m.tier] || RP.TIERS.elite;
      const dash = m.moveSpeed * (T.dashMul || 1.5);
      let speed = m.moveSpeed;
      // 협공: 다른 몬스터가 앞을 막고 있으면 플레이어 반대편으로 돌아 들어감 (flankDir = 플레이어 기준 설 쪽)
      const meleeSpot = () => (M.flankDir ? P.x + M.flankDir * want : P.x - side * want);
      // 백스텝: 0.35초 동안 빠르게 물러나고 쿨타임 (일반 몹 4박 ~ 보스 2박). 쿨타임 중에는 걸어서만 물러남 → 쫓으면 잡힘
      const backstep = () => {
        if (M.bsUntil > now) return true;
        if (now < (M.bsCd || 0)) return false;
        M.bsUntil = now + 0.35;
        M.bsCd = now + 0.35 + spb * ({ mob: 4, elite: 3, midboss: 2.5, boss: 2 }[m.tier] || 3);
        this.stats.backsteps = (this.stats.backsteps || 0) + 1;
        return true;
      };
      // 근접 공격 전: 거리/이동속도로 필요한 시간을 계산해 미리 접근 (최소 approachBeats박 전)
      const lead = next ? Math.max(m.approachBeats * spb, (dist - want) / Math.max(0.1, dash) + 0.1) : 0;
      const nextMo = next && next.n.attack === 'melee' && RP.motionBeats(next.n) > 0 ? RP.MOTIONS[next.n.motion] : null;
      if (nextMo) {
        // 다음 공격이 돌진·도약·급강하: 그 동작이 닿는 거리(최대 거리의 80%)까지만 다가가고 거기서 뛰어든다
        M.seek = null;
        const reachMo = nextMo.maxDist * 0.8;
        if (dist > reachMo) { desired = P.x - side * reachMo; speed = dist > reachMo + 4 ? dash : m.moveSpeed; }
      } else if (next && next.n.attack === 'melee' && next.windup - now <= lead) {
        M.seek = null;
        M.prio = 1;
        if (dist > want || M.flankDir) desired = meleeSpot();
        speed = dash; // 돌진해서 붙는다
      } else if (next && next.n.attack === 'ranged' && next.stand != null) {
        // 원거리 패턴 예약됨: AI가 비행 박을 정한 거리를 유지 (그래야 발사 순간 속도가 맞음)
        M.seek = null;
        if (Math.abs(dist - next.stand) > 0.2) desired = P.x - side * next.stand;
        if (dist < next.stand * 0.6) speed = backstep() ? dash : m.moveSpeed * 0.7; // 너무 붙었으면 백스텝
      } else if (M.camping && this.player.ground - M.y > 0.5) {
        // 닿는 패턴이 없어 발판 아래서 기다림: 플레이어 바로 밑 근처에 선다
        M.seek = null;
        if (dist > 1.5) desired = P.x - side * 1.2;
      } else if (M.chaseUntil > now) {
        // 근접 패턴을 쓰려고 돌진해서 쫓아감
        M.seek = null;
        M.prio = 1;
        if (dist > want || M.flankDir) desired = meleeSpot();
        speed = dash;
      } else if (m.style !== 'melee' && (M.evadeUntil > now || (dist < m.preferredMin * 0.6 && M.intent !== 'press' && M.intent !== 'bait'))) {
        // 원거리 몹: 붙으면 백스텝으로 거리를 벌림 (샷건·근접 무기 대응)
        M.seek = null;
        desired = P.x - side * (m.preferredMin + 0.5);
        speed = backstep() ? dash : m.moveSpeed * 0.7;
      } else if (m.style === 'melee' && M.flankDir && dist < 6) {
        // 근접 몹 협공 대기: 반대편 자리로 이동
        desired = P.x + M.flankDir * (want + 1);
      } else if (M.intent === 'press') {
        // 압박: 다음 공격 전에도 계속 거리를 좁힌다 (멀면 돌진, 가까우면 걸어서 근접 사거리 바로 밖까지)
        M.seek = null;
        const close = m.meleeRange + 0.6;
        // 권총 상대면 더 일찍 돌진 (멀리서 쏘게 두지 않음)
        if (dist > close) { desired = P.x - side * close; speed = dist > (this.weapon.ranged ? close + 1.5 : 6) ? dash : m.moveSpeed; }
      } else if (M.intent === 'bait') {
        // 유인: 플레이어 무기 범위 바로 바깥에서 맴돈다 → 헛휘두르면 응징
        M.seek = null;
        const edge = BODY_HALF + this.reach + this.halfOf(M);
        const hover = edge + 0.5 + 0.35 * Math.sin(now * 2.2 + (M.uid || 0));
        if (Math.abs(dist - hover) > 0.15) desired = P.x - side * hover;
        speed = dist < edge + 0.2 ? dash : m.moveSpeed; // 범위 안에 들어오면 재빨리 빠짐
      } else if (M.intent === 'poke' && m.style !== 'melee' && this.weapon.ranged && (m.attackRange || 0) > this.weapon.range + 1 && dist < this.weapon.range + 0.8) {
        // 견제 vs 권총: 권총 사거리 밖에서 쏜다
        M.seek = null;
        desired = P.x - side * Math.min(this.weapon.range + 1.5, (m.attackRange || 0) * 0.95);
      } else if (m.style === 'ranged' && m.travelMode === 'distance' && dist >= m.preferredMin && dist <= Math.max(m.preferredMax, m.attackRange || 0)) {
        // 원거리 전용: 사거리 안이면 굳이 다가가지 않고 그 자리에서 쏜다 (멀리서 견제)
        M.seek = null;
      } else {
        // 유지 거리를 벗어나면 경계가 아니라 안쪽(30%)까지 들어간다
        // (경계에 딱 멈추면 투사체 속도가 허용 범위 끝에 걸리기 쉬움)
        const band = Math.max(0, m.preferredMax - m.preferredMin);
        if (dist < m.preferredMin) M.seek = m.preferredMin + band * 0.3;
        else if (dist > m.preferredMax) M.seek = m.preferredMax - band * 0.3;
        if (M.seek != null) {
          if (Math.abs(dist - M.seek) < 0.05) M.seek = null;
          else desired = P.x - side * M.seek;
        }
      }
      if (desired !== null) {
        desired = clamp(desired, 0.6, this.worldW - 0.6);
        const step = speed * dt;
        M.dashing = speed > m.moveSpeed + 0.01 && Math.abs(desired - M.x) > step;
        M.x += clamp(desired - M.x, -step, step);
      } else M.dashing = false;
    }

    // 노트 동작 실행: 선딜 마지막 MOTIONS[motion].beats박 동안 경로를 따라 움직여 타격 박에 도착
    //  돌진: 땅 위 직선 / 도약: 포물선으로 플레이어 발밑 높이에 착지 / 급강하: 비행 → 플레이어 높이
    //  치고 빠지기: 타격 뒤 0.5박 동안 3m 뒤로 뜀. 목표는 동작 시작 순간 고정 → 그 사이 피하면 빗나감
    runMotion(M, dt, now, sched) {
      const spb = this.app.project.spb;
      const P = this.player;
      for (const s of sched) {
        if (s.owner !== M || s.n.attack !== 'melee') continue;
        const mo = s.n.motion;
        if (mo === 'back') {
          if (now < s.hit || now > s.hit + spb * 0.5) continue;
          if (!s.mo) s.mo = { x0: M.x, y0: M.y, dir: -(Math.sign(P.x - M.x) || 1) };
          const k = clamp((now - s.hit) / (spb * 0.5), 0, 1);
          M.x = clamp(s.mo.x0 + s.mo.dir * 3 * k, 0.6, this.worldW - 0.6);
          M.y = s.mo.y0 + (M.def.locomotion === 'flying' ? 0.8 * k : 1.0 * 4 * k * (1 - k));
          M.prio = 1;
          return true;
        }
        const beats = RP.motionBeats(s.n);
        if (!beats) continue;
        const t0 = s.hit - beats * spb;
        if (now < t0 || now > s.hit + 0.02) continue;
        if (!s.mo) {
          const side = Math.sign(P.x - M.x) || 1;
          const hf = this.halfOf(M);
          // 플레이어 무기 범위 앞쪽에 몸 가장자리가 닿는 자리 → 접촉점이 무기 범위 안
          const tx = clamp(P.x - side * (BODY_HALF + 0.45 + hf), 0.6, this.worldW - 0.6);
          const ty = mo === 'leap' ? P.ground : mo === 'dive' ? Math.max(P.ground, P.y) : M.y;
          s.mo = { x0: M.x, y0: M.y, tx, ty, t0 };
          this.stats.motions = (this.stats.motions || 0) + 1;
        }
        const o = s.mo;
        const k = clamp((now - o.t0) / Math.max(1e-6, s.hit - o.t0), 0, 1);
        M.x = o.x0 + (o.tx - o.x0) * (mo === 'dash' ? 1 - (1 - k) * (1 - k) : k);
        if (mo === 'leap') M.y = o.y0 + (o.ty - o.y0) * k + (1.6 + Math.max(0, o.ty - o.y0) * 0.6) * 4 * k * (1 - k);
        else if (mo === 'dive') M.y = o.y0 + (o.ty - o.y0) * k * k;
        M.face = Math.sign(P.x - M.x) || M.face;
        M.dashing = true;
        M.prio = 1;
        return true;
      }
      return false;
    }

    // 무기 범위 = 공격 범위 = 패링 범위 (몸 앞쪽 끝 ~ reach). 권총은 총을 든 팔 길이만큼만 쳐냄
    get reach() {
      const W = this.weapon;
      return W.ranged ? W.parryReach || 1.2 : W.range;
    }
    // 판정선: 공격이 플레이어 무기에 닿는 지점. 원거리는 무기 범위 앞쪽 끝, 근거리는 몬스터 무기와 맞부딪히는 곳
    //  플레이어가 등지고 있으면 무기가 없으니 몸에 닿는다
    contactX(srcX, melee, half) {
      const P = this.player;
      const hf = half != null ? half : MON_HALF;
      const side = Math.sign(srcX - P.x) || P.face;
      if (side !== P.face) return P.x + side * BODY_HALF;
      const d = Math.abs(srcX - P.x);
      // 몬스터 몸이 무기 범위 안까지 들어와 있으면 그 몸 가장자리가 접촉점 (원거리도 같음 → 접촉점이 몬스터 뒤로 가지 않음)
      return P.x + side * clamp(d - hf, BODY_HALF, this.reach);
    }

    // 투사체가 날아갈 곳: 쏜 순간의 판정선 → 지금 판정선 쪽으로 tracking만큼 따라감
    projTarget(s, st) {
      const now = this.contactX(st.launchX, false, sizeOf(s.def).half);
      return st.launchCX + (now - st.launchCX) * clamp(s.def.tracking, 0, 1);
    }

    projX(s, st, t) {
      if (!st.launched) return null;
      if (st.finalX != null && t >= s.hit) {
        return st.finalX + st.dir * st.speed * (t - s.hit);
      }
      const prog = clamp((t - s.launch) / (s.hit - s.launch || 1e-6), 0, 1);
      return st.launchX + (this.projTarget(s, st) - st.launchX) * prog;
    }

    checkConnect(s, st) {
      const P = this.player;
      const M = s.owner;
      if (s.n.attack === 'melee') return Math.abs(P.x - M.x) <= s.def.meleeRange + 0.3 + (this.halfOf(M) - MON_HALF) && this.vReach(M);
      const x = this.projX(s, st, s.hit);
      return x != null && Math.abs(this.contactX(st.launchX, false, this.halfOf(M)) - x) < 1.0 && Math.abs(this.projY(st, 1) - (P.y + 1)) < 1.1;
    }

    // 제자리 근접이 위아래로 닿나: 플레이어 발이 몬스터 발 기준 reachUp 안 (크기별), 아래로는 1.2m
    vReach(M) {
      const P = this.player;
      const up = sizeOf(M.def).reachUp;
      return P.y - M.y <= up && M.y - P.y <= 1.2;
    }
    // 투사체 높이: 쏜 높이 → 노린 높이 (prog 0~1, 넘어가면 그대로 연장)
    projY(st, prog) {
      if (st.launchY == null) return 1;
      return st.launchY + (st.targetY - st.launchY) * prog;
    }

    findPresses(hit, win, max) {
      const out = [];
      for (const p of this.presses) {
        if (p.used || p.t < hit - win) continue;
        if (p.t > hit + win) break;
        out.push(p);
        if (out.length >= max) break;
      }
      return out;
    }

    modOk(press, key) {
      if (press.mods[key]) return true;
      return this.modPresses[key].some((t) => Math.abs(t - press.t) <= MOD_GRACE);
    }

    grade(press, hit, per) {
      const d = press.t - hit;
      this.stats.offsets.push((d / this.app.player.rate) * 1000);
      if (this.stats.offsets.length > 200) this.stats.offsets.shift();
      this.lastJudge = { ms: (d / this.app.player.rate) * 1000 };
      return Math.abs(d) <= per ? 'PERFECT' : 'GOOD';
    }

    warn(s, kind, msg) {
      const id = s.n.id;
      if (kind === 'speed') this.stats.speedWarn++; else this.stats.rangeWarn++;
      if (s.n.moveId) {
        const w = (this.stats.moveWarn[s.n.moveId] = this.stats.moveWarn[s.n.moveId] || { speed: 0, range: 0, msg: '' });
        w[kind]++;
        w.msg = msg;
      } else {
        this.warnIds.add(id);
        this.warnInfo.set(id, msg);
      }
    }

    updateNotes(now, sched) {
      const p = this.app.project;
      const rate = this.app.player.rate;
      const win = (p.settings.goodMs / 1000) * rate;
      const per = (p.settings.perfectMs / 1000) * rate;
      const auto = this.app.auto;
      const P = this.player;

      // 같은 속도 비행: 발사 전까지 판정선까지 거리를 다시 재서 발사 시점을 고친다 (도착 박은 그대로)
      //  짧아지면 발사를 늦추고, 길어지면(플레이어가 물러남) 앞당긴다 (선딜 중이면 시전을 줄여서)
      if (this.isAI) {
        for (const s of sched) {
          if (s.launch === null || now >= s.launch || s.def.travelMode !== 'distance' || s.n.travel == null) continue;
          const st0 = this.state.get(s.n.id);
          if (st0 && st0.launched) continue;
          const d = Math.abs(this.contactX(s.owner.x, false, this.halfOf(s.owner)) - s.owner.x);
          const tb = RP.travelFor(s.def, d, p.spb);
          let nl = s.hit - tb * p.spb;
          const shift = nl - s.launch;
          let apply = false;
          if (tb < s.n.travel - 1e-6) {
            apply = true; // 가까워짐: 발사를 늦춘다 (선딜 전이면 선딜도 같이)
            if (now < s.windup) s.windup += shift;
          } else if (tb > s.n.travel + 1e-6) {
            // 멀어짐(플레이어가 물러남): 선딜 전이면 선딜째 앞당기고, 선딜 중이면 시전을 줄여서라도 일찍 쏜다
            if (now < s.windup && s.windup + shift > now + 0.02) { s.windup += shift; apply = true; }
            else {
              nl = Math.max(nl, now + 0.01, s.windup);
              if (nl < s.launch - 1e-4) apply = true;
            }
          }
          if (apply) {
            s.launch = nl;
            s.n.travel = (s.hit - nl) / p.spb;
            s.stand = Math.abs(s.owner.x - P.x); // 지금 자리에서 쏜다 (몸 중심 거리)
          }
        }
      }

      for (const s of sched) {
        if (s.windup > now) continue;
        const st = this.st(s.n.id);
        if (st.done) continue;
        if (s.hit < this.startTime - 0.001) { st.done = true; continue; }
        const M = s.owner;
        const m = s.def;

        // 투사체 발사
        if (s.launch !== null && !st.launched && now >= s.launch) {
          st.launched = true;
          st.launchX = M.x;
          st.launchPX = P.x;
          st.launchCX = this.contactX(M.x, false, this.halfOf(M));
          // 높이: 하단(점프로 피하는) 탄은 땅을 타고, 나머지는 몬스터 몸 → 플레이어 몸통
          st.launchY = s.n.jumpable ? M.y + 0.3 : M.y + sizeOf(m).height * 0.55;
          st.targetY = s.n.jumpable ? P.ground + 0.3 : P.y + 1;
          st.dir = Math.sign(P.x - M.x) || 1;
          const dist = Math.abs(st.launchCX - M.x);
          st.speed = dist / Math.max(1e-6, s.hit - s.launch); // 곡 시간 기준 m/s
          // 1m 안에서 쏘는 건 사실상 즉발이라 속도가 의미 없음 → 경고 제외
          if (dist >= 1 && (st.speed < m.projSpeedMin || st.speed > m.projSpeedMax)) {
            st.warn = true;
            this.warn(s, 'speed', `투사체 속도 ${st.speed.toFixed(1)}m/s (허용 ${m.projSpeedMin}~${m.projSpeedMax}) — 발사 순간 거리 ${dist.toFixed(1)}m`);
            this.popup(`속도 ${st.speed.toFixed(1)}m/s ⚠`, M.x, 2.9, '#ffa94d', 1.1, 13);
          } else if (p.settings.debug) {
            const tb = s.n.travel != null ? s.n.travel : m.travelBeats;
            this.popup(`${dist.toFixed(1)}m · 비행 ${tb}박 · ${st.speed.toFixed(1)}m/s`, M.x, 2.9, '#a5d8ff', 1.2, 12);
          }
        }
        if (now < s.hit) continue;

        if (!st.connectKnown) {
          st.connectKnown = true;
          const geo = this.checkConnect(s, st);
          st.connect = auto && this.app.botSkill == null ? true : geo;
          // 몬스터가 사거리에 못 들어온 근접 공격 → 접근 시간·이동 속도 부족 경고
          // 플레이어가 패턴을 정한 뒤 멀리 도망가서 빗나간 건 회피 성공이지 패턴 문제가 아님
          const ranAway = s.n.px0 != null && (P.x - s.n.px0) * (Math.sign(P.x - M.x) || 1) > 0.8;
          if (s.n.attack === 'melee' && !geo && ranAway) this.stats.outran = (this.stats.outran || 0) + 1;
          else if (s.n.attack === 'melee' && !geo && this.vReach(M) && !(s.n.motion && s.n.motion !== 'none')) {
            this.warn(s, 'range', `근접 사거리 밖 — 타격 순간 거리 ${Math.abs(P.x - M.x).toFixed(1)}m (사거리 ${m.meleeRange}m). 직전 공격과 간격이 짧거나 이동 속도가 느려요`);
            this.popup('사거리 밖 ⚠', M.x, 2.9, '#ffa94d', 1.1, 13);
          }
          if (s.launch !== null) {
            st.finalX = this.projX(s, st, s.hit);
          }
        }

        const type = s.n.type;
        // 판정: 공격이 플레이어 앞쪽 무기(가드 범위)에 닿는 순간 = 타격 박.
        //  등 뒤에서 오면 무기로 못 쳐냄 → 몸에 맞음. 도끼를 휘두르는 중이면 패링 불가.
        const bot = auto && this.app.botSkill != null; // 실전 시뮬레이션 봇 (가끔 실수)
        if ((!auto || bot) && st.connect && !st.judgedPos) {
          st.judgedPos = true;
          // 하단 공격(점프로 피할 수 있음)은 공중에 떠 있으면 회피
          if (s.n.jumpable && this.airborne) { this.stats.jumpDodge = (this.stats.jumpDodge || 0) + 1; this.resolve(s, st, 'DODGE', '점프로 피함'); continue; }
          const srcX = s.n.attack === 'melee' ? M.x : st.launchX != null ? st.launchX : M.x;
          const behind = Math.abs(srcX - P.x) > 0.25 && (Math.sign(srcX - P.x) || P.face) !== P.face;
          if (behind) { this.stats.behind++; this.resolve(s, st, 'MISS', '등 뒤 — 무기로 못 막음'); continue; }
          if (P.swing > 0 || P.recover > 0) { this.stats.swingHit++; this.resolve(s, st, 'MISS', '휘두르는 중 — 패링 불가'); continue; }
          if (bot && this.rng() > this.app.botSkill) { this.resolve(s, st, 'MISS', '봇 실수'); continue; }
        }
        if (auto) {
          if (type === 'hold' || type === 'roll') {
            st.holding = true;
            if (type === 'roll') {
              const need = p.rollHits(s.n);
              st.count = Math.min(need, Math.floor(((now - s.hit) / Math.max(1e-6, s.end - s.hit)) * need) + 1);
            }
            if (now >= s.end) this.resolve(s, st, 'PERFECT');
          } else this.resolve(s, st, 'PERFECT');
          continue;
        }
        if (!st.connect) { this.resolve(s, st, 'DODGE'); continue; }

        if (type === 'tap') {
          const c = this.findPresses(s.hit, win, 1);
          if (c.length) { c[0].used = true; this.resolve(s, st, this.grade(c[0], s.hit, per)); }
          else if (now >= s.hit + win) this.resolve(s, st, 'MISS');
        } else if (type === 'special') {
          const c = this.findPresses(s.hit, win, 4);
          const good = c.find((pr) => this.modOk(pr, s.n.key));
          if (good && (good.mods[s.n.key] || now >= good.t + MOD_GRACE || now >= s.hit + win)) {
            good.used = true;
            this.resolve(s, st, this.grade(good, s.hit, per));
          } else if (now >= s.hit + win + MOD_GRACE) {
            if (c.length) { c[0].used = true; this.resolve(s, st, 'BREAK', '특수키 누락'); }
            else this.resolve(s, st, 'MISS');
          }
        } else if (type === 'double') {
          const c = this.findPresses(s.hit, win, 2);
          if (c.length >= 2) {
            c[0].used = c[1].used = true;
            this.resolve(s, st, this.grade(c[0], s.hit, per));
          } else if (now >= s.hit + win) {
            if (c.length === 1) { c[0].used = true; this.resolve(s, st, 'BREAK', '한 번만 패링'); }
            else this.resolve(s, st, 'MISS');
          }
        } else if (type === 'hold') {
          if (!st.holding) {
            const c = this.findPresses(s.hit, win, 1);
            if (c.length) {
              c[0].used = true;
              st.holding = true;
              st.pressT = c[0].t;
              st.grade = this.grade(c[0], s.hit, per);
              this.popup(st.grade, P.x, 2.6, JUDGE_COLORS[st.grade], 0.4, 14);
            } else if (now >= s.hit + win) this.resolve(s, st, 'MISS');
          } else {
            const rel = this.releases.find((r) => r > st.pressT);
            if (rel !== undefined && rel < s.end - win) this.resolve(s, st, 'BREAK', '너무 일찍 뗌');
            else if (now >= s.end) this.resolve(s, st, st.grade);
          }
        } else if (type === 'roll') {
          const need = p.rollHits(s.n);
          let cnt = 0;
          for (const pr of this.presses) if (!pr.used && pr.t >= s.hit - win && pr.t <= Math.min(now, s.end + win)) cnt++;
          st.count = cnt;
          st.holding = true;
          if (now >= s.end + win) {
            for (const pr of this.presses) if (!pr.used && pr.t >= s.hit - win && pr.t <= s.end + win) pr.used = true;
            const ratio = cnt / need;
            this.resolve(s, st, ratio >= 1 ? 'PERFECT' : ratio >= 0.6 ? 'GOOD' : 'MISS', `${cnt}/${need}회`);
          }
        }
      }
    }

    resolve(s, st, result, note) {
      st.done = true;
      st.holding = false;
      st.result = result;
      st.resolvedAt = performance.now();
      this.results.set(s.n.id, result);
      this.stats[result]++;
      if (this.isAI) RP.AI.onResolve(this, s, result);
      const P = this.player;
      const M = s.owner;
      const spb = this.app.project.spb;
      this.popup(JUDGE_TEXT[result], P.x, 2.4, JUDGE_COLORS[result], 0.7, result === 'PERFECT' ? 22 : 19);
      if (note) this.popup(note, P.x, 1.95, '#ced4da', 0.9, 12);
      this.app.player.sfx(result);
      if (result === 'PERFECT' || result === 'GOOD') {
        this.onParry(s, st);
      } else if (result === 'MISS' || result === 'BREAK') {
        // 몸에 맞음: 강공격은 2, 나머지 1
        const dmg = s.n.type === 'double' ? 2 : 1;
        P.hurt = 0.3;
        P.hp = Math.max(0, P.hp - dmg);
        this.stats.hurt += dmg;
        if (P.gauge > 0) P.gauge = Math.max(0, P.gauge - 2); // 도끼 게이지 하락
        if (P.hp <= 0) {
          this.stats.deaths++;
          this.popup('쓰러짐!', P.x, 3.4, '#ff6b6b', 1.4, 22);
          if (!this.app.botSkill) P.hp = P.maxHp; // 연습용: 바로 다시 일어남
        }
      }
    }

    // 패링 성공 효과 (무기마다 다름)
    onParry(s, st) {
      const P = this.player;
      const M = s.owner;
      const W = this.weapon;
      const spb = this.app.project.spb;
      const now = this.now;
      P.lastParryAt = now;
      // 막은 지점(접촉점)에 불꽃 — 판정이 일어난 곳을 눈으로 확인
      this.spark = { x: this.contactX(M.x, s.n.attack === 'melee'), t: 0.25, col: s.n.attack === 'melee' ? '#ffe066' : '#74c0fc' };
      if (s.n.attack === 'melee') {
        M.stagger = spb * 0.75; // 짧은 경직
        // 콤보 마지막 타를 쳐내면 반격 기회 1.5박 (다음 패턴이 뒤로 밀림)
        if (this.isAI) RP.AI.onParried(this, s, now);
        else M.chanceUntil = now + spb * 1.5;
      }
      if (W.key === 'katana') {
        // 태도: 받아친 공격을 그대로 되돌림
        this.stats.reflects++;
        if (s.n.attack === 'melee') this.hitMonster(M, W.reflectDmg, now, { counter: true, label: '반사' });
        else this.shots.push({ x: P.x + P.face * 0.5, y: P.y + 1.0, dir: Math.sign(M.x - P.x) || P.face, speed: 30, dmg: W.reflectDmg, kind: 'reflect', counter: true, target: M });
      } else if (W.key === 'axe') {
        const before = this.gaugeLevel();
        P.gauge = Math.min((W.gaugePerLevel || 2) * 3, P.gauge + 1);
        const lv = this.gaugeLevel();
        if (lv > before) this.popup(`도끼 게이지 ${lv}단계`, P.x, 3.0, '#ffa94d', 0.9, 14);
      } else if (W.key === 'pistol') {
        if (P.charge < W.chargeMax) { P.charge++; this.popup(`특수 탄 ${P.charge}/${W.chargeMax}`, P.x, 3.0, '#e599f7', 0.8, 13); }
      } else if (s.n.attack === 'ranged') {
        // 검: 투사체가 위로 튕겨 올랐다가 떨어짐 → 점프로 잡거나 주워서 탄약
        this.pickups.push({ x: clamp(P.x + P.face * 0.8, 0.5, this.worldW - 0.5), y: 1.2, vy: 9, landed: false });
        this.popup('튕겨냄!', P.x, 3.0, '#74c0fc', 0.7, 13);
      }
    }

    updateShots(dt, now) {
      for (const s of this.shots) {
        s.x += s.dir * (s.speed || 18) * dt;
        for (const M of this.mons) {
          if (s.dead || M.dead || Math.abs(s.x - M.x) >= this.halfOf(M) - 0.1) continue;
          if (s.target && s.target !== M) continue;
          if (!s.target && (s.y < M.y - 0.2 || s.y > M.y + sizeOf(M.def).height + 0.2)) continue; // 위아래로 빗나감
          if (s.missed === M) continue;
          // 회피: 견제(원거리) 중인 몬스터는 권총·정크젯 탄을 확률로 피하고 옆으로 빠진다 (공격 중엔 못 피함)
          if (this.isAI && !s.counter && M.aggro && M.intent === 'poke' && now >= (M.dodgeCd || 0) && !this.isAttacking(M, now)) {
            const T = RP.TIERS[M.def.tier] || RP.TIERS.elite;
            const spb = this.app.project.spb;
            if (this.rng() < (T.dodge || 0)) {
              s.missed = M;
              M.dodgeCd = now + spb * 2;
              M.evadeUntil = now + spb;
              M.dodgeFx = 0.3;
              this.stats.dodges = (this.stats.dodges || 0) + 1;
              this.popup('회피', M.x, 2.7, '#a5d8ff', 0.6, 14);
              continue;
            }
            M.dodgeCd = now + spb * 0.5; // 판정은 반 박에 한 번만
          }
          s.dead = true;
          const label = s.kind === 'reflect' ? '되돌린 탄' : s.kind === 'junk' ? '정크젯' : '';
          this.hitMonster(M, s.dmg * (s.beat ? RP.BEAT_MUL : 1), now, { counter: !!s.counter, beat: s.beat, label, shot: s.kind !== 'reflect' });
        }
        if (s.range && Math.abs(s.x - s.x0) > s.range) s.dead = true;
        if (s.x < -1 || s.x > this.worldW + 1 || Math.abs(s.x - this.player.x) > 30) s.dead = true;
      }
      this.shots = this.shots.filter((s) => !s.dead);
    }

    // ---------- 그리기 ----------
    draw(now) {
      const g = this.g;
      const w = this.w;
      const h = this.h;
      const app = this.app;
      const p = app.project;
      const spb = p.spb;
      const hud = p.settings.laneHud ? 66 : 0;
      const W = this.worldW;
      // 카메라: 필드는 설정한 화면 폭만큼 보이고 플레이어를 따라감, 보스 방·고정 채보는 방 전체
      const viewW = this.field ? Math.max(8, +p.settings.viewW || 20) : W;
      const scale = Math.max(6, Math.min(w / viewW, (h - hud - 50) / 6.6));
      const visW = w / scale;
      const camX = visW >= W ? W / 2 : clamp(this.player.x, visW / 2, W - visW / 2);
      const groundY = h - hud - 34;
      const sx = (x) => w / 2 + (x - camX) * scale;
      const sy = (y) => groundY - y * scale;
      this.view = { sx, sy, scale, camX, visW };

      // 배경 + 박자 맥동
      g.fillStyle = '#121620';
      g.fillRect(0, 0, w, h);
      if (app.hasSong()) {
        const bf = p.timeToBeat(now);
        const ph = bf - Math.floor(bf);
        const down = p.isDownbeat(Math.floor(bf));
        const a = Math.pow(1 - ph, 4) * (down ? 0.16 : 0.08);
        if (a > 0.003) {
          g.fillStyle = `rgba(94,200,255,${a})`;
          g.fillRect(0, 0, w, groundY);
        }
      }
      // 바닥
      g.fillStyle = '#1b2130';
      g.fillRect(0, groundY, w, h - groundY - hud);
      g.fillStyle = '#3a4560';
      g.fillRect(sx(0), groundY, W * scale, 2);
      // 맵 끝 벽
      g.fillStyle = '#0b0e14';
      if (sx(0) > 0) g.fillRect(0, 0, sx(0), groundY);
      if (sx(W) < w) g.fillRect(sx(W), 0, w - sx(W), groundY);
      g.font = '10px sans-serif';
      g.textAlign = 'center';
      for (let x = 0; x <= W; x += 2) {
        const X = sx(x);
        if (X < -10 || X > w + 10) continue;
        g.fillStyle = x % 10 === 0 ? '#4a5570' : '#2a3142';
        g.fillRect(X, groundY + 2, 1, x % 10 === 0 ? 9 : 6);
        if (this.field && x % 10 === 0) { g.fillStyle = '#4a5570'; g.fillText(`${x}m`, X, groundY + 21); }
      }

      // 발판
      for (const q of this.plats || []) {
        const X0 = sx(q.x0);
        const X1 = sx(q.x1);
        if (X1 < -10 || X0 > w + 10) continue;
        g.fillStyle = '#2c3650';
        g.fillRect(X0, sy(q.y), X1 - X0, 0.28 * scale);
        g.fillStyle = '#5c6d96';
        g.fillRect(X0, sy(q.y), X1 - X0, 2);
        g.fillStyle = 'rgba(92,109,150,0.25)';
        g.fillRect(X0 + 4, sy(q.y) + 0.28 * scale, 2, q.y * scale - 0.28 * scale);
        g.fillRect(X1 - 6, sy(q.y) + 0.28 * scale, 2, q.y * scale - 0.28 * scale);
      }

      const P = this.player;
      const sched = this.schedule();

      // 디버그: 유지 거리, 근접 사거리
      if (p.settings.debug) {
        for (const M of this.alive()) {
          const m = M.def;
          const side = Math.sign(M.x - P.x) || 1;
          const a = P.x + side * m.preferredMin;
          const b = P.x + side * m.preferredMax;
          g.fillStyle = 'rgba(116,192,252,0.13)';
          g.fillRect(sx(Math.min(a, b)), groundY - 6, Math.abs(b - a) * scale, 6);
          g.fillStyle = 'rgba(255,135,135,0.16)';
          g.fillRect(sx(M.x - m.meleeRange), sy(1.6), m.meleeRange * 2 * scale, 1.6 * scale);
          if (this.field && !M.aggro) {
            // 어그로 범위
            g.strokeStyle = 'rgba(255,212,59,0.35)';
            g.setLineDash([4, 4]);
            g.strokeRect(sx(M.x - (m.aggroRange || 10)), sy(3.2), (m.aggroRange || 10) * 2 * scale, 3.2 * scale);
            g.setLineDash([]);
          }
          g.fillStyle = '#adb5bd';
          g.font = '11px sans-serif';
          g.textAlign = 'center';
          g.fillText(`거리 ${Math.abs(M.x - P.x).toFixed(1)}m`, sx(M.x), sy(4.1));
        }
      }

      // 몬스터들
      for (const M of this.mons) this.drawMonster(g, M, now, sched, sx, sy, scale);

      // 근거리 지속 공격 / 타격 순간 이펙트
      for (const s of sched) {
        if (s.n.attack !== 'melee' || s.owner.dead) continue;
        const M = s.owner;
        const st = this.state.get(s.n.id);
        const col = RP.NOTE_TYPES[s.n.type].color;
        const activeEnd = RP.NOTE_TYPES[s.n.type].hasLen ? s.end : s.hit + 0.12;
        if (now >= s.hit && now <= activeEnd) {
          const dir = M.face;
          const k = s.n.type === 'roll' ? ((now - s.hit) / (spb / 4)) % 1 : (now - s.hit) / Math.max(0.12, activeEnd - s.hit);
          g.strokeStyle = col;
          g.lineWidth = s.n.type === 'double' ? 7 : 4;
          g.globalAlpha = st && st.result === 'DODGE' ? 0.35 : 0.9;
          g.beginPath();
          // 몬스터 무기 끝 = 플레이어 무기와 맞부딪히는 접촉점 (닿으면 거기까지, 아니면 사거리 끝까지)
          const cx = sx(M.x);
          const cy = sy(M.y + 1.0);
          const reachX = st && st.connect ? Math.abs(this.contactX(M.x, true, this.halfOf(M)) - M.x) : s.def.meleeRange;
          const rr = Math.max(0.4, reachX) * scale;
          const a0 = dir > 0 ? -1.2 + k * 0.4 : Math.PI + 1.2 - k * 0.4;
          g.arc(cx, cy, rr, dir > 0 ? a0 : a0 - 1.6, dir > 0 ? a0 + 1.6 : a0, false);
          g.stroke();
          g.globalAlpha = 1;
        }
      }

      // 투사체
      for (const s of sched) {
        if (s.n.attack !== 'ranged') continue;
        const st = this.state.get(s.n.id);
        if (!st || !st.launched) continue;
        const M = s.owner;
        const T = RP.NOTE_TYPES[s.n.type];
        const col = T.color;
        if (s.n.type === 'hold' && now >= s.hit && now <= s.end && st.result !== 'BREAK' && st.result !== 'MISS') {
          // 빔
          const x0 = sx(M.x + M.face * 0.7);
          const x1 = sx(st.connect ? this.contactX(M.x, false, this.halfOf(M)) : st.finalX);
          g.strokeStyle = col;
          g.lineWidth = 9;
          g.globalAlpha = 0.75;
          g.beginPath();
          g.moveTo(x0, sy(this.projY(st, 0)));
          g.lineTo(x1, sy(this.projY(st, 1)));
          g.stroke();
          g.globalAlpha = 1;
          continue;
        }
        if (s.n.type === 'roll') {
          // 탄막: 박의 1/4 간격으로 연속 발사
          const travel = s.hit - s.launch;
          const gap = spb / 4;
          for (let e = s.launch; e <= s.end - travel + 1e-6; e += gap) {
            const pr = (now - e) / travel;
            if (pr < 0 || pr > 1.05) continue;
            const x = st.launchX + (this.projTarget(s, st) - st.launchX) * Math.min(1, pr);
            g.beginPath();
            g.arc(sx(x), sy(this.projY(st, Math.min(1, pr))), 0.16 * scale, 0, Math.PI * 2);
            g.fillStyle = col;
            g.fill();
          }
          if (now <= s.end && st.holding) this.drawRollCount(g, st, p.rollHits(s.n), sx(P.x), sy(3.7));
          continue;
        }
        if (now > s.hit + 0.5) continue;
        if (st.done && st.result !== 'DODGE' && now > s.hit) continue;
        const x = this.projX(s, st, now);
        const prog = clamp((now - s.launch) / Math.max(1e-6, s.hit - s.launch), 0, 1);
        const r = (s.n.type === 'double' ? 0.34 : 0.24) * scale;
        const PY = sy(this.projY(st, (now - s.launch) / Math.max(1e-6, s.hit - s.launch)));
        g.globalAlpha = now > s.hit ? Math.max(0, 1 - (now - s.hit) / 0.5) : 1;
        if (s.n.type === 'special') {
          g.beginPath();
          g.moveTo(sx(x), PY - r * 1.3);
          g.lineTo(sx(x) + r * 1.3, PY);
          g.lineTo(sx(x), PY + r * 1.3);
          g.lineTo(sx(x) - r * 1.3, PY);
          g.closePath();
        } else {
          g.beginPath();
          g.arc(sx(x), PY, r, 0, Math.PI * 2);
        }
        g.fillStyle = col;
        g.fill();
        if (st.warn) {
          g.strokeStyle = '#ffa94d';
          g.lineWidth = 2;
          g.stroke();
        }
        if (now <= s.hit) {
          g.beginPath();
          g.arc(sx(x), PY, r + (1 - prog) * 1.4 * scale, 0, Math.PI * 2);
          g.strokeStyle = col;
          g.lineWidth = 2;
          g.stroke();
          if (s.n.type === 'special' || s.n.type === 'double') this.drawTag(g, s.n, sx(x), PY - r - 14);
        }
        g.globalAlpha = 1;
      }

      // 근거리 연타 카운트
      for (const s of sched) {
        if (s.n.attack !== 'melee' || s.n.type !== 'roll') continue;
        const st = this.state.get(s.n.id);
        if (st && st.holding && now >= s.hit && now <= s.end) this.drawRollCount(g, st, p.rollHits(s.n), sx(P.x), sy(3.7));
      }

      // 플레이어
      const pw = 0.8 * scale;
      const ph2 = 1.6 * scale;
      g.fillStyle = P.hurt > 0 ? '#ff6b6b' : '#4dabf7';
      RP.roundRect(g, sx(P.x) - pw / 2, sy(P.y) - ph2, pw, ph2, 5);
      g.fill();
      g.fillStyle = '#e7f5ff';
      g.fillRect(sx(P.x) + P.face * pw * 0.2 - 2.5, sy(P.y + 1.25), 5, 5);
      const Wp = this.weapon;
      // ── 무기 범위 = 공격 범위 = 패링 판정 위치 (하나로 통일) ──
      //  몸 앞 끝(BODY_HALF) ~ 무기 사거리. 맨 앞 실선이 '판정선': 투사체는 여기서, 근접은 몬스터 몸이 닿는 곳에서 판정
      const zx0 = P.x + P.face * BODY_HALF;
      const zx1 = P.x + P.face * this.reach;
      const zl = sx(Math.min(zx0, zx1));
      const zw = Math.abs(zx1 - zx0) * scale;
      {
        g.fillStyle = P.swing > 0 ? 'rgba(255,146,43,0.13)' : 'rgba(231,245,255,0.08)';
        g.fillRect(zl, sy(P.y + 1.8), zw, 1.8 * scale);
        g.strokeStyle = P.swing > 0 ? '#ffa94d' : 'rgba(231,245,255,0.75)';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(sx(zx1), sy(P.y + 1.9));
        g.lineTo(sx(zx1), sy(P.y));
        g.stroke();
      }
      // 다음에 맞을 공격: 닿을 지점(접촉점)에 줄어드는 원 → 원이 점이 되는 순간 = 누를 때
      {
        let nx = null;
        for (const s of sched) {
          if (s.owner.dead || s.hit < now - 0.02) continue;
          const st = this.state.get(s.n.id);
          if (st && st.done) continue;
          if (s.hit - now > spb * 2) break;
          nx = s;
          break;
        }
        if (nx) {
          const melee = nx.n.attack === 'melee';
          const k = clamp((nx.hit - now) / (spb * 2), 0, 1);
          const cpx = this.contactX(nx.owner.x, melee);
          const behind = (Math.sign(nx.owner.x - P.x) || P.face) !== P.face;
          const col = behind ? '#ff6b6b' : RP.NOTE_TYPES[nx.n.type].color;
          const cy = sy(P.y + 0.9);
          // 접촉점 표시 (세로 막대 + 점)
          g.strokeStyle = col;
          g.lineWidth = 3;
          g.globalAlpha = 0.5 + (1 - k) * 0.5;
          g.beginPath();
          g.moveTo(sx(cpx), sy(P.y + 1.8));
          g.lineTo(sx(cpx), sy(P.y));
          g.stroke();
          // 줄어드는 원
          g.lineWidth = 2;
          g.beginPath();
          g.arc(sx(cpx), cy, (0.12 + k * 1.6) * scale, 0, Math.PI * 2);
          g.stroke();
          g.beginPath();
          g.arc(sx(cpx), cy, 0.12 * scale, 0, Math.PI * 2);
          g.fillStyle = col;
          g.fill();
          // 근접 예고선: 몬스터 → 접촉점
          if (melee) {
            g.setLineDash([6, 5]);
            g.lineWidth = 2;
            g.beginPath();
            g.moveTo(sx(nx.owner.x), cy);
            g.lineTo(sx(cpx), cy);
            g.stroke();
            g.setLineDash([]);
          }
          g.globalAlpha = 1;
          if (behind) {
            g.fillStyle = '#ff6b6b';
            g.font = 'bold 12px sans-serif';
            g.textAlign = 'center';
            g.fillText('뒤에서 옴! 돌아보기', sx(P.x), sy(P.y + 2.3));
          }
        }
      }
      const holdingNow = this.app.keys.KeyJ && [...this.state.values()].some((s) => s.holding);
      if (P.parryFlash > 0 || holdingNow) {
        // 패링(막기): 판정 범위 전체가 빛남 + 막은 지점 불꽃
        g.globalAlpha = holdingNow ? 0.45 : (P.parryFlash / 0.14) * 0.6;
        g.fillStyle = holdingNow ? '#69db7c' : '#e7f5ff';
        g.fillRect(zl, sy(P.y + 1.8), zw, 1.8 * scale);
        g.globalAlpha = 1;
      }
      if (this.spark && this.spark.t > 0) {
        const r = (1 - this.spark.t / 0.25) * 0.8 * scale + 4;
        g.strokeStyle = this.spark.col;
        g.lineWidth = 3;
        g.globalAlpha = this.spark.t / 0.25;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          g.beginPath();
          g.moveTo(sx(this.spark.x) + Math.cos(a) * r * 0.4, sy(P.y + 0.9) + Math.sin(a) * r * 0.4);
          g.lineTo(sx(this.spark.x) + Math.cos(a) * r, sy(P.y + 0.9) + Math.sin(a) * r);
          g.stroke();
        }
        g.globalAlpha = 1;
      }
      if (P.swing > 0) {
        // 도끼 선딜: 머리 위로 들어 올림
        g.strokeStyle = '#ffa94d';
        g.lineWidth = 4;
        g.beginPath();
        g.moveTo(sx(P.x), sy(P.y + 1.4));
        g.lineTo(sx(P.x - P.face * 0.5), sy(P.y + 2.3));
        g.stroke();
      }
      if (P.shotgun > 0) {
        // 샷건: 몸 앞 끝 ~ 샷건 사거리
        g.fillStyle = `rgba(229,153,247,${P.shotgun / 0.18 * 0.35})`;
        g.beginPath();
        g.moveTo(sx(zx0), sy(P.y + 1));
        g.lineTo(sx(P.x + P.face * (BODY_HALF + Wp.shotgunRange)), sy(P.y + 1.9));
        g.lineTo(sx(P.x + P.face * (BODY_HALF + Wp.shotgunRange)), sy(P.y + 0.1));
        g.closePath();
        g.fill();
      } else if (P.slash > 0 && !Wp.ranged) {
        // 플레이어 근접 공격: 무기 범위 상자 그대로 채움 (보이는 곳 = 맞는 곳)
        g.fillStyle = Wp.key === 'axe' ? '#ffa94d' : '#e7f5ff';
        g.globalAlpha = (P.slash / 0.14) * 0.55;
        g.fillRect(zl, sy(P.y + 1.8), zw, 1.8 * scale);
        g.globalAlpha = 1;
      }

      // 플레이어 탄 (정크젯·권총·되돌린 탄)
      const SHOT_COL = { junk: '#74c0fc', pistol: '#ced4da', reflect: '#ffd43b' };
      for (const s of this.shots) {
        g.beginPath();
        g.arc(sx(s.x), sy(s.y), (s.kind === 'pistol' ? 0.1 : 0.18) * scale, 0, Math.PI * 2);
        g.fillStyle = SHOT_COL[s.kind] || '#74c0fc';
        g.fill();
      }
      // 튕겨낸 투사체 (주우면 탄약)
      for (const k of this.pickups) {
        const blink = k.landed && this.now - k.landedAt > PICKUP_LIFE - 2 && Math.floor(this.now * 8) % 2;
        if (blink) continue;
        g.beginPath();
        g.arc(sx(k.x), sy(k.y), 0.2 * scale, 0, Math.PI * 2);
        g.fillStyle = '#74c0fc';
        g.fill();
        g.strokeStyle = '#e7f5ff';
        g.lineWidth = 1.5;
        g.stroke();
      }

      // 팝업
      const tnow = performance.now();
      this.popups = this.popups.filter((pp) => tnow - pp.born < pp.dur);
      g.textAlign = 'center';
      for (const pp of this.popups) {
        const k = (tnow - pp.born) / pp.dur;
        g.globalAlpha = 1 - k * k;
        g.fillStyle = pp.color;
        g.font = `bold ${pp.size}px sans-serif`;
        g.fillText(pp.text, sx(pp.x), sy(pp.y) - k * 22);
      }
      g.globalAlpha = 1;

      this.drawOffscreen(g, now, sched, w, sx, sy);
      this.drawStats(g, w);
      if (this.isAI && !this.alive().length) {
        g.fillStyle = '#ffd43b';
        g.font = 'bold 18px sans-serif';
        g.textAlign = 'center';
        g.fillText('전멸! — 다시 소환하려면 [다시 소환] 또는 ⏮', w / 2, h * 0.32);
      }
      if (hud) this.drawLane(g, now, w, h - hud, hud, sched);
    }

    drawMonster(g, M, now, sched, sx, sy0, scale) {
      const m = M.def;
      const SZ = sizeOf(m);
      const H = SZ.height / 1.9;
      // 몸 기준 높이: 발 높이(M.y) + 키에 비례 → 크기·발판·비행이 그대로 그려짐
      const sy = (y) => sy0(M.y + y * H);
      const mw = SZ.half * 2 * scale;
      const mh = SZ.height * scale;
      if (M.dead) {
        const k = clamp((performance.now() - M.deadAt) / 600, 0, 1);
        if (k >= 1) {
          g.fillStyle = 'rgba(120,120,120,0.25)';
          g.fillRect(sx(M.x) - mw / 2, sy(0) - 6, mw, 6);
          return;
        }
        g.globalAlpha = 1 - k;
      }
      // 몬스터의 현재 행동 찾기
      let windupNote = null;
      for (const s of sched) {
        if (s.owner === M && s.windup <= now && now < s.hit) {
          if (!windupNote || s.hit < windupNote.hit) windupNote = s;
        }
      }
      let mcol = M.color;
      if (M.stagger > 0) mcol = '#7f8c8d';
      if (M.flash > 0) mcol = '#ffffff';
      g.fillStyle = mcol;
      RP.roundRect(g, sx(M.x) - mw / 2, sy(0) - mh, mw, mh, 6);
      g.fill();
      if (m.locomotion === 'flying' && !M.dead) {
        // 날개 (파닥임)
        const fl = Math.sin(now * 18 + M.uid) * 0.35;
        g.fillStyle = mcol;
        g.globalAlpha = 0.8;
        for (const d of [-1, 1]) {
          g.beginPath();
          g.moveTo(sx(M.x + d * SZ.half * 0.6), sy(1.3));
          g.lineTo(sx(M.x + d * (SZ.half + 0.9)), sy(1.6 + fl * 2));
          g.lineTo(sx(M.x + d * (SZ.half + 0.4)), sy(0.9));
          g.closePath();
          g.fill();
        }
        g.globalAlpha = 1;
      }
      g.fillStyle = '#ffe3e3';
      g.fillRect(sx(M.x) + M.face * mw * 0.18 - 3, sy(1.45), 6, 6);
      if (M.guardFlash > 0 && !M.dead) {
        // 가드: 앞쪽에 방패 선
        g.strokeStyle = '#dee2e6';
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(sx(M.x + M.face * (SZ.half + 0.2)), sy(0.2));
        g.lineTo(sx(M.x + M.face * (SZ.half + 0.2)), sy(1.8));
        g.stroke();
      }
      if (windupNote && !M.dead) {
        const s = windupNote;
        const col = RP.NOTE_TYPES[s.n.type].color;
        const end = s.launch !== null ? s.launch : s.hit;
        const prog = clamp((now - s.windup) / Math.max(1e-6, end - s.windup), 0, 1);
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.globalAlpha = 0.5 + 0.5 * prog;
        RP.roundRect(g, sx(M.x) - mw / 2 - 3, sy(0) - mh - 3, mw + 6, mh + 6, 8);
        g.stroke();
        g.globalAlpha = 1;
        if (s.n.attack === 'melee') {
          // 근접: 몬스터 주변 고리가 줄어들어 타격 순간에 닫힌다
          const r = (0.9 + 2.2 * (1 - prog)) * scale;
          g.beginPath();
          g.arc(sx(M.x), sy(0.95), r, 0, Math.PI * 2);
          g.strokeStyle = col;
          g.lineWidth = 2.5;
          g.stroke();
          this.drawTag(g, s.n, sx(M.x), sy(2.3));
        } else if (now < s.launch) {
          // 원거리 시전: 손에 구체가 커진다
          g.beginPath();
          g.arc(sx(M.x + M.face * 0.8), sy(1.1), (0.1 + 0.25 * prog) * scale, 0, Math.PI * 2);
          g.fillStyle = col;
          g.fill();
          this.drawTag(g, s.n, sx(M.x), sy(2.3));
        }
        if (s.n.moveName) {
          g.fillStyle = '#e9ecef';
          g.font = '11px sans-serif';
          g.textAlign = 'center';
          g.fillText(s.n.moveName, sx(M.x), sy(2.75));
        }
      }
      if (M.chanceUntil > now && !M.dead) {
        g.fillStyle = '#ffd43b';
        g.font = 'bold 13px sans-serif';
        g.textAlign = 'center';
        g.fillText('★ 반격 찬스', sx(M.x), sy(3.6));
      }
      g.fillStyle = '#ffc9c9';
      g.font = '11px sans-serif';
      g.textAlign = 'center';
      if (this.isAI) {
        // 체력 바 + 페이즈
        const bw = 1.6 * scale;
        const bx = sx(M.x) - bw / 2;
        const by = sy(0) + 8;
        g.fillStyle = '#2b2f3a';
        g.fillRect(bx, by, bw, 5);
        g.fillStyle = '#ff6b6b';
        g.fillRect(bx, by, bw * clamp(M.hp / M.maxHp, 0, 1), 5);
        g.fillStyle = '#ffc9c9';
        const T = RP.TIERS[m.tier] || RP.TIERS.elite;
        g.fillText(`${m.name}${T.phases > 1 ? ` · ${M.phase}페이즈` : ''}${M.aggro ? '' : ' · 순찰 중'}`, sx(M.x), by + 18);
      } else {
        g.fillText(`${m.name}  피해 ${M.damage}`, sx(M.x), sy(0) + 16);
      }
      g.globalAlpha = 1;
    }

    // 화면 밖 몬스터: 가장자리에 방향·거리 표시, 공격 준비 중이면 색으로 경고
    drawOffscreen(g, now, sched, w, sx, sy) {
      const P = this.player;
      for (const M of this.mons) {
        if (M.dead) continue;
        const X = sx(M.x);
        if (X >= 0 && X <= w) continue;
        const left = X < 0;
        const ex = left ? 16 : w - 16;
        const ey = sy(1.0);
        let wind = null;
        for (const s of sched) if (s.owner === M && s.windup <= now && now < s.hit && (!wind || s.hit < wind.hit)) wind = s;
        const col = wind ? RP.NOTE_TYPES[wind.n.type].color : M.aggro ? '#ff8787' : '#5c6378';
        g.fillStyle = col;
        g.beginPath();
        g.moveTo(left ? 4 : w - 4, ey);
        g.lineTo(left ? 16 : w - 16, ey - 9);
        g.lineTo(left ? 16 : w - 16, ey + 9);
        g.closePath();
        g.fill();
        if (wind) {
          const k = clamp((now - wind.windup) / Math.max(1e-6, wind.hit - wind.windup), 0, 1);
          g.beginPath();
          g.arc(ex, ey, 10 + (1 - k) * 18, 0, Math.PI * 2);
          g.strokeStyle = col;
          g.lineWidth = 2;
          g.stroke();
        }
        g.font = '11px sans-serif';
        g.textAlign = left ? 'left' : 'right';
        g.fillStyle = col;
        g.fillText(`${M.def.name} ${Math.abs(M.x - P.x).toFixed(0)}m${M.aggro ? '' : ' (못 봄)'}`, left ? 22 : w - 22, ey - 14);
      }
    }

    drawTag(g, n, x, y) {
      const T = RP.NOTE_TYPES[n.type];
      let txt = T.label;
      if (n.type === 'special') txt += ` (${n.key}+J)`;
      if (n.type === 'double') txt += ' ×2';
      g.font = 'bold 12px sans-serif';
      g.textAlign = 'center';
      g.fillStyle = T.color;
      g.fillText(txt, x, y);
    }

    drawRollCount(g, st, need, x, y) {
      g.font = 'bold 16px sans-serif';
      g.textAlign = 'center';
      g.fillStyle = st.count >= need ? '#ffe066' : '#ff8787';
      g.fillText(`연타 ${st.count}/${need}`, x, y);
    }

    drawStats(g, w) {
      const s = this.stats;
      const P = this.player;
      g.font = '12px sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      const lines = [
        [`PERFECT ${s.PERFECT}`, JUDGE_COLORS.PERFECT],
        [`GOOD ${s.GOOD}`, JUDGE_COLORS.GOOD],
        [`MISS ${s.MISS + s.BREAK}`, JUDGE_COLORS.MISS],
        [`회피 ${s.DODGE}`, JUDGE_COLORS.DODGE],
      ];
      let x = 12;
      for (const [t, c] of lines) {
        g.fillStyle = c;
        g.fillText(t, x, 20);
        x += g.measureText(t).width + 14;
      }
      const offs = s.offsets;
      let avg = null;
      if (offs.length) avg = offs.reduce((a, b) => a + b, 0) / offs.length;
      g.fillStyle = '#adb5bd';
      const avgTxt = avg === null ? '평균 오차 -' : `평균 오차 ${avg >= 0 ? '+' : ''}${avg.toFixed(0)}ms (${avg > 8 ? '늦음' : avg < -8 ? '빠름' : '정확'})`;
      const last = this.lastJudge ? `  마지막 ${this.lastJudge.ms >= 0 ? '+' : ''}${this.lastJudge.ms.toFixed(0)}ms` : '';
      g.fillText(avgTxt + last, 12, 38);
      const warns = [];
      if (s.speedWarn) warns.push(`투사체 속도 경고 ${s.speedWarn}회`);
      if (s.rangeWarn) warns.push(`근접 사거리 밖 ${s.rangeWarn}회`);
      if (warns.length) {
        g.fillStyle = '#ffa94d';
        g.fillText(warns.join(' · '), 12, 56);
      }
      // 오른쪽 위: 체력 바 + 무기 자원
      const W = this.weapon;
      const bw = 120;
      const bx = w - 12 - bw;
      g.fillStyle = '#2b2f3a';
      g.fillRect(bx, 10, bw, 8);
      g.fillStyle = P.hp <= 3 ? '#ff6b6b' : '#51cf66';
      g.fillRect(bx, 10, bw * clamp(P.hp / P.maxHp, 0, 1), 8);
      g.textAlign = 'right';
      g.font = 'bold 12px sans-serif';
      g.fillStyle = '#e9ecef';
      g.fillText(`HP ${P.hp}/${P.maxHp}`, bx - 8, 18);
      let res = '';
      if (W.key === 'sword') res = `정크젯 탄약 ${P.ammo}`;
      else if (W.key === 'katana') res = '패링 = 반사';
      else if (W.key === 'axe') res = `게이지 ${this.gaugeLevel()}단계 (${P.gauge}/${(W.gaugePerLevel || 2) * 3})`;
      else if (W.key === 'pistol') res = `특수 탄 ${P.charge}/${W.chargeMax}`;
      g.font = '12px sans-serif';
      g.fillStyle = '#a5d8ff';
      g.fillText(`[${W.key === 'sword' ? 1 : W.key === 'katana' ? 2 : W.key === 'axe' ? 3 : 4}] ${W.label} · ${res}`, w - 12, 36);
      g.fillStyle = '#868e96';
      const kills = this.isAI ? `처치 ${s.kills}/${this.mons.length} · ` : '';
      const extra = [s.guarded ? `가드당함 ${s.guarded}` : '', s.behind ? `뒤에서 맞음 ${s.behind}` : ''].filter(Boolean).join(' · ');
      g.fillText(`${kills}박 맞춘 공격 ${s.onBeat}${extra ? ' · ' + extra : ''}`, w - 12, 53);
      if (this.app.auto) {
        g.fillStyle = '#ffd43b';
        g.fillText('자동 플레이 (관전)', w - 12, 70);
      }
    }

    // 리듬게임식 레인: 판정선으로 노트가 흘러온다
    drawLane(g, now, w, y0, hh, sched) {
      const p = this.app.project;
      const spb = p.spb;
      g.fillStyle = '#0c0f15';
      g.fillRect(0, y0, w, hh);
      g.fillStyle = '#232838';
      g.fillRect(0, y0, w, 1);
      const jx = 90;
      const pxPerSec = 150 / spb; // 1박 = 150px
      const lanes = { melee: y0 + hh * 0.3, ranged: y0 + hh * 0.72 };
      g.font = '11px sans-serif';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffb4a2';
      g.fillText('근접 공격', 10, lanes.melee);
      g.fillStyle = '#a5d8ff';
      g.fillText('투사체', 10, lanes.ranged);
      // 박 선
      const bStart = Math.floor(p.timeToBeat(now - jx / pxPerSec));
      const bEnd = Math.ceil(p.timeToBeat(now + (w - jx) / pxPerSec));
      for (let b = bStart; b <= bEnd; b++) {
        const x = jx + (p.beatToTime(b) - now) * pxPerSec;
        if (x < 60) continue;
        g.fillStyle = p.isDownbeat(b) ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.08)';
        g.fillRect(x, y0 + 4, 1, hh - 8);
      }
      g.fillStyle = '#ff4d6d';
      g.fillRect(jx - 1, y0 + 3, 3, hh - 6);
      g.save();
      g.beginPath();
      g.rect(60, y0, w - 60, hh);
      g.clip();
      for (const s of sched) {
        const x0 = jx + (s.hit - now) * pxPerSec;
        const x1 = jx + (s.end - now) * pxPerSec;
        if (x1 < 40 || x0 > w + 20) continue;
        const res = this.results.get(s.n.id);
        RP.drawNoteShape(g, s.n, x0, x1, lanes[s.n.attack], { scale: 0.85, alpha: res ? 0.25 : 1 });
      }
      g.restore();
      g.textBaseline = 'alphabetic';
    }
  }

  RP.Game = Game;
  RP.WORLD_W = WORLD_W;
})();
