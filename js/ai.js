// AI 전투: 몬스터가 패턴을 골라 박에 맞춰 공격한다.
//  0) 필드에서는 플레이어가 어그로 범위(aggroRange) 안에 들어와야 전투 시작 (보스 방은 바로)
//  1) 쉬는 시간이 끝나면 쿨타임이 끝난 패턴 중 하나를 가중치로 고른다 (보스는 페이즈 조건)
//  2) 자리 잡는 이동 시간 + 첫 노트 선딜 이후의 박 중 정렬 규칙(정박/반박/마디 첫 박)에 맞는 박에 시작
//  3) 원거리 노트는 거리에 맞춰 비행 박 수를 정한다 → 멀리서 쏴도 도착은 박 위
//  4) 다른 몬스터가 예약한 타격 구간과 겹치면 다음 정렬 박으로 미룬다 (박 예약)
//  5) 패턴이 끝나면 등급·페이즈에 따라 바로 다음 패턴으로 이어가기도 한다 (보스 연계)
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  const GAP_BEATS = 0.75; // 서로 다른 몬스터의 타격 사이 최소 간격 (박)
  const REACTION_BEATS = 0.25; // 결정 후 선딜 시작까지 여유
  const MAX_TRIES = 12;
  const ARENA_XS = [14, 18.5, 10.5];

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const tierOf = (def) => RP.TIERS[def.tier] || RP.TIERS.elite;

  const AI = {
    // 'cur' / 'b:2' / 'c:0' → 몬스터 데이터
    resolveSpawn(app, key) {
      const p = app.project;
      if (key === 'cur') return p.monster;
      const [kind, idx] = String(key).split(':');
      let src = null;
      if (kind === 'b') src = RP.MONSTER_PRESETS[+idx];
      else if (kind === 'c' && RP.UI && RP.UI.customPresets) src = RP.UI.customPresets()[+idx];
      return src ? RP.normalizeMonster(src) : null;
    },

    worldOf(p) {
      return p.settings.stage === 'arena' ? RP.ARENA_W : Math.max(30, +p.settings.fieldLen || 60);
    },

    spawn(game, time) {
      const app = game.app;
      const p = app.project;
      const field = p.settings.stage !== 'arena';
      const W = this.worldOf(p);
      const keys = (p.settings.spawn && p.settings.spawn.length ? p.settings.spawn : ['cur']).slice(0, 3);
      const xs = p.settings.spawnX || [20, 32, 44];
      game.rng = mulberry32(app.aiSeed != null ? app.aiSeed : (Math.random() * 1e9) | 0);
      const out = [];
      keys.forEach((k, i) => {
        const def = this.resolveSpawn(app, k);
        if (!def) return;
        const x = field ? clamp(+xs[i] || 20 + i * 12, 6, W - 1) : ARENA_XS[i % ARENA_XS.length];
        const E = game.makeEntity(def, x, i);
        const T = tierOf(def);
        E.home = x;
        E.aggro = !field; // 보스 방: 문이 잠기면 바로 전투
        // 처음엔 2박 + 무작위로 흩어서 동시에 덤비지 않게
        E.freeAt = p.timeToBeat(time) + 2 + game.rng() * T.restBeats[1];
        out.push(E);
      });
      if (!out.length) {
        const E = game.makeEntity(p.monster, field ? 20 : 14, 0);
        E.home = E.x;
        E.aggro = !field;
        out.push(E);
      }
      return out;
    },

    phaseOf(E) {
      const T = tierOf(E.def);
      const pct = (E.hp / E.maxHp) * 100;
      let ph = 1;
      const th = E.def.phaseHp || [100, 60, 30];
      for (let k = 1; k < T.phases && k < th.length; k++) if (pct <= th[k]) ph = k + 1;
      return ph;
    },

    // ── 전술 의도: 몬스터마다 4~8박 동안 유지하는 "작전". 패턴 선택과 이동이 모두 이걸 따른다 ──
    //  press(압박) : 멀어도 돌진해서 근접 패턴. 총알은 가드하며 전진
    //  poke(견제)  : 거리를 두고 원거리 패턴. 권총 사거리 밖을 노리고 총알을 피함
    //  bait(유인)  : 플레이어 무기 범위 바로 밖에서 맴돌다 헛휘두르면 응징, 안 휘두르면 파고듦
    chooseIntent(game, E, now) {
      const m = E.def;
      const T = tierOf(m);
      const P = game.player;
      const W = game.weapon || {};
      const moves = (m.moves || []).filter((mv) => mv.notes && mv.notes.length);
      const canRanged = moves.some((mv) => mv.notes.some((n) => n.attack === 'ranged'));
      const canMelee = moves.some((mv) => mv.notes.some((n) => n.attack === 'melee'));
      const dist = Math.abs(P.x - E.x);
      const why = [];
      const w = { press: canMelee ? 1 : 0, poke: canRanged ? 1 : 0, bait: canMelee ? (T.bait || 0) * 2 : 0 };
      if (m.style === 'melee') w.press *= 3;
      if (m.style === 'ranged') { w.poke *= 4; w.press *= 0.3; }
      if (m.style === 'mixed') w.press *= 1.2;
      // 플레이어 무기에 따라
      if (W.ranged) {
        // 권총: 멀리서 쏘게 두면 안 됨 → 근접 가능한 몹은 가드하며 압박, 원거리 몹은 사거리 밖에서 견제
        w.press *= 2.5; w.bait *= 0.3; w.poke *= m.style === 'ranged' ? 1.5 : 0.4;
        why.push('권총 대응');
      } else if (W.key === 'katana') { w.press *= 1.6; w.poke *= 0.5; why.push('반사 경계'); }
      else if (W.key === 'sword' && (P.ammo >= 1 || game.pickups.length)) { w.press *= 1.4; w.poke *= 0.7; }
      else if (W.key === 'axe') { w.bait *= 1.3; why.push('도끼 헛스윙 유도'); }
      // 체력 · 상황
      if (E.hp / E.maxHp < 0.3) w.press *= 1.3;
      if (P.hp <= 2) { w.press *= 1.4; why.push('마무리'); }
      if (dist > 9 && canRanged) w.poke *= 1.3;
      // 원거리 패턴이 계속 막히면 압박으로, 근접이 계속 막히면 견제·유인으로
      const read = E.read || {};
      let rStreak = 0;
      let mStreak = 0;
      for (const mv of moves) {
        const r = read[mv.id];
        if (!r) continue;
        if (mv.notes[0].attack === 'ranged') rStreak = Math.max(rStreak, r.streak); else mStreak = Math.max(mStreak, r.streak);
      }
      if (rStreak >= 2) { w.press *= 1.5; why.push('원거리가 읽힘'); }
      if (mStreak >= 2) { w.poke *= 1.4; w.bait *= 1.5; why.push('근접이 읽힘'); }
      // 같은 의도를 너무 오래 끌지 않게
      if (E.intent && w[E.intent] > 0) w[E.intent] *= 0.6;
      const keys = Object.keys(w).filter((k) => w[k] > 0);
      if (!keys.length) { E.intent = 'poke'; E.intentUntil = now + 4 * game.app.project.spb; return; }
      let sum = 0;
      for (const k of keys) sum += w[k];
      let r = game.rng() * sum;
      let pick = keys[0];
      for (const k of keys) { r -= w[k]; if (r <= 0) { pick = k; break; } }
      const spb = game.app.project.spb;
      E.intent = pick;
      E.intentWhy = why.join(' · ');
      E.intentUntil = now + spb * (4 + game.rng() * 4);
      E.baitUntil = pick === 'bait' ? now + spb * (1.5 + game.rng() * 1.5) : 0;
      const st = game.stats;
      st.intents = st.intents || { press: 0, poke: 0, bait: 0 };
      st.intents[pick]++;
      if (game.app.project.settings.debug && !game.headless) game.popup({ press: '압박', poke: '견제', bait: '유인' }[pick], E.x, 4.2, '#ffd43b', 1, 12);
    },

    // 감지: 필드 몬스터는 플레이어가 어그로 범위 안에 들어오면 전투 시작
    alert(game, E, now) {
      if (E.aggro || E.dead) return;
      E.aggro = true;
      E.aggroAt = now;
      const p = game.app.project;
      const T = tierOf(E.def);
      E.freeAt = Math.max(E.freeAt, p.timeToBeat(now) + 1 + game.rng() * T.restBeats[0]);
      game.popup('!', E.x, 2.6, '#ffd43b', 0.7, 22);
    },

    think(game, now) {
      const p = game.app.project;
      const nowBeat = p.timeToBeat(now);
      const P = game.player;
      // 플레이어 이동 속도 (부드럽게) — 다가오는지 도망가는지 판단용
      if (game._px != null && now > game._pt) {
        const v = (P.x - game._px) / (now - game._pt);
        game.pvx = (game.pvx || 0) * 0.85 + clamp(v, -20, 20) * 0.15;
      }
      game._px = P.x;
      game._pt = now;
      for (const E of game.mons) {
        if (E.dead) continue;
        if (!E.aggro && Math.abs(P.x - E.x) <= (E.def.aggroRange || 10)) this.alert(game, E, now);
        if (!E.aggro) continue;
        if (!E.intent || now >= (E.intentUntil || 0)) this.chooseIntent(game, E, now);
        if (E.plan && now > E.plan.endTime) E.plan = null;
        // 다음 패턴은 지금 패턴이 끝나기 전에 미리 정한다 (예고 동작이 쉬는 시간과 겹치도록 → 빈틈 줄임)
        if (nowBeat < E.freeAt) continue;
        if (E.plan && E.plan.queued && now < E.plan.queued) continue; // 미리 정한 패턴이 아직 시작 전
        if (E.stagger > 0) continue;
        this.plan(game, E, now);
      }
      this.assignFlank(game, nowBeat);
    },

    // 협공: 여러 마리가 한쪽에 몰려 있으면 근접 몹 하나가 플레이어 반대편으로 돌아간다 (8박마다 다시 판단)
    assignFlank(game, nowBeat) {
      const P = game.player;
      const act = game.mons.filter((E) => !E.dead && E.aggro);
      if (act.length < 2) { for (const E of game.mons) E.flankDir = null; return; }
      if (game._flankAt != null && nowBeat < game._flankAt) return;
      game._flankAt = nowBeat + 8;
      for (const E of act) E.flankDir = null;
      const sorted = act.slice().sort((a, b) => Math.abs(a.x - P.x) - Math.abs(b.x - P.x));
      const fSide = Math.sign(sorted[0].x - P.x) || 1;
      for (const E of sorted.slice(1)) {
        if (E.def.style === 'ranged' || Math.abs(E.x - P.x) > 12) continue;
        if ((Math.sign(E.x - P.x) || 1) === fSide && game.rng() < (tierOf(E.def).flank || 0)) {
          E.flankDir = -fSide;
          game.stats.flanks = (game.stats.flanks || 0) + 1;
          break;
        }
      }
    },

    // 미리 정해 두었지만 아직 예고 동작을 시작하지 않은 공격을 취소
    cancelQueued(game, E, t) {
      const before = game.live.length;
      game.live = game.live.filter((s) => s.owner !== E || s.windup <= t);
      if (game.live.length !== before && !game.live.some((s) => s.owner === E && s.end >= t)) E.plan = null;
      return game.live.length !== before;
    },
    // 공격 중(예고 동작~타격)인지
    busyAttacking(game, E, t) {
      return game.live.some((s) => s.owner === E && s.windup <= t && t <= s.end + 0.05);
    },

    // 근접 패링 성공: 콤보 마지막 타를 쳐내면 확실한 반격 기회 (다음 패턴은 1.5박 뒤로 밀림)
    //  콤보 중간 타를 쳐내면 경직만 짧게 → 남은 타격은 그대로 들어온다 (끝까지 막아야 반격)
    onParried(game, s, t) {
      const E = s.owner;
      const p = game.app.project;
      if (E.dead || s.n.attack !== 'melee') return;
      E.parriedAt = t;
      const more = game.live.some((o) => o.owner === E && o !== s && o.n.useId === s.n.useId && o.hit > s.hit + 1e-6);
      if (more) return;
      this.cancelQueued(game, E, t);
      const nb = p.timeToBeat(t);
      E.freeAt = Math.max(E.freeAt, nb + 1);
      E.prevEnd = nb + 1; // 예고 동작은 1박 뒤부터
      E.restEnd = nb + 1.5;
      E.chanceUntil = t + p.spb * 1.5;
      E.opened = true;
    },

    // 플레이어가 공격·사격하는 순간: 빈틈 응징 (빠른 패턴으로 바로 끼어듦), 원거리 몹은 샷건 보면 백스텝
    onPlayerAction(game, kind, t) {
      if (!game.isAI) return;
      const p = game.app.project;
      const P = game.player;
      const nowBeat = p.timeToBeat(t);
      for (const E of game.mons) {
        if (E.dead || !E.aggro || E.stagger > 0 || this.busyAttacking(game, E, t)) continue;
        if (E.chanceUntil > t) continue; // 반격 기회 중에는 응징 못 함 (패링 보상)
        const m = E.def;
        const dist = Math.abs(P.x - E.x);
        if (m.style !== 'melee' && (kind === 'shotgun' || (P.charge > 0 && dist < 4))) E.evadeUntil = t + p.spb * 2;
        if (E.punishCd != null && nowBeat < E.punishCd) continue;
        const baitHit = E.intent === 'bait' && kind !== 'shoot'; // 유인에 걸림: 헛휘두름은 거의 확실히 응징
        if (game.rng() > Math.min(0.95, (tierOf(m).punish || 0) * (baitHit ? 1.4 : 1))) continue;
        this.tryPunish(game, E, t, kind);
      }
    },

    // 미리 정한 다음 패턴을 버리고 빠른 패턴으로 끼어든다. 끼어들 패턴이 없으면 원래대로 되돌림
    tryPunish(game, E, t, kind) {
      // 이미 2박 안에 들어갈 공격이 있으면 굳이 바꾸지 않음 (취소·재예약이 반복되면 영영 못 때림)
      const spb = game.app.project.spb;
      if (E.plan && E.plan.punish) return false;
      if (game.live.some((s) => s.owner === E && s.hit > t && s.hit <= t + spb * 2 && !(game.state.get(s.n.id) || {}).done)) return false;
      const savedLive = game.live.slice();
      const savedPlan = E.plan;
      this.cancelQueued(game, E, t);
      const keepPlan = E.plan;
      E.plan = null;
      if (this.plan(game, E, t, { punish: kind })) return true;
      game.live = savedLive;
      E.plan = savedPlan || keepPlan;
      return false;
    },

    // 가드 성공 직후 반격
    onGuard(game, E, t) {
      const p = game.app.project;
      if (E.stagger > 0 || this.busyAttacking(game, E, t)) return;
      if (E.punishCd != null && p.timeToBeat(t) < E.punishCd) return;
      if (game.rng() > (tierOf(E.def).punish || 0)) return;
      this.tryPunish(game, E, t, 'guard');
    },

    // ── 지금 상황 (패턴 세트를 고르는 기준) ──
    //  band: 거리 구간(근접/중거리/원거리) · air: 플레이어 점프 중 · above: 발판 위라 제자리 공격이 안 닿음
    //  behind: 플레이어가 몬스터를 등짐 · approach/retreat: 다가옴/도망감 · parried: 2.5박 안에 패링당함
    //  lowHp: 몬스터 체력 30% 미만 · cornered: 플레이어가 벽 2.5m 안
    situation(game, E, now) {
      const P = game.player;
      const m = E.def;
      const spb = game.app.project.spb;
      const dist = Math.abs(P.x - E.x);
      const side = Math.sign(P.x - E.x) || 1;
      const closing = -(game.pvx || 0) * side;
      const sz = RP.SIZES[m.size] || RP.SIZES.medium;
      const flying = m.locomotion === 'flying';
      return {
        band: RP.bandOf(m, dist),
        dist,
        air: game.airborne,
        above: !flying && P.ground - E.y > sz.reachUp - 0.2,
        behind: P.face === side, // 플레이어가 보는 방향 = 몬스터 반대쪽
        approach: closing > 1.5,
        retreat: closing < -1.5 && dist > m.meleeRange,
        parried: now - (E.parriedAt == null ? -99 : E.parriedAt) < spb * 2.5,
        lowHp: E.hp / E.maxHp < 0.3,
        cornered: P.x < 2.5 || P.x > game.worldW - 2.5,
      };
    },
    // 패턴 첫 타격이 지금 위치 관계에서 닿을 수 있나
    //  제자리 근접: 발판 위(above)면 못 침, 비행 몬스터는 높이 떠 있으면 못 침 / 돌진: 같은 높이에서만 / 급강하: 비행만
    reachable(game, E, mv, S) {
      const f = mv.notes[0];
      if (f.attack === 'ranged') return true;
      const m = E.def;
      const P = game.player;
      const flying = m.locomotion === 'flying';
      const mo = f.motion || 'none';
      if (mo === 'dive') return flying;
      if (mo === 'leap') return !flying;
      if (mo === 'dash') return !S.above && Math.abs(P.ground - E.y) < 0.6;
      if (flying) return E.y - P.y < 1.3; // 높이 떠 있으면 제자리 공격은 안 닿음 → 급강하 패턴을 써야 함
      return !S.above;
    },

    // 상황 판단: 거리 · 플레이어 움직임 · 직전 패턴 · 플레이어가 읽은 패턴 · 체력으로 점수를 매겨 고른다
    //  반환 { mv, why, chase } — chase면 패턴을 쓰지 않고 먼저 다가간다
    pickMove(game, E, nowBeat, opts) {
      const app = game.app;
      const p = app.project;
      const m = E.def;
      const spb = p.spb;
      const punish = opts && opts.punish;
      let moves = (m.moves || []).filter((mv) => mv.notes && mv.notes.length);
      if (punish) {
        // 빈틈 응징: 바로 나가는 짧은 패턴만 (첫 타격이 0.5박 안, 전체 1.5박 이하), 쿨타임 무시
        const dist0 = Math.abs(game.player.x - E.x);
        // 돌진 거리: 0.5박 안에 대시로 붙을 수 있는 거리 + 사거리
        //  압박 중 원거리 공격(사격)을 보면 1박 돌진까지 허용 → 권총으로 멀리서 쏘는 걸 끊으러 달려듦
        const lunge = E.intent === 'press' && punish === 'shoot';
        const reachMelee = dist0 <= m.meleeRange + m.moveSpeed * (tierOf(m).dashMul || 1.5) * spb * (lunge ? 1 : 0.5) + 0.5;
        const S0 = this.situation(game, E, p.beatToTime(nowBeat));
        moves = moves.filter((mv) => this.reachable(game, E, mv, S0) && mv.notes[0].beat <= (lunge ? 1 : 0.5) && RP.moveLength(mv) <= (lunge ? 2 : 1.5) && (mv.minPhase || 1) <= this.phaseOf(E)
          && (mv.notes[0].attack === 'melee' ? reachMelee : dist0 <= Math.max(m.preferredMax, m.attackRange || 0)));
        if (!moves.length) return null;
        const quick = moves.reduce((a, b) => (RP.moveLength(b) < RP.moveLength(a) ? b : a));
        const label = { guard: '가드 후 반격', swing: '휘두르는 빈틈 응징', slash: '공격 빈틈 응징', shoot: '사격 빈틈 응징', shotgun: '샷건 빈틈 응징' }[punish] || '빈틈 응징';
        return { mv: quick, why: label, first: quick.notes[0].attack, dist: dist0, punish: true };
      }
      if (!moves.length) return null;
      // 편집기에서 "다음 공격으로 쓰게 하기"
      if (app.forceMove && m === p.monster) {
        const f = moves.find((mv) => mv.id === app.forceMove);
        app.forceMove = null;
        if (f) return { mv: f, why: '써보기' };
      }
      const ph = this.phaseOf(E);
      const S = this.situation(game, E, p.beatToTime(nowBeat));
      const ready = (mv) => E.cool[mv.id] == null || E.cool[mv.id] <= nowBeat;
      const usable = moves.filter((mv) => (mv.minPhase || 1) <= ph && this.reachable(game, E, mv, S));
      // 거리별 패턴 세트: 지금 거리 구간에 쓸 수 있는 패턴만. 없으면 곧 쿨타임이 끝나는 걸 기다리거나, 다른 구간 패턴으로 자리를 옮긴다
      let cand = usable.filter((mv) => ready(mv) && (mv.bands || ['close']).includes(S.band));
      let offBand = false;
      if (!cand.length) {
        const soon = usable.filter((mv) => (mv.bands || ['close']).includes(S.band) && E.cool[mv.id] - nowBeat <= 1.5);
        if (soon.length) return { mv: null, wait: Math.max(0.25, Math.min(...soon.map((mv) => E.cool[mv.id] - nowBeat))), why: '같은 거리 패턴 대기' };
        cand = usable.filter(ready);
        offBand = true;
      }
      if (!cand.length) {
        // 닿는 패턴이 하나도 없음 (예: 발판 위 플레이어 + 도약·원거리 없음) → 밑에서 기다림
        if (S.above) return { mv: null, wait: 1, why: '발판 아래서 대기', camp: true };
        return null;
      }

      const P = game.player;
      const dist = Math.abs(P.x - E.x);
      const side = Math.sign(P.x - E.x) || 1;
      const closing = -(game.pvx || 0) * side; // +면 플레이어가 다가옴
      const approaching = closing > 1.5;
      const retreating = closing < -1.5;
      const want = m.meleeRange * 0.6;
      const maxR = Math.max(m.preferredMax, m.attackRange || 0);
      const spd = Math.max(0.1, m.moveSpeed);
      const hist = E.hist || [];
      const read = E.read || {};
      const hpPct = E.hp / E.maxHp;
      const canRanged = moves.some((mv) => mv.notes.some((n) => n.attack === 'ranged'));
      const canMelee = moves.some((mv) => mv.notes.some((n) => n.attack === 'melee'));
      const minStreak = Math.min(...cand.map((mv) => (read[mv.id] ? read[mv.id].streak : 0)));
      const wk = game.weapon ? game.weapon.key : 'sword';
      const intent = E.intent || 'press';
      const dashSpd = spd * (tierOf(m).dashMul || 1.5);

      const situActive = RP.SITUATION_ORDER.filter((k) => S[k]);
      const scored = cand.map((mv) => {
        const first = mv.notes[0].attack;
        const mo = RP.MOTIONS[mv.notes[0].motion] || RP.MOTIONS.none;
        const why = [];
        let s = mv.weight || 1;
        // 0) 상황 패턴: 그 상황이면 크게 우선, 아니면 거의 안 씀
        if (mv.when && mv.when.length) {
          const hit = mv.when.filter((k) => S[k]);
          if (hit.length) { s *= 3.5; why.push(RP.SITUATIONS[hit[0]].label); } else s *= 0.25;
        }
        if (offBand) s *= 0.4;
        // 1) 거리: 첫 공격까지 걸어가야 하는 시간이 길수록 감점 (돌진·도약은 그 동작이 닿는 거리까지는 감점 없음)
        if (first === 'melee' && mo.maxDist > 0) {
          const walkB = Math.max(0, dist - mo.maxDist * 0.8) / spd / spb;
          s *= Math.exp(-walkB / 2);
          why.push(mo.label);
        } else if (first === 'melee') {
          // 다가오는 중이면 선딜 동안 더 가까워진다
          const d = Math.max(0, dist - Math.max(0, closing) * m.meleeWindupBeats * spb);
          // 압박 중이면 돌진 속도로 계산 → 멀어도 달려와서 박에 맞춰 벤다
          const walkB = Math.max(0, d - want) / (intent === 'press' ? dashSpd : spd) / spb;
          const slack = intent === 'press' ? m.approachBeats + 2 : m.approachBeats;
          const fit = walkB <= slack ? 1 : Math.exp(-(walkB - slack) / (intent === 'press' ? 2 : canRanged ? 0.7 : 1.5));
          s *= fit;
          if (fit >= 0.9) why.push(dist <= m.meleeRange + 0.5 ? '붙어 있어서 근접' : intent === 'press' ? '돌진해서 근접' : '가까워서 근접');
          else if (canRanged) why.push('멀어서 근접 감점');
        } else {
          let fit;
          if (dist < m.preferredMin * 0.75) {
            fit = canMelee ? 0.25 : 0.7; // 너무 붙음: 섞어 쓰는 몹은 근접을 고르게
            why.push(canMelee ? '너무 가까워 원거리 감점' : '물러나서 쏘기');
          } else if (dist > maxR) {
            const walkB = (dist - maxR * 0.9) / spd / spb;
            fit = Math.exp(-walkB / 3);
            why.push('사거리 밖');
          } else {
            fit = 1;
            why.push(dist >= 7 ? '멀어서 원거리' : '사거리 안');
          }
          s *= fit;
          // 원거리로 시작해서 근접으로 끝나는 패턴: 그 사이에 걸어갈 시간이 있어야 함
          const stand = clamp(dist, m.preferredMin, maxR);
          let prev = mv.notes[0];
          for (const n of mv.notes) {
            if (n.attack === 'melee') {
              const needB = Math.max(0, stand - want) / spd / spb;
              if (needB > n.beat - prev.beat + m.approachBeats) { s *= 0.15; why.push('연계 근접까지 너무 멂'); }
              break;
            }
            prev = n;
          }
        }
        // 1-5) 전술 의도
        if (intent === 'press') { if (first === 'melee') { s *= 2.2; why.push('압박'); } else s *= 0.45; }
        else if (intent === 'poke') { if (first === 'ranged') { s *= 1.8; why.push('견제'); } else if (dist > m.meleeRange + 1) s *= 0.4; }
        else if (intent === 'bait' && first === 'melee' && RP.moveLength(mv) <= 2) { s *= 1.6; why.push('유인 후 기습'); }
        // 2) 플레이어 움직임
        if (approaching && first === 'melee' && dist < m.meleeRange * 3) { s *= 1.5; why.push('다가와서 맞받아침'); }
        if (retreating && first === 'ranged') { s *= 1.5; why.push('물러나서 쏨'); }
        // 2-1) 플레이어 무기 대응
        if (wk === 'sword' && (P.ammo >= 1 || game.pickups.length) && first === 'ranged' && canMelee) { s *= 0.75; why.push('탄약 안 주기'); }
        if (wk === 'katana' && first === 'ranged' && canMelee) { s *= 0.6; why.push('반사 경계'); }
        if (wk === 'katana' && mv.notes.some((n) => n.type === 'special')) s *= 1.3;
        if (wk === 'axe' && RP.moveLength(mv) <= 1.5) { s *= 1.25; why.push('도끼엔 짧고 빠르게'); }
        if (wk === 'pistol' && P.charge > 0 && first === 'melee' && mv.notes.length >= 3) s *= 0.7; // 샷건 맞을 긴 콤보 자제
        if (wk === 'pistol' && first === 'melee' && dist > 4 && canMelee) { s *= 1.2; why.push('권총엔 거리 좁히기'); }
        // 3) 반복 방지
        if (cand.length > 1) {
          if (hist[0] === mv.id) { s *= 0.12; why.push('방금 씀'); }
          else if (hist[1] === mv.id) s *= 0.5;
        }
        // 4) 플레이어가 읽은 패턴(연속 패링)은 덜 쓰고, 못 막은 패턴은 더 쓴다
        const r = read[mv.id];
        if (r) {
          // 다른 패턴보다 더 많이 연속으로 막혔을 때만 (전부 막히면 차이 없음)
          if (r.streak >= 2 && r.streak > minStreak) { s *= 0.5; why.push('읽힘'); }
          if (r.missed > 0) { s *= 1.3; why.push('잘 맞음'); }
        }
        // 5) 페이즈 · 체력
        if ((mv.minPhase || 1) === ph && ph > 1) { s *= 1.6; why.push(`${ph}페이즈 패턴`); }
        if (hpPct < 0.3 && mv.notes.length >= 3) { s *= 1.4; why.push('궁지 → 긴 콤보'); }
        return { mv, s, why, first };
      });
      scored.sort((a, b) => b.s - a.s);
      // 점수 세제곱 비율로 뽑기: 상황에 맞는 쪽이 대부분 나오지만 매번 똑같진 않게
      const pw = (x) => x.s * x.s * x.s;
      let sum = 0;
      for (const x of scored) sum += pw(x);
      let r = game.rng() * sum;
      let pick = scored[0];
      for (const x of scored) { r -= pw(x); if (r <= 0) { pick = x; break; } }
      this.notePick(game, E, pick.mv, S);
      // 멀리 있는데 근접 패턴이 뽑힘 (돌진·도약은 그 동작으로 붙으니 제외)
      const pmo = RP.MOTIONS[pick.mv.notes[0].motion] || RP.MOTIONS.none;
      if (pick.first === 'melee' && pmo.maxDist > 0) return { mv: pick.mv, why: pick.why.slice(0, 2).join(' · ') || pmo.label, first: pick.first, dist, band: S.band };
      if (pick.first === 'melee') {
        const walkB = Math.max(0, dist - want) / (intent === 'press' ? dashSpd : spd) / spb;
        // 압박: 돌진으로 6박 안에 닿으면 그대로 패턴을 예약하고 달려온다
        if (intent === 'press' && walkB <= 6) return { mv: pick.mv, why: pick.why.slice(0, 2).join(' · ') || '압박', first: pick.first, dist };
        // 원거리도 쓰는 몹: 원거리 패턴 쿨타임이 곧 끝나면 그 자리에서 기다렸다 쏜다 (최대 2박)
        if (canRanged && walkB > m.approachBeats) {
          const readyAt = Math.min(...moves.filter((mv) => mv.notes[0].attack === 'ranged' && (mv.minPhase || 1) <= ph).map((mv) => (E.cool[mv.id] == null ? nowBeat : E.cool[mv.id])));
          if (readyAt - nowBeat <= 2) return { mv: null, wait: Math.max(0.25, readyAt - nowBeat), why: '원거리 대기' };
        }
        // 근접만 남았는데 멀다 → 패턴을 쓰지 않고 먼저 쫓아간다 (멀리서 박 맞춰 달려오는 대신)
        if (walkB > m.approachBeats + (canRanged ? 0.5 : 2)) return { mv: null, chase: true, why: '추격' };
      }
      return { mv: pick.mv, why: pick.why.slice(0, 2).join(' · ') || '기본', first: pick.first, dist, band: S.band };
    },
    // 통계: 어느 거리 구간·어떤 상황에서 어떤 패턴을 골랐나
    notePick(game, E, mv, S) {
      const st = game.stats;
      st.bandPicks = st.bandPicks || { close: 0, mid: 0, far: 0 };
      st.bandPicks[S.band]++;
      st.situPicks = st.situPicks || {};
      for (const k of mv.when || []) if (S[k]) st.situPicks[k] = (st.situPicks[k] || 0) + 1;
      st.situSeen = st.situSeen || {};
      for (const k of RP.SITUATION_ORDER) if (S[k]) st.situSeen[k] = (st.situSeen[k] || 0) + 1;
      const mo = mv.notes[0].motion;
      if (mo && mo !== 'none') { st.motionPicks = st.motionPicks || {}; st.motionPicks[mo] = (st.motionPicks[mo] || 0) + 1; }
    },

    // 판정 결과로 패턴이 "읽혔는지" 기억 (game.resolve에서 호출)
    onResolve(game, s, result) {
      const E = s.owner;
      if (!E || !s.n.moveId) return;
      const read = (E.read = E.read || {});
      const r = (read[s.n.moveId] = read[s.n.moveId] || { streak: 0, missed: 0, last: -1 });
      // 같은 패턴의 노트들이 한 번 쓰일 때마다 1회로 센다
      const ok = result === 'PERFECT' || result === 'GOOD';
      if (!ok) { r.streak = 0; r.missed++; r.failUse = s.n.useId; }
      else if (r.last !== s.n.useId && r.failUse !== s.n.useId) { r.streak++; r.missed = Math.max(0, r.missed - 1); }
      r.last = s.n.useId;
    },

    // 정렬 규칙에 맞는, b 이상인 가장 가까운 박
    alignUp(p, b, align) {
      if (align === 'half') return Math.ceil(b * 2 - 1e-6) / 2;
      if (align === 'bar') {
        const bpb = p.grid.beatsPerBar;
        const d = p.grid.downbeat;
        return d + Math.ceil((b - d) / bpb - 1e-6) * bpb;
      }
      return Math.ceil(b - 1e-6);
    },
    stepOf(p, align) {
      return align === 'half' ? 0.5 : align === 'bar' ? p.grid.beatsPerBar : 1;
    },

    // 원거리 노트를 쏠 거리: 지금 거리에서 쏠 수 있으면 그대로, 너무 가깝거나 멀면 자리를 옮긴다
    rangedStand(m, dist, game) {
      const band = Math.max(0, m.preferredMax - m.preferredMin);
      if (m.travelMode !== 'distance') {
        // 고정 비행: 유지 거리 안에서만 쏜다
        if (dist < m.preferredMin) return m.preferredMin + band * 0.3;
        if (dist > m.preferredMax) return m.preferredMax - band * 0.3;
        return dist;
      }
      const maxR = Math.max(m.preferredMax, m.attackRange || 0);
      // 너무 붙었으면 끝까지 물러나지 않고 2m만 벌리고 바로 쏜다 (계속 따라오면 영영 못 쏘는 문제)
      if (dist < m.preferredMin * 0.75) return Math.min(m.preferredMin + band * 0.3, Math.max(3, dist + 2));
      if (dist > maxR) return maxR * 0.9;
      // 권총 상대: 사거리가 더 길면 권총 사거리 밖에서 쏜다
      const W = game && game.weapon;
      if (W && W.ranged && maxR > W.range + 1 && dist < W.range + 0.8) return Math.min(W.range + 1.5, maxR * 0.95);
      return dist;
    },

    plan(game, E, now, opts) {
      const p = game.app.project;
      const m = E.def;
      const T = tierOf(m);
      const spb = p.spb;
      const nowBeat = p.timeToBeat(now);
      const punish = opts && opts.punish;
      const ahead = !!(E.plan && now <= E.plan.endTime); // 지금 패턴 진행 중에 다음 패턴 미리 정하기
      // 유인 중: 정해진 시간 동안은 먼저 치지 않고 맴돈다 (헛휘두르면 onPlayerAction에서 응징)
      if (!punish && E.intent === 'bait' && E.baitUntil) {
        if (now < E.baitUntil) { E.freeAt = ahead ? Math.max(nowBeat + 0.5, p.timeToBeat(E.plan.endTime)) : nowBeat + 0.5; return; }
        else { E.intent = 'press'; E.baitUntil = 0; } // 안 걸리면 파고듦
      }
      const pick = this.pickMove(game, E, nowBeat, opts);
      if (punish && (!pick || !pick.mv)) return; // 끼어들 패턴 없음 → 원래 일정대로
      if (ahead && (!pick || !pick.mv)) { E.freeAt = p.timeToBeat(E.plan.endTime); return; } // 쫓기·기다리기는 끝난 뒤에
      if (pick && pick.chase) {
        // 멀리 있는 근접 몹: 먼저 쫓아가고 반 박 뒤 다시 판단
        E.chaseUntil = now + spb;
        E.freeAt = nowBeat + 0.5;
        if (!E.chasing) { E.chasing = true; game.stats.chases = (game.stats.chases || 0) + 1; }
        return;
      }
      E.chasing = false;
      if (pick && pick.wait) { E.freeAt = nowBeat + pick.wait; E.camping = !!pick.camp; return; }
      E.camping = false;
      const mv = pick && pick.mv;
      if (!mv) { E.freeAt = nowBeat + 1; return; }

      // 자리 잡는 데 걸리는 시간 (첫 노트 기준) + 원거리 노트를 쏠 거리
      const first = mv.notes[0];
      const P = game.player;
      let dist = Math.abs(P.x - E.x);
      // 지금 패턴에 아직 안 끝난 치고 빠지기가 있으면 3m 물러난 자리에서 출발한다 (미리 고를 때 이동 시간 계산)
      if (game.live.some((s) => s.owner === E && s.n.motion === 'back' && s.hit + spb * 0.5 > now)) dist += 3;
      const want = m.meleeRange * 0.6;
      let travel = 0;
      let stand = dist;
      const fmo = RP.MOTIONS[first.motion] || RP.MOTIONS.none;
      if (first.attack === 'melee' && fmo.maxDist > 0) {
        // 돌진·도약·급강하: 동작이 닿는 거리(80%)까지만 다가가면 된다
        travel = Math.max(0, dist - fmo.maxDist * 0.8) / Math.max(0.1, m.moveSpeed * (T.dashMul || 1.5) * 0.85);
        stand = Math.min(dist, fmo.maxDist * 0.8);
      } else if (first.attack === 'melee') {
        // 붙으러 갈 때는 돌진 속도 (여유 15%)
        travel = Math.max(0, dist - want) / Math.max(0.1, m.moveSpeed * (T.dashMul || 1.5) * 0.85);
        stand = want;
      } else {
        stand = this.rangedStand(m, dist, game);
        travel = Math.abs(dist - stand) / Math.max(0.1, m.moveSpeed);
      }
      // 노트별 비행 박 (근거리 뒤에 오는 원거리는 붙어 있는 거리에서 쏜다)
      let meleeSeen = false;
      const plan = mv.notes.map((n) => {
        if (n.attack === 'melee') { meleeSeen = true; return { n, travel: null, stand: want }; }
        const d = meleeSeen ? Math.max(want, m.preferredMin * 0.5) : stand;
        // 비행 시간은 넉넉하게(실제보다 먼 거리 기준) 잡는다: 발사 직전에 거리를 다시 재서 늦추는 건 언제든 되지만
        //  선딜이 시작된 뒤엔 앞당길 수 없음 → 플레이어가 물러나도 투사체가 갑자기 빨라지지 않게
        return { n, travel: RP.travelFor(m, meleeSeen ? Math.max(d + 2, 4) : d + 1.5, spb), stand: d };
      });
      const leadOf = (x) => (x.n.attack === 'melee' ? m.meleeWindupBeats + RP.motionBeats(x.n) : m.castBeats + x.travel);

      // 모든 노트의 선딜이 지금 이후에 시작해야 한다
      let needOrigin = -Infinity;
      for (const x of plan) needOrigin = Math.max(needOrigin, nowBeat + REACTION_BEATS + leadOf(x) - x.n.beat);
      needOrigin = Math.max(needOrigin, nowBeat + REACTION_BEATS + travel / spb + leadOf(plan[0]) - first.beat);
      // 이전 패턴 뒤: 예고 동작은 이전 패턴이 끝난 뒤 시작, 첫 타격은 쉬는 시간이 지난 뒤
      if (E.prevEnd != null && !punish) {
        for (const x of plan) needOrigin = Math.max(needOrigin, E.prevEnd + leadOf(x) - x.n.beat);
        if (E.restEnd != null) needOrigin = Math.max(needOrigin, E.restEnd - first.beat);
      }

      const len = RP.moveLength(mv);
      let b0 = this.alignUp(p, needOrigin, mv.align);
      const step = this.stepOf(p, mv.align);
      const gap = GAP_BEATS * spb;
      let ok = false;
      for (let tries = 0; tries < MAX_TRIES; tries++, b0 += step) {
        ok = true;
        for (const x of plan) {
          const n = x.n;
          const hk = p.beatToTime(b0 + n.beat);
          const ek = p.beatToTime(b0 + n.beat + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0));
          for (const s of game.live) {
            if (s.owner === E || s.owner.dead) continue;
            if (hk < s.end + gap && ek + gap > s.hit) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (ok) break;
      }
      if (!ok) { if (!punish) E.freeAt = nowBeat + 1; return; } // 다른 몬스터가 바쁨 → 잠시 뒤 다시
      if (punish) {
        E.punishCd = nowBeat + 4; // 응징은 4박에 한 번까지
        game.stats.punishes = (game.stats.punishes || 0) + 1;
      }

      // 노트 생성
      const useId = (game.useSeq = (game.useSeq || 0) + 1);
      for (const x of plan) {
        const n = x.n;
        const ln = {
          id: 'a' + game.liveSeq++, type: n.type, attack: n.attack, beat: b0 + n.beat, len: n.len, key: n.key, hits: n.hits,
          motion: n.attack === 'melee' ? n.motion || 'none' : 'none', jumpable: !!n.jumpable,
          moveId: mv.id, moveName: mv.name, srcId: n.id, travel: x.travel, useId, px0: P.x,
        };
        const tm = RP.timingOf(ln, m, p.grid);
        game.live.push(Object.assign({ n: ln, owner: E, def: m, stand: x.stand }, tm));
      }
      game.live.sort((a, b) => a.hit - b.hit);
      const endBeat = b0 + len;
      E.plan = { move: mv, b0, endTime: p.beatToTime(endBeat), startTime: p.beatToTime(b0), queued: ahead ? E.plan.endTime : 0, punish: !!punish };
      E.cool[mv.id] = endBeat + (mv.cooldownBeats || 0);
      // 쉬는 시간: 등급 × 공격 빈도 × 페이즈 배수. 보스는 일정 확률로 바로 다음 패턴으로 연계
      const ph = this.phaseOf(E);
      const aggr = m.aggression == null ? 0.6 : m.aggression;
      const restMul = (T.restMul || [1])[Math.min(ph, (T.restMul || [1]).length) - 1];
      const chain = (T.chain || [0])[Math.min(ph, (T.chain || [0]).length) - 1];
      let rest = (T.restBeats[0] + (T.restBeats[1] - T.restBeats[0]) * game.rng()) * (1.3 - aggr * 0.6) * restMul;
      E.chained = game.rng() < chain;
      if (E.chained) rest = 0.25;
      E.prevEnd = endBeat;
      E.restEnd = endBeat + rest;
      // 다음 결정 시점: 예고 동작(최대 1.5박)을 쉬는 시간과 겹치게 미리. 단 지금 패턴 마지막 1박 전부터만
      E.freeAt = Math.max(endBeat - 1, E.restEnd - REACTION_BEATS - Math.min(1.5, Math.max(m.meleeWindupBeats || 1, m.castBeats || 0)) - 0.25);
      E.movesDone = (E.movesDone || 0) + 1;
      const st = game.stats;
      // 선택 기록: 같은 패턴 연속 여부, 거리별 첫 공격 종류, 고른 이유
      if (E.hist && E.hist[0] === mv.id) st.repeats = (st.repeats || 0) + 1;
      E.hist = [mv.id, ...(E.hist || [])].slice(0, 4);
      (st.picks = st.picks || []).push({ dist: pick.dist, first: pick.first, why: pick.why, style: m.style, uid: E.uid });
      E.lastWhy = `${mv.name} · ${pick.why}`;
      if (p.settings.debug && !game.headless) game.popup(E.lastWhy, E.x, 3.6, '#adb5bd', 1.4, 11);
      st.moveUse[mv.id] = (st.moveUse[mv.id] || 0) + 1;
      if (E.chained) st.chains = (st.chains || 0) + 1;
      if (E.lastEndBeat != null) (st.rests = st.rests || []).push(b0 - E.lastEndBeat);
      E.lastEndBeat = endBeat;
      (st.combos = st.combos || []).push(mv.notes.length);
      return true;
    },

    // ---- 자동 진행 (자동 플레이 + 플레이어가 알아서 걸어가며 싸움) ----
    pilot(game, now) {
      const P = game.player;
      const keys = game.pilotKeys;
      const p = game.app.project;
      keys.KeyA = keys.KeyD = false;
      // 곧 공격이 들어오면 제자리에서 패링
      //  (패턴 확인 모드는 예고 동작부터 멈춤, 실전 봇은 타격 직전에만 멈추고 그 사이엔 파고듦)
      const busy = game.app.pilotPassive
        ? game.live.some((s) => !s.owner.dead && s.end > now - 0.05 && s.windup < now + 0.6 * p.spb + 0.15)
        : game.live.some((s) => !s.owner.dead && s.end > now - 0.05 && s.hit < now + 0.25);
      let target = null;
      for (const E of game.mons) if (!E.dead && (!target || Math.abs(E.x - P.x) < Math.abs(target.x - P.x))) target = E;
      // 빠른 무기(쿨타임 짧음)는 반 박마다, 느린 무기는 정박에만 행동
      const fastW = game.weapon.cooldown <= p.spb * 1.2;
      const grid = fastW ? 2 : 1;
      const beatT = p.beatToTime(Math.round(p.timeToBeat(now) * grid) / grid);
      const onBeat = Math.abs(now - beatT) < 0.02;
      if (!target) {
        if (P.x < game.worldW - 1) keys.KeyD = true; // 전부 처치 → 계속 탐색
        return;
      }
      const d = target.x - P.x;
      const ad = Math.abs(d);
      // 실제 플레이어처럼 거리를 바꿔가며 싸운다: 붙기 → 중간 → 멀리 빠지기 (각 몇 초)
      //  공격이 들어오는 중에는 제자리 패링
      //  4번째 자세: 가까운 발판 위로 올라가 버티기 (몬스터가 위에 있는 플레이어를 어떻게 공략하는지 확인)
      const STANCES = [1.2, 5, 10, 'plat'];
      const stance = STANCES[Math.floor(now / (game.app.pilotPassive ? 5 : 7)) % 4];
      const plat = stance === 'plat' ? (game.plats || []).filter((q) => q.y <= 2.1 && Math.abs((q.x0 + q.x1) / 2 - target.x) < 12)
        .sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - P.x) - Math.abs((b.x0 + b.x1) / 2 - P.x))[0] : null;
      // 하단 공격(점프로 피할 수 있음)은 실력만큼 점프로 피한다
      //  (같은 패턴은 노트 id를 다시 쓰므로 예약된 공격 하나하나를 기준으로 한 번만 판단)
      game._jumpSeen = game._jumpSeen || new WeakSet();
      for (const s of game.live) {
        if (s.owner.dead || !s.n.jumpable || game._jumpSeen.has(s)) continue;
        const dt0 = s.hit - now;
        if (dt0 > 0.24 || dt0 < 0.05) continue;
        game._jumpSeen.add(s);
        const sk = game.app.botSkill != null ? game.app.botSkill : 1;
        if (game.rng() < sk * 0.8 && P.y - P.ground < 0.05) game.keyDown('Space', now, {});
      }
      // 발판 자세가 아닐 때 발판 위에 있으면 내려온다 (몬스터 머리 위에서 버티기만 하는 교착 방지)
      if (stance !== 'plat' && P.ground > 0.1 && P.y - P.ground < 0.05 && !busy) game.keyDown('Space', now, { KeyS: true });
      const goPlat = () => {
        if (!plat) return false;
        const cx = (plat.x0 + plat.x1) / 2;
        if (P.ground >= plat.y - 0.01 && P.x >= plat.x0 && P.x <= plat.x1) { if (Math.abs(cx - P.x) > 0.8) keys[cx > P.x ? 'KeyD' : 'KeyA'] = true; return true; }
        if (busy) return true;
        if (Math.abs(cx - P.x) > 0.3) keys[cx > P.x ? 'KeyD' : 'KeyA'] = true;
        if (Math.abs(cx - P.x) < 1.6 && P.y - P.ground < 0.05) game.keyDown('Space', now, {});
        return true;
      };
      const moveTo = (goalDist) => {
        if (busy) return;
        let gx = target.x - Math.sign(d || 1) * goalDist;
        if (gx < 0.8 || gx > game.worldW - 0.8) gx = target.x + Math.sign(d || 1) * goalDist; // 벽이면 반대편
        gx = clamp(gx, 0.8, game.worldW - 0.8);
        if (Math.abs(gx - P.x) > 0.3) keys[gx > P.x ? 'KeyD' : 'KeyA'] = true;
      };
      if (game.app.pilotPassive) {
        // 패턴 확인용: 때리지 않고 버티기만 하면서 거리를 바꾼다 (상황별 패턴 선택 확인)
        if (target.aggro && !goPlat()) moveTo(stance === 'plat' ? 5 : stance);
        return;
      }
      const W = game.weapon;
      // 공격이 오는 쪽으로 돌아본다 (무기는 앞쪽만 막음)
      let incoming = null;
      for (const s of game.live) {
        if (s.owner.dead || s.hit < now - 0.02 || s.hit > now + 0.45) continue;
        const st = game.state.get(s.n.id);
        if (st && st.done) continue;
        if (!incoming || s.hit < incoming.hit) incoming = s;
      }
      if (incoming && !P.swing) P.face = Math.sign(incoming.owner.x - P.x) || P.face;
      // 주울 탄약(검): 가까우면 주우러 감
      if (W.key === 'sword' && !busy && game.pickups.length) {
        const k = game.pickups.reduce((a, b) => (Math.abs(b.x - P.x) < Math.abs(a.x - P.x) ? b : a));
        if (Math.abs(k.x - P.x) < 7 && Math.abs(k.x - P.x) > 0.3) { keys[k.x > P.x ? 'KeyD' : 'KeyA'] = true; return; }
      }
      // 무기별 유지 거리: 권총은 중거리, 근접 무기는 붙기. 가끔 빠졌다가 다시 붙음(사람처럼)
      // 몬스터 몸 가장자리(반폭 0.65m)가 무기 범위에 들어오면 맞음
      const hfT = (RP.SIZES[target.def.size] || RP.SIZES.medium).half;
      const reach = W.ranged ? 6 : W.range + hfT - 0.2;
      if (stance === 'plat' && target.aggro && (target.movesDone || 0) >= 1 && goPlat()) { /* 발판 위에서 버팀 */ }
      else if (W.ranged) {
        const want = P.charge > 0 ? 2 : stance > 6 ? 9 : 6;
        if (Math.abs(ad - want) > 1) moveTo(want);
      } else if (stance > 6 && target.aggro && (target.movesDone || 0) >= 1) moveTo(stance);
      else if (!busy && ad > reach) keys[d > 0 ? 'KeyD' : 'KeyA'] = true;

      // 다음 타격까지 남은 시간 → 그 안에 휘두르고 다시 막을 수 있을 때만 공격 (사람처럼)
      let nextHitIn = Infinity;
      for (const s of game.live) {
        if (s.owner.dead || s.hit < now - 0.05) continue;
        const st = game.state.get(s.n.id);
        if (st && st.done) continue;
        nextHitIn = Math.min(nextHitIn, s.hit - now);
      }
      if (!incoming) P.face = Math.sign(d) || P.face; // 공격하려면 적을 봐야 함
      const chance = target.chanceUntil > now;
      if (!onBeat || now - (game.pilotLastAct || -9) < Math.max(W.cooldown, (p.spb / grid) * 0.9)) return;
      const act = (fn) => { fn(); game.pilotLastAct = now; };
      if (W.key === 'pistol') {
        if (nextHitIn < 0.12) return;
        if (P.charge > 0 && ad - hfT <= W.shotgunRange && game.vOverlap(target)) act(() => game.fire(now));
        else if (target.aggro && ad <= W.range) act(() => game.attack(now));
        return;
      }
      // 근접: 휘두르는 시간(선딜+후딜) + 여유 0.2초 안에 들어오는 공격이 없을 때. 반격 기회면 바로
      const needT = (W.windup || 0) + (W.key === 'axe' ? 0.25 : 0) + 0.2;
      const inReach = ad - hfT <= W.range && game.vOverlap(target);
      if (inReach && (chance ? nextHitIn > needT - 0.1 : nextHitIn > needT)) act(() => game.attack(now));
      else if (W.key === 'sword' && P.ammo > 0 && target.aggro && !inReach && nextHitIn > 0.2) act(() => game.fire(now));
    },

    // 헤드리스 전투 시뮬레이션 (실제 화면과 같은 무대: 필드/보스 방)
    //  run=false (패턴 확인): 플레이어는 버티기만 하고 몬스터는 죽지 않음. 모두 바로 전투, 보스는 시간으로 페이즈를 넘김
    //  run=true  (필드 진행): 플레이어가 걸어가며 실제로 처치. 멀리서 오는 공격·화면 밖 공격을 잰다
    simulate(app, opts) {
      opts = opts || {};
      const p = app.project;
      const run = !!opts.run;
      const seconds = run ? opts.seconds || 90 : Math.min(opts.seconds || 60, Math.max(10, app.player.duration || 60));
      const keys = {};
      // run: 봇이 사람처럼 가끔 실수(botSkill)하고, 등 뒤·휘두르는 중엔 못 막음 → 몬스터가 실제로 위협적인지 측정
      const proxy = {
        project: p, player: { rate: 1, sfx() {}, duration: app.player.duration }, keys, auto: true, pilot: true, pilotPassive: !run,
        aiSeed: opts.seed || 7, hasSong: () => true,
        weaponOverride: opts.weapon || null,
        botSkill: run ? (opts.skill != null ? opts.skill : p.settings.botSkill != null ? p.settings.botSkill : 0.85) : null,
      };
      if (!RP._aiSimGame) RP._aiSimGame = new RP.Game(document.createElement('canvas'), proxy);
      const g = RP._aiSimGame;
      g.app = proxy;
      g.headless = true;
      const savedMode = p.settings.mode;
      p.settings.mode = 'ai';
      g.reset(0, true);
      p.settings.mode = savedMode;
      if (!run) for (const E of g.mons) E.aggro = true;
      const dt = 1 / 60;
      const viewW = Math.max(8, +p.settings.viewW || 20);
      const atk = []; // 공격 하나하나: 시작 거리, 화면 밖 여부, 원거리 발사 거리·속도
      const seen = new Map();
      // 끝까지 못 깎은 보스는 시간을 페이즈 수로 나눠 체력을 내려서라도 모든 페이즈 패턴을 확인
      const phaseCuts = g.mons.map((E) => {
        const T = tierOf(E.def);
        const th = E.def.phaseHp || [100, 60, 30];
        const cuts = [];
        if (!run) for (let k = 1; k < T.phases && k < th.length; k++) cuts.push({ t: (seconds * k) / T.phases, hp: (th[k] / 100) * E.maxHp - 0.01, done: false });
        return cuts;
      });
      const firstAggro = new Map();
      let endT = seconds;
      for (let now = 0; now < seconds; now += dt) {
        g.mons.forEach((E, i) => {
          for (const c of phaseCuts[i]) if (!c.done && now >= c.t) { c.done = true; if (!E.dead && E.aggro) E.hp = Math.min(E.hp, c.hp); }
          if (E.aggro && !firstAggro.has(E)) firstAggro.set(E, now);
        });
        g.update(dt, now);
        const camX = clamp(g.player.x, viewW / 2, Math.max(viewW / 2, g.worldW - viewW / 2));
        for (const s of g.live) {
          let a = seen.get(s.n.id);
          if (!a && s.windup <= now) {
            a = { t: s.hit, e: s.end, owner: s.owner.uid, attack: s.n.attack, d0: Math.abs(s.owner.x - g.player.x), off: Math.abs(s.owner.x - camX) > viewW / 2 };
            seen.set(s.n.id, a);
            atk.push(a);
          }
          if (a && a.attack === 'ranged' && a.v == null) {
            const st = g.state.get(s.n.id);
            if (st && st.launched) { a.v = st.speed; a.dl = Math.abs(st.launchX - st.launchPX); a.tb = s.n.travel; }
          }
        }
        if (g.mons.every((E) => E.dead) && !g.live.some((s) => s.end > now)) { endT = now; break; }
        if (run && g.player.hp <= 0) { endT = now; break; } // 플레이어 사망
      }
      const hits = atk.slice().sort((a, b) => a.t - b.t);
      let overlap = 0;
      let maxIn4 = 0;
      for (let i = 0, j = 0; i < hits.length; i++) {
        while (hits[i].t - hits[j].t > 4) j++;
        maxIn4 = Math.max(maxIn4, i - j + 1);
        if (i && hits[i].owner !== hits[i - 1].owner && hits[i].t - hits[i - 1].e < p.spb * 0.5) overlap++;
      }
      // 전투 중인 시간 기준 통계 (걸어가는 시간 제외)
      const t0 = firstAggro.size ? Math.min(...firstAggro.values()) : 0;
      const fightT = Math.max(1, endT - t0);
      const ts = [t0, ...hits.map((h) => h.t).filter((t) => t >= t0), endT];
      let longest = 0;
      for (let i = 1; i < ts.length; i++) longest = Math.max(longest, ts[i] - ts[i - 1]);
      const BUCKETS = [[0, 3, '붙어서 ≤3m'], [3, 7, '중거리 3~7m'], [7, 12, '원거리 7~12m'], [12, 999, '초원거리 12m+']];
      const byDist = BUCKETS.map(([a, b, label]) => {
        const list = atk.filter((x) => x.d0 >= a && x.d0 < b);
        const rs = list.filter((x) => x.v != null);
        return {
          label, count: list.length, ranged: rs.length, off: list.filter((x) => x.off).length,
          vMin: rs.length ? Math.min(...rs.map((x) => x.v)) : null, vMax: rs.length ? Math.max(...rs.map((x) => x.v)) : null,
          tbMax: rs.length ? Math.max(...rs.map((x) => x.tb || 0)) : null,
        };
      });
      const st = g.stats;
      const avg = (a) => (a && a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
      // 패턴 선택이 상황에 맞았는지: 섞어 쓰는 몹이 멀리서 근접으로 시작했나 / 붙어서 원거리로 시작했나
      const picks = st.picks || [];
      const mixed = picks.filter((x) => x.style === 'mixed');
      const far = mixed.filter((x) => x.dist >= 7);
      const near = mixed.filter((x) => x.dist <= 2.5);
      const whyCount = {};
      for (const x of picks) for (const w of String(x.why).split(' · ')) whyCount[w] = (whyCount[w] || 0) + 1;
      const choice = {
        picks: picks.length,
        repeats: st.repeats || 0,
        outran: st.outran || 0,
        chases: st.chases || 0,
        far: far.length, farMelee: far.filter((x) => x.first === 'melee').length,
        near: near.length, nearRanged: near.filter((x) => x.first === 'ranged').length,
        why: Object.entries(whyCount).sort((a, b) => b[1] - a[1]).slice(0, 6),
      };
      return {
        seconds: endT,
        fightSeconds: fightT,
        stage: p.settings.stage === 'arena' ? 'arena' : 'field',
        run,
        clearTime: g.mons.every((E) => E.dead) ? endT : null,
        attacks: hits.length,
        perMin: (hits.length / fightT) * 60,
        maxIn4,
        longest,
        overlap,
        offScreen: atk.filter((x) => x.off).length,
        byDist,
        avgCombo: avg(st.combos),
        avgRest: avg(st.rests) * p.spb,
        chains: st.chains || 0,
        choice,
        weapon: g.weapon.key,
        botSkill: proxy.botSkill,
        hpLeft: g.player.hp,
        hurt: st.hurt || 0,
        died: run && g.player.hp <= 0,
        guarded: st.guarded || 0,
        punishes: st.punishes || 0,
        intents: Object.assign({ press: 0, poke: 0, bait: 0 }, st.intents),
        dodges: st.dodges || 0,
        bandPicks: Object.assign({ close: 0, mid: 0, far: 0 }, st.bandPicks),
        situPicks: Object.assign({}, st.situPicks),
        situSeen: Object.assign({}, st.situSeen),
        motionPicks: Object.assign({}, st.motionPicks),
        motions: st.motions || 0,
        jumpDodge: st.jumpDodge || 0,
        flanks: st.flanks || 0,
        behind: st.behind || 0,
        swingHit: st.swingHit || 0,
        dmgDealt: st.damage || 0,
        bossHpLeft: g.mons.reduce((s, E) => s + Math.max(0, E.hp), 0) / Math.max(1, g.mons.reduce((s, E) => s + E.maxHp, 0)),
        kills: st.kills,
        cleared: g.mons.every((E) => E.dead),
        speedWarn: st.speedWarn,
        rangeWarn: st.rangeWarn,
        moveUse: Object.assign({}, st.moveUse),
        moveWarn: JSON.parse(JSON.stringify(st.moveWarn)),
        monsters: g.mons.map((E) => E.def.name),
      };
    },
  };

  RP.AI = AI;
})();
