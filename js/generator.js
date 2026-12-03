// 자동 패턴 생성: 음악 분석 결과 + 몬스터 스탯 → 노트
// 규칙 기반이라 같은 시드면 항상 같은 결과가 나온다.
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  RP.DIFFICULTIES = {
    1: { label: '쉬움', sub: 1, minGap: 1, perBar: 1.2, active: 0.5, extras: 0.12, special: false },
    2: { label: '보통', sub: 2, minGap: 1, perBar: 2, active: 0.6, extras: 0.2, special: true },
    3: { label: '어려움', sub: 2, minGap: 0.5, perBar: 3, active: 0.7, extras: 0.28, special: true },
    4: { label: '매우 어려움', sub: 4, minGap: 0.5, perBar: 4.5, active: 0.8, extras: 0.35, special: true },
  };
  const INTENSITY_MUL = [0.55, 1, 1.4]; // 조용함 / 보통 / 고조
  const INTENSITY_ACT = [0.6, 1, 1.35];
  const START_DIST = 8; // 테스트 화면의 시작 거리 (플레이어 5m, 몬스터 13m)

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function quantile(arr, q) {
    const s = arr.filter((v) => isFinite(v)).sort((a, b) => a - b);
    if (!s.length) return 0;
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
  }

  function lowerBound(arr, x) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (arr[m] < x) lo = m + 1; else hi = m;
    }
    return lo;
  }

  // 노트가 끝나는 시각 (몬스터가 다음 행동을 할 수 있게 되는 시점)
  function commitEnd(p, n) {
    const tm = p.noteTiming(n);
    if (n.attack === 'melee' || RP.NOTE_TYPES[n.type].hasLen) return tm.end;
    return tm.launch;
  }

  RP.generatePattern = function (app, opts) {
    const p = app.project;
    const an = app.analysis;
    const m = p.monster;
    if (!an) throw new Error('먼저 음악을 불러와 주세요');
    const D = RP.DIFFICULTIES[opts.difficulty] || RP.DIFFICULTIES[2];
    const T = RP.TIERS[m.tier] || RP.TIERS.boss; // 등급이 난이도 위에서 상한을 건다
    const sub = Math.min(D.sub, T.maxSub);
    const rng = mulberry32((opts.seed >>> 0) || 1);
    const spb = p.spb;
    const bpb = p.grid.beatsPerBar;
    const dur = an.duration;
    const from = Math.max(0, opts.from == null ? 0 : opts.from);
    const to = Math.min(dur - 0.05, opts.to == null ? dur : opts.to);
    const density = opts.density || 1;
    const allowed = RP.NOTE_ORDER.filter((k) => (m.allowedTypes || RP.NOTE_ORDER).includes(k));
    if (!allowed.length) throw new Error('사용할 노트 종류를 하나 이상 골라주세요');
    const can = (k) => allowed.includes(k);
    // 공격 방식이 근거리만/원거리만이면 무조건 그것만, 섞어서면 근거리 비율대로 (한쪽이 사라지지 않게 20~80%)
    const ratio = m.style === 'melee' ? 1 : m.style === 'ranged' ? 0 : clamp(m.meleeRatio == null ? 0.5 : m.meleeRatio, 0.2, 0.8);
    const aggression = clamp(m.aggression == null ? 0.6 : m.aggression, 0.05, 1);
    const want = m.meleeRange * 0.6;

    // ---- 음악 특징 ----
    const energyAt = (t) => an.energy[clamp(Math.round(t * an.energyRate), 0, an.energy.length - 1)] || 0;
    const band = (k, t) => an.bandAt(an.env[k], t);
    const activity = (t0, t1) => {
      const env = an.env.full;
      const f0 = Math.max(0, Math.floor(an.timeFrame(t0)));
      const f1 = Math.min(env.length - 1, Math.ceil(an.timeFrame(t1)));
      let s = 0;
      let c = 0;
      for (let f = f0; f <= f1; f++) { s += env[f]; c++; }
      return c ? s / c : 0;
    };
    const allOn = [...an.onsets.low, ...an.onsets.mid, ...an.onsets.high].map((o) => o.t).sort((a, b) => a - b);
    const onsets = [];
    for (const t of allOn) if (!onsets.length || t - onsets[onsets.length - 1] > 0.04) onsets.push(t);
    const countOn = (t0, t1) => lowerBound(onsets, t1) - lowerBound(onsets, t0);

    // 곡 전체 기준 통계 (구간 상대 비교용)
    const songB0 = Math.ceil(p.timeToBeat(0));
    const songB1 = Math.floor(p.timeToBeat(dur)) - 1;
    const acts = [];
    const dens = [];
    for (let b = songB0; b <= songB1; b++) {
      const t = p.beatToTime(b);
      acts.push(activity(t, t + spb));
      dens.push(countOn(t - 0.03, t + spb - 0.03));
    }
    const actQ = quantile(acts, 0.25);
    const densQ = Math.max(3, quantile(dens, 0.9));

    // 마디별 강도 (조용함 0 / 보통 1 / 고조 2)
    const barOf = (b) => Math.floor((b - p.grid.downbeat) / bpb);
    const barStartBeat = (k) => p.grid.downbeat + k * bpb;
    const barE = new Map();
    for (let k = barOf(songB0); k <= barOf(songB1); k++) {
      const t0 = p.beatToTime(barStartBeat(k));
      const t1 = p.beatToTime(barStartBeat(k + 1));
      let s = 0;
      let c = 0;
      for (let t = Math.max(0, t0); t < Math.min(dur, t1); t += 0.05) { s += energyAt(t); c++; }
      if (c) barE.set(k, s / c);
    }
    const eVals = [...barE.values()].filter((v) => v > 0.02);
    const q35 = quantile(eVals, 0.35);
    const q70 = quantile(eVals, 0.7);
    const silentE = Math.max(0.02, quantile(eVals, 0.05) * 0.5); // 이보다 작으면 사실상 무음
    const levelOfBar = (k) => {
      const e = barE.get(k) || 0;
      return e >= q70 ? 2 : e >= q35 ? 1 : 0;
    };

    // ---- 기존 노트 정리 ----
    const inRange = (n) => {
      const t = p.beatToTime(n.beat);
      return t >= from - 1e-6 && t <= to + 1e-6;
    };
    const kept = p.notes.filter((n) => !inRange(n) || (opts.keepManual && !n.auto));
    const keptIn = kept.filter(inRange);
    const minGap = Math.max(D.minGap, T.minGap);
    const blocked = (b, e) => keptIn.some((n) => b < p.noteEndBeat(n) + minGap - 1e-6 && e > n.beat - minGap + 1e-6);

    // 범위 시작 직전 상태 (몬스터가 가까이 있나, 멀리 있나)
    let lastAttack = null; // 곡 시작: 아직 자리를 잡지 않았으니 첫 공격도 이동 시간을 확인
    let lastDist = START_DIST;
    let lastCommit = 0;
    let lastEndBeat = -Infinity;
    const before = kept.filter((n) => p.beatToTime(n.beat) < from).sort((a, b) => a.beat - b.beat);
    if (before.length) {
      const n = before[before.length - 1];
      lastAttack = n.attack;
      lastDist = n.attack === 'melee' ? want : (m.preferredMin + m.preferredMax) / 2;
      lastCommit = commitEnd(p, n);
      lastEndBeat = p.noteEndBeat(n);
    }

    // 유지 거리를 벗어났을 때 몬스터가 자리 잡는 거리 (game.js와 같은 규칙: 경계에서 30% 안쪽)
    const prefW = Math.max(0, m.preferredMax - m.preferredMin);
    const seekDist = (d) => (d < m.preferredMin ? m.preferredMin + prefW * 0.3 : d > m.preferredMax ? m.preferredMax - prefW * 0.3 : d);
    // 직전 행동에서 이 공격으로 넘어가는 데 필요한 시간
    const transitionNeed = (attack) => {
      if (attack === 'melee') return Math.max(0, lastDist - want) / Math.max(0.1, m.moveSpeed) + 0.2;
      const t = seekDist(lastDist);
      return t === lastDist ? 0 : Math.abs(t - lastDist) / Math.max(0.1, m.moveSpeed) + 0.2;
    };
    const firstWindup = (attack, beat) =>
      p.beatToTime(beat) - (attack === 'melee' ? m.meleeWindupBeats : m.castBeats + m.travelBeats) * spb;

    const bStart = Math.ceil(p.timeToBeat(from) * sub) / sub;
    const bEnd = p.timeToBeat(to);
    const phraseLen = 2 * bpb;
    let ps = barStartBeat(barOf(Math.floor(bStart)));
    let prevLevel = ps > songB0 ? levelOfBar(barOf(ps) - 1) : 0;
    let activeStreak = 0;
    let specialIdx = Math.floor(rng() * 3);
    const out = [];

    for (; ps < bEnd; ps += phraseLen) {
      const k0 = barOf(ps);
      const level = Math.max(levelOfBar(k0), levelOfBar(k0 + 1));
      const sectionStart = level > prevLevel;
      prevLevel = level;

      let pActive = clamp((aggression / 0.6) * D.active * INTENSITY_ACT[level] * T.actMul, 0.05, 0.95);
      let mustRest = false;
      if (activeStreak >= T.maxStreak) {
        if (T.hardRest) mustRest = true; // 몹: 연속 공격 뒤에는 반드시 쉼 (반격 타이밍)
        else if (level < 2) pActive *= 0.5; // 보스: 계속 몰아치면 한 번은 쉬게
      }
      // 너무 오래 공격이 없으면 조용한 구간이라도 공격 (완전히 무음인 곳은 제외)
      const phraseEndT = p.beatToTime(Math.min(ps + phraseLen, bEnd));
      const idleSince = isFinite(lastEndBeat) ? p.beatToTime(lastEndBeat) : from;
      const audible = Math.max(barE.get(k0) || 0, barE.get(k0 + 1) || 0) >= silentE;
      const forceAct = T.maxIdle && phraseEndT - idleSince > T.maxIdle && audible;
      const active = forceAct || (!mustRest && ((T.climax && sectionStart && level === 2) || rng() < pActive));
      if (!active) { activeStreak = 0; continue; }

      // 후보 박 위치 + 중요도
      const slots = [];
      const pe = Math.min(ps + phraseLen, bEnd + 1e-6);
      for (let b = Math.max(ps, bStart); b < pe; b += 1 / sub) {
        const t = p.beatToTime(b);
        if (t < from - 1e-6 || t > to) continue;
        const lo = band('low', t);
        const mi = band('mid', t);
        const hi = band('high', t);
        const onBeat = Math.abs(b - Math.round(b)) < 1e-6;
        const sal = 1.0 * lo + 0.9 * mi + 0.35 * hi + (onBeat ? 0.15 : 0) + (onBeat && p.isDownbeat(Math.round(b)) ? 0.2 : 0) + rng() * 0.15;
        if (sal < (forceAct ? 0.15 : 0.4)) continue; // 음악이 비어 있는 곳은 건너뜀
        slots.push({ b, t, lo, mi, hi, sal });
      }
      if (!slots.length) { activeStreak = 0; continue; }
      const target = Math.min(T.maxPerPhrase, Math.max(1, Math.round(D.perBar * T.densMul * (phraseLen / bpb) * INTENSITY_MUL[level] * density * (0.85 + rng() * 0.3))));
      slots.sort((a, b) => b.sal - a.sal);
      const picked = [];
      const gapOk = (b) =>
        b >= lastEndBeat + minGap - 1e-6 && !blocked(b, b) && picked.every((q) => Math.abs(q.b - b) >= minGap - 1e-6);
      for (const s of slots) {
        if (picked.length >= target) break;
        if (gapOk(s.b)) picked.push(s);
      }
      if (!picked.length) { activeStreak = 0; continue; }
      picked.sort((a, b) => a.b - b.b);

      // 근거리/원거리 결정 (구간 단위로 통일해서 몬스터가 오락가락하지 않게)
      const lowAvg = picked.reduce((s, q) => s + q.lo, 0) / picked.length;
      const highAvg = picked.reduce((s, q) => s + q.hi, 0) / picked.length;
      let attack;
      if (ratio <= 0) attack = 'ranged';
      else if (ratio >= 1) attack = 'melee';
      else attack = rng() < clamp(ratio + 0.15 * (lowAvg - highAvg), 0.05, 0.95) ? 'melee' : 'ranged';
      // 같은 공격을 이어가는 건 항상 가능 (연속 베기·연속 사격), 공격이 바뀔 때만 이동 시간 확인
      const feasibleAt = (att, s) => att === lastAttack || firstWindup(att, s.b) - lastCommit >= transitionNeed(att);
      if (!feasibleAt(attack, picked[0])) {
        // 1) 앞쪽 노트를 절반까지 비워서 이동(접근/후퇴) 시간을 만든다
        let k = 0;
        while (k < picked.length && k <= picked.length / 2 && !feasibleAt(attack, picked[k])) k++;
        if (k < picked.length && feasibleAt(attack, picked[k])) picked.splice(0, k);
        else {
          // 2) 안 되면 직전 공격을 이어간다 (성향과 너무 다르면 대신 노트를 뺀다)
          const other = attack === 'melee' ? 'ranged' : 'melee';
          const otherOk = other === 'melee' ? ratio >= 0.25 : ratio <= 0.75;
          if (otherOk && feasibleAt(other, picked[0])) attack = other;
          else while (picked.length && !feasibleAt(attack, picked[0])) picked.shift();
        }
      }
      if (!picked.length) { activeStreak = 0; continue; }

      // 노트 종류 결정
      const extras = D.extras * (0.7 + 0.3 * level) * T.extrasMul;
      // 구간당 특수 노트 개수 제한 (단노트가 기본이 되도록)
      const cap = { hold: opts.difficulty >= 4 ? T.holdCap : 1, roll: 1, double: T.hardRest ? 1 : Math.max(1, phraseLen / bpb) };
      const used = { hold: 0, roll: 0, double: 0 };
      let lastType = null;
      let specialUsed = false;
      for (let i = 0; i < picked.length; i++) {
        const s = picked[i];
        const nextB = i + 1 < picked.length ? picked[i + 1].b : pe;
        let type = null;
        let len = 0;
        let reason = '';
        // 장노트: 소리가 길게 유지되는 곳
        if (can('hold') && used.hold < cap.hold) {
          for (const L of [2, 1]) {
            if (s.b + L > pe) continue;
            const e0 = energyAt(s.t);
            if (e0 > 0.2 && activity(s.t + 0.1 * spb, s.t + L * spb) <= actQ && energyAt(s.t + L * spb * 0.9) >= e0 * 0.5 && rng() < extras * 1.5) {
              type = 'hold';
              len = L;
              reason = `지속음 구간 (${L}박)`;
              break;
            }
          }
        }
        // 연타: 타격이 빽빽한 곳 (스네어 롤, 하이햇 16비트 등)
        if (!type && can('roll') && used.roll < cap.roll) {
          for (const L of [2, 1]) {
            if (s.b + L > pe) continue;
            const perBeat = countOn(s.t - 0.03, s.t + L * spb - 0.03) / L;
            if (perBeat >= densQ && rng() < extras * 1.8) {
              type = 'roll';
              len = L;
              reason = `빠른 타격 밀집 (박당 ${perBeat.toFixed(1)}회)`;
              break;
            }
          }
        }
        // 특수: 분위기가 올라가는 구간의 첫 노트
        if (!type && can('special') && D.special && sectionStart && i === 0 && !specialUsed) {
          type = 'special';
          specialUsed = true;
          reason = '구간 시작 (분위기 상승)';
        }
        // 큰 노트: 저음과 중음이 동시에 강한 강세
        if (!type && can('double') && used.double < cap.double && lastType !== 'double' && s.lo + s.mi >= 1.2 && (p.isDownbeat(Math.round(s.b)) || level === 2) && rng() < extras * 2.5) {
          type = 'double';
          reason = '강세 (저음+중음 동시)';
        }
        if (!type) {
          if (can('tap')) {
            type = 'tap';
            // 선택할 때와 같은 가중치로 가장 크게 기여한 소리를 근거로 표시
            const wl = s.lo * 1.0;
            const wm = s.mi * 0.9;
            const wh = s.hi * 0.35;
            reason = wl >= wm && wl >= wh ? '킥·베이스 타격' : wm >= wh ? '스네어·멜로디 타격' : '하이햇·심벌 타격';
          } else {
            // 단노트를 안 쓰는 몬스터: 쓸 수 있는 종류로 대체
            type = can('double') ? 'double' : can('special') ? 'special' : can('hold') ? 'hold' : 'roll';
            len = RP.NOTE_TYPES[type].hasLen ? 1 : 0;
            reason = '대체 노트 (단노트 미사용 몬스터)';
          }
        }
        // 길이 노트는 다음 노트와 겹치지 않게
        if (len) {
          const maxLen = Math.floor((nextB - s.b - Math.min(minGap, 0.5)) * 4) / 4;
          if (maxLen < 0.5) {
            if (can('tap')) { type = 'tap'; len = 0; reason = '킥·베이스 타격'; } else len = 0.5;
          } else len = Math.min(len, maxLen);
        }
        const key = ['L', 'W', 'S'][specialIdx % 3];
        if (type === 'special') specialIdx++;
        if (used[type] != null) used[type]++;
        const n = { type, attack, beat: s.b, len, key, hits: 0, auto: true, reason };
        out.push(n);
        lastType = type;
      }
      const last = out[out.length - 1];
      lastAttack = attack;
      lastDist = attack === 'melee' ? want : seekDist(lastDist);
      lastCommit = commitEnd(p, last);
      lastEndBeat = p.noteEndBeat(last);
      activeStreak++;
    }

    return { kept, generated: out };
  };

  // ---- 패턴 자동 생성 ----
  // 곡 전체에 등급 규칙대로 패턴을 깔아 본 뒤, 짧은 덩어리로 잘라서 자주 나오는 리듬을 패턴으로 만든다.
  function nameMove(notes) {
    const melee = notes.every((n) => n.attack === 'melee');
    const ranged = notes.every((n) => n.attack === 'ranged');
    const types = new Set(notes.map((n) => n.type));
    if (notes.length === 1) {
      const t = notes[0].type;
      const NM = {
        tap: ['베기', '사격'], double: ['내려찍기', '큰 탄'], hold: ['돌진 베기', '빔'], roll: ['난타', '탄막'], special: ['붙잡기', '봉인탄'],
      };
      return NM[t][melee ? 0 : 1];
    }
    if (types.has('special')) return melee ? '필살 콤보' : '특수 연사';
    if (!melee && !ranged) return '베고 쏘기';
    if (types.size === 1 && types.has('tap')) return `${notes.length}연${melee ? '격' : '사'}`;
    if (types.has('roll')) return melee ? '연타 콤보' : '난사 콤보';
    if (types.has('hold')) return melee ? '베고 돌진' : '연사 후 빔';
    if (types.has('double')) return melee ? '연속 강타' : '연사 후 큰 탄';
    return melee ? '콤보' : '연사';
  }

  RP.generateMoves = function (app, opts) {
    const p = app.project;
    const m = p.monster;
    const an = app.analysis;
    if (!an) throw new Error('먼저 음악을 불러와 주세요');
    const T = RP.TIERS[m.tier] || RP.TIERS.elite;
    const bpb = p.grid.beatsPerBar;
    const maxSpan = T.moveBars * bpb;
    const { generated } = RP.generatePattern(app, {
      difficulty: opts.difficulty, density: 1, seed: opts.seed, keepManual: false, from: 0, to: an.duration,
    });
    const notes = generated.slice().sort((a, b) => a.beat - b.beat);
    const endOf = (n) => n.beat + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0);
    const gapLimit = Math.max(2, T.minGap) + 1e-6;

    // 1) 덩어리로 자르기
    const groups = [];
    let cur = [];
    for (const n of notes) {
      if (cur.length) {
        const first = cur[0];
        const last = cur[cur.length - 1];
        const tooLong = endOf(n) - Math.floor(first.beat) > maxSpan || cur.length >= (T.moveNotes || 8);
        const gapBig = n.beat - endOf(last) > gapLimit;
        // 몹은 패턴 하나에 한 종류 공격만. 중간 보스·보스는 근거리→원거리로 이어지는 콤보 허용
        const attackSwitch = T.comboMin < 3 && n.attack !== first.attack;
        if (tooLong || gapBig || attackSwitch) { groups.push(cur); cur = []; }
      }
      cur.push(n);
    }
    if (cur.length) groups.push(cur);

    // 2) 리듬이 같은 덩어리끼리 묶기
    const bySig = new Map();
    for (const g of groups) {
      const origin = Math.floor(g[0].beat + 1e-6);
      const rel = g.map((n) => ({ type: n.type, attack: n.attack, beat: +(n.beat - origin).toFixed(4), len: n.len, key: n.key, hits: 0 }));
      const sig = rel.map((n) => `${n.type}${n.attack[0]}${n.beat}:${n.len}`).join('|');
      let e = bySig.get(sig);
      if (!e) { e = { rel, count: 0, down: 0, bars: [] }; bySig.set(sig, e); }
      e.count++;
      if (p.isDownbeat(origin) && rel[0].beat === 0) e.down++;
      if (e.bars.length < 3) e.bars.push(p.barBeat(origin).bar);
    }
    const cands = [...bySig.values()];
    const maxNotes = T.moveNotes || 8;
    const relEnd = (rel) => Math.max(...rel.map((n) => n.beat + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0)));

    // 2-1) 콤보 등급(중간 보스·보스): 자주 나오는 짧은 리듬 두 개를 이어 붙인 "연계 콤보" 후보도 만든다
    //      (곡에서 바로 붙어 나오지 않아도 보스다운 긴 콤보를 만들 수 있게)
    if (T.comboMin >= 3) {
      const top = cands.slice().sort((a, b) => b.count - a.count).slice(0, 10);
      const extra = [];
      for (const A of top) {
        for (const B of top) {
          if (A.rel.length + B.rel.length < T.comboMin || A.rel.length + B.rel.length > maxNotes) continue;
          const shift = Math.ceil(relEnd(A.rel) + 1 - 1e-6); // A가 끝나고 1박 쉬고 정박에서 B
          if (shift + relEnd(B.rel) > maxSpan) continue;
          const rel = A.rel.concat(B.rel.map((n) => Object.assign({}, n, { beat: n.beat + shift })));
          extra.push({ rel, count: Math.min(A.count, B.count) * 0.7, down: Math.min(A.down, B.down), bars: A.bars.slice(0, 2), chained: true });
        }
      }
      cands.push(...extra);
    }

    // 3) 자주 나오고 서로 다른 것 위주로 고르기
    //    짧은 기본기(comboMin 미만)는 basicMax개까지만 → 보스는 대부분 콤보
    const want = T.moveCount;
    const chosen = [];
    const kindOf = (e) => (e.rel.every((n) => n.attack === 'melee') ? 'melee' : e.rel.every((n) => n.attack === 'ranged') ? 'ranged' : 'mix');
    const isBasic = (e) => e.rel.length < T.comboMin;
    while (chosen.length < want && cands.length) {
      let best = null;
      let bestScore = -1;
      const basics = chosen.filter(isBasic).length;
      for (const e of cands) {
        if (chosen.includes(e)) continue;
        if (isBasic(e) && basics >= T.basicMax) continue;
        let s = e.count * (1 + 0.25 * (e.rel.length - 1));
        if (T.comboMin >= 3 && !isBasic(e)) s *= 1.5;
        for (const c of chosen) {
          if (c.rel.length === e.rel.length) s *= 0.6;
          if (kindOf(c) === kindOf(e)) s *= 0.8;
        }
        // 섞어서 쓰는 몬스터: 근거리·원거리 패턴이 하나씩은 있게
        if (m.style === 'mixed') {
          const hasMelee = chosen.some((c) => kindOf(c) !== 'ranged');
          const hasRanged = chosen.some((c) => kindOf(c) !== 'melee');
          if (!hasMelee && kindOf(e) !== 'ranged') s *= 3;
          if (!hasRanged && kindOf(e) !== 'melee') s *= 3;
          if (T.comboMin >= 3 && kindOf(e) === 'mix' && !chosen.some((c) => kindOf(c) === 'mix')) s *= 2;
        }
        if (s > bestScore) { bestScore = s; best = e; }
      }
      if (!best) break;
      chosen.push(best);
    }
    // 섞어서 쓰는 보스급인데 근거리→원거리 콤보가 없으면 가장 긴 콤보 끝을 원거리로 바꿔서 만든다
    if (m.style === 'mixed' && T.comboMin >= 3 && !chosen.some((c) => kindOf(c) === 'mix')) {
      const c = chosen.filter((e) => e.rel.length >= 3 && kindOf(e) === 'melee').sort((a, b) => b.rel.length - a.rel.length)[0];
      if (c) {
        c.rel = c.rel.map((n, i) => (i >= c.rel.length - Math.ceil(c.rel.length / 3) ? Object.assign({}, n, { attack: 'ranged' }) : n));
        c.mixed = true;
      }
    }

    // 4) 패턴으로 만들기
    const total = chosen.reduce((s, e) => s + e.count, 0) || 1;
    const names = new Map();
    let moves = chosen.map((e) => {
      const notesM = e.rel.map((n) => p.normalizeNote(Object.assign({ id: p.newNoteId() }, n)));
      const len = RP.moveLength({ notes: notesM });
      let name = nameMove(notesM);
      const k = (names.get(name) || 0) + 1;
      names.set(name, k);
      if (k > 1) name += ` ${k}`;
      return RP.normalizeMove({
        name,
        notes: notesM,
        align: e.down / e.count >= 0.6 ? 'bar' : 'beat',
        cooldownBeats: Math.max(2, Math.min(16, Math.round(len + notesM.length * 1.5))),
        weight: +Math.max(0.5, Math.min(3, (e.count / total) * want)).toFixed(2),
        minPhase: 1,
        auto: true,
        reason: e.chained
          ? `곡에서 자주 나오는 리듬 두 개를 이은 연계 콤보 (예: ${e.bars.join(', ')}마디)`
          : `곡에서 ${e.count}번 나오는 리듬 (예: ${e.bars.join(', ')}마디)${e.mixed ? ' · 끝을 원거리로 바꾼 베고 쏘기' : ''}`,
      });
    });

    // 5) 페이즈: 단순한 패턴은 1페이즈부터, 복잡한 패턴은 뒤 페이즈에서 등장
    if (T.phases > 1 && moves.length >= 3) {
      const cx = (mv) => mv.notes.length + mv.notes.filter((n) => n.type !== 'tap').length * 0.8 + RP.moveLength(mv) * 0.2;
      const sorted = moves.slice().sort((a, b) => cx(a) - cx(b));
      sorted.forEach((mv, i) => { mv.minPhase = Math.min(T.phases, 1 + Math.floor((i * T.phases) / sorted.length)); });
    }
    // 6) 거리 구간·상황 세트 채우기 (돌진·도약·급강하, 대공·발판·등 뒤·막힌 직후·발악)
    const rhythmCount = moves.length;
    moves = RP.completeMoveSets(app, moves);
    return { moves, groups: groups.length, candidates: cands.length, rhythm: rhythmCount, added: moves.length - rhythmCount };
  };

  // ---- 거리·상황 세트 채우기 ----
  // 곡 리듬에서 뽑은 패턴은 대부분 '붙어서 제자리 공격'이다. 몬스터 크기·이동 방식·공격 방식에 맞춰
  //  1) 거리 구간(근접/중거리/원거리)마다 쓸 패턴이 있게 하고 (멀리 있으면 돌진·도약·급강하로 붙음)
  //  2) 상황 패턴을 더한다: 플레이어 공중 · 발판 위 · 등 뒤 · 다가옴/도망감 · 막힌 직후 · 체력 30%↓
  // 따라붙는 타격은 리듬 패턴의 뒷부분을 그대로 빌려서 곡의 박자감을 유지한다.
  // 이미 있는 패턴(같은 상황, 같은 역할)은 다시 만들지 않는다. replaceSets=true면 예전에 채운 패턴을 지우고 다시 만든다.
  RP.completeMoveSets = function (app, moves, opts) {
    opts = opts || {};
    const p = app.project;
    const m = p.monster;
    const T = RP.TIERS[m.tier] || RP.TIERS.elite;
    const tierIx = Math.max(0, RP.TIER_ORDER.indexOf(m.tier)); // 0 일반 몹 ~ 3 보스
    const size = RP.SIZES[m.size] ? m.size : 'medium';
    const flying = m.locomotion === 'flying';
    const canMelee = m.style !== 'ranged';
    const canRanged = m.style !== 'melee';
    const allowed = new Set((m.allowedTypes && m.allowedTypes.length ? m.allowedTypes : T.types));
    const ty = (t, fb) => (allowed.has(t) ? t : allowed.has(fb) ? fb : 'tap');
    const half = T.maxSub >= 2;
    const ALL = RP.BAND_ORDER.slice();
    if (opts.replaceSets) moves = moves.filter((mv) => mv.gen !== 'set');
    for (const mv of moves) {
      mv.when = mv.when || [];
      if (!mv.auto) continue;
      // 리듬 패턴: 비행 몬스터의 근접 첫 타는 급강하로 (떠 있어서 제자리로는 안 닿음), 거리 구간 기본값
      const f = mv.notes[0];
      if (flying && f.attack === 'melee' && (!f.motion || f.motion === 'none')) f.motion = 'dive';
      if (!mv.gen) mv.bands = RP.defaultBands(mv, m);
      if (flying && f.motion === 'dive' && !mv.gen) mv.bands = mv.notes.length > 2 ? ['close', 'mid'] : ALL;
    }
    const added = [];
    const pool = () => moves.concat(added);
    const has = (pred) => pool().some(pred);
    const hasWhen = (k) => has((mv) => (mv.when || []).includes(k));
    const N = (type, attack, beat, ex) => Object.assign({ type, attack, beat, len: RP.NOTE_TYPES[type].hasLen ? 1 : 0, key: 'L', hits: 0, motion: 'none', jumpable: false }, ex);
    const isMelee = (mv) => mv.notes.every((n) => n.attack === 'melee');
    // 자주 쓰는 근접 리듬의 뒷부분 (첫 타 뒤 maxN개) — 첫 타 기준 박 위치 그대로
    const tail = (maxN) => {
      if (maxN <= 0) return [];
      const src = moves.filter((mv) => isMelee(mv) && !mv.gen && mv.notes.length >= 2).sort((a, b) => b.weight - a.weight || a.notes.length - b.notes.length)[0];
      if (!src) return [];
      const b0 = src.notes[0].beat;
      return src.notes.slice(1, maxN + 1).map((n) => Object.assign({}, n, { id: undefined, beat: +(n.beat - b0).toFixed(4), motion: 'none' }));
    };
    const follow = tierIx === 0 ? [] : tail(tierIx >= 2 ? 2 : 1);
    const add = (name, notes, o, reason) => {
      if (has((mv) => mv.name === name)) return;
      added.push(Object.assign({ name, notes, align: 'beat', cooldownBeats: 4, weight: 1, minPhase: 1, auto: true, gen: 'set', reason }, o));
    };
    const gapMotion = flying ? 'dive' : size === 'small' ? 'leap' : 'dash';

    // ── 1) 거리 구간 채우기 ──
    if (canMelee) {
      const closerOf = (b) => has((mv) => !(mv.when || []).length && mv.bands.includes(b) && mv.notes[0].attack === 'melee' && ['dash', 'leap', 'dive'].includes(mv.notes[0].motion));
      if (!closerOf('mid') || (m.style === 'melee' && !closerOf('far'))) {
        if (flying) {
          add('급강하 덮치기', [N(ty('double'), 'melee', 0, { motion: 'dive' })].concat(follow), { bands: ['mid', 'far'], cooldownBeats: 3 }, '비행: 멀리 있으면 내리꽂아 붙고 다시 떠오름');
        } else if (size === 'small') {
          add('뛰어들기', [N('tap', 'melee', 0, { motion: 'leap' })].concat(follow), { bands: ['mid', 'far'], cooldownBeats: 3 }, '소형: 멀리서 도약해 덮침 (발판 위도 닿음)');
        } else if (size === 'large') {
          add('몸통 돌진', [N(ty('double'), 'melee', 0, { motion: 'dash', jumpable: true })].concat(follow), { bands: ['mid', 'far'], align: 'bar', cooldownBeats: 5 }, '대형: 땅을 울리며 돌진 — 점프로 넘으면 등 뒤를 잡음');
        } else {
          add('돌진 베기', [N('tap', 'melee', 0, { motion: 'dash', jumpable: true })].concat(follow), { bands: tierIx === 0 ? ['mid', 'far'] : ['mid'], cooldownBeats: 4 }, '중거리에서 돌진해 붙음 — 점프로 넘을 수 있음');
          if (tierIx >= 1) add('도약 내려베기', [N(ty('double'), 'melee', 0, { motion: 'leap' })].concat(follow), { bands: ['far'], cooldownBeats: 6 }, '원거리에서 크게 뛰어 내려찍음');
        }
      }
    }
    if (canRanged) {
      if (!has((mv) => !(mv.when || []).length && mv.bands.includes('far') && mv.notes[0].attack === 'ranged')) {
        add(size === 'large' ? '충격파' : '견제 사격', [N('tap', 'ranged', 0, { jumpable: size === 'large' })], { bands: ['mid', 'far'], weight: 1.5, cooldownBeats: 3 }, '멀리 있을 때 견제');
      }
      if (size === 'large' && tierIx >= 1 && !has((mv) => mv.notes.some((n) => n.attack === 'ranged' && n.jumpable))) {
        add('충격파', [N('tap', 'ranged', 0, { jumpable: true }), N('tap', 'ranged', 1, { jumpable: true })], { bands: ['mid', 'far'], cooldownBeats: 5 }, '대형: 땅을 타고 오는 충격파 — 점프로 피함');
      }
    }
    if (!canMelee && !has((mv) => mv.notes[0].motion === 'back')) {
      add('밀쳐내고 빠지기', [N('tap', 'melee', 0, { motion: 'back' })], { bands: ['close'], weight: 1.5, cooldownBeats: 4 }, '원거리형: 붙으면 차고 물러나 거리를 벌림');
    }

    // ── 2) 상황 패턴 ──
    // 플레이어 공중 / 발판 위
    if (flying && canMelee) {
      if (!hasWhen('air') || !hasWhen('above')) add('공중 요격', [N(ty('double'), 'melee', 0, { motion: 'dive' })], { bands: ALL, when: ['air', 'above'], cooldownBeats: 4 }, '점프하거나 발판에 올라가도 급강하로 덮침');
    } else if (canMelee) {
      if (!hasWhen('air')) add('올려베기', [N(ty('special'), 'melee', 0, { key: 'W' })].concat(tierIx >= 2 ? follow.slice(0, 1).map((n) => Object.assign({}, n, { beat: n.beat + 1 })) : []), { bands: ['close', 'mid'], when: ['air'], cooldownBeats: 4 }, '점프로 넘어오려 할 때 위로 베기 (상단 W)');
      if (!hasWhen('above')) {
        if (size === 'large') add('뛰어올라 내려찍기', [N(ty('double'), 'melee', 0, { motion: 'leap' })].concat(follow.slice(0, 1)), { bands: ALL, when: ['above'], cooldownBeats: 4 }, '대형: 발판 위로 뛰어올라 내려찍음');
        else add('발판 덮치기', [N(size === 'small' ? 'tap' : ty('double'), 'melee', 0, { motion: 'leap' })], { bands: ALL, when: ['above'], cooldownBeats: 3 }, '발판 위 플레이어에게 도약');
      }
    } else if (!hasWhen('air') || !hasWhen('above')) {
      add('대공 사격', [N('tap', 'ranged', 0), N('tap', 'ranged', half ? 0.5 : 1)], { bands: ALL, when: ['air', 'above'], align: half ? 'half' : 'beat', cooldownBeats: 4 }, '점프·발판 위 플레이어를 노려 쏨');
    }
    if (tierIx >= 1) {
      // 등 뒤: 반 박 기습 (일반 몹은 정박만이라 제외)
      if (canMelee && !hasWhen('behind')) add('배후 기습', [N('tap', 'melee', half ? 0.5 : 0)].concat(tierIx >= 2 ? [N(ty('double'), 'melee', half ? 1 : 1)] : []), { bands: ['close'], when: ['behind'], align: half ? 'half' : 'beat', cooldownBeats: 4 }, '플레이어가 등을 보이면 빠르게 기습');
      // 막힌 직후: 치고 빠지기 (+ 원거리 견제 또는 재돌진)
      if (canMelee && !hasWhen('parried')) {
        const after = canRanged ? [N('tap', 'ranged', 1.5)] : tierIx >= 2 && !flying ? [N('tap', 'melee', 1.5, { motion: gapMotion, jumpable: gapMotion === 'dash' })] : [];
        add('물러나기', [N('tap', 'melee', 0, { motion: 'back' })].concat(after), { bands: ['close'], when: ['parried'], cooldownBeats: 5 }, '콤보가 막히면 빠졌다가 ' + (after.length ? '다시 공격' : '자세를 다시 잡음'));
      }
      // 다가옴: 원거리형은 땅 파동(점프로 피함), 근접형은 하단 휩쓸기(점프로 피함)
      if (!hasWhen('approach')) {
        if (canRanged && !canMelee) add('땅 파동', [N('tap', 'ranged', 0, { jumpable: true }), N('tap', 'ranged', 1, { jumpable: true })], { bands: ['mid', 'far'], when: ['approach'], cooldownBeats: 6 }, '다가오면 땅을 타는 파동 — 점프로 넘어야 함');
        else if (canMelee && !flying) add('하단 휩쓸기', [N(ty('special'), 'melee', 0, { key: 'S', jumpable: true })], { bands: ['close'], when: ['approach'], cooldownBeats: 5 }, '다가오면 발밑을 휩쓺 — 점프로 피하거나 S+패링');
      }
    }
    if (tierIx >= 2) {
      // 도망감: 추격
      if (canMelee && !hasWhen('retreat')) add('추격', [N('tap', 'melee', 0, { motion: gapMotion, jumpable: gapMotion === 'dash' })].concat(follow), { bands: ['mid', 'far'], when: ['retreat'], cooldownBeats: 5 }, '도망치면 ' + RP.MOTIONS[gapMotion].label + '으로 따라붙음');
      // 체력 30%↓: 발악 — 가장 긴 콤보 + 마무리 연속 공격
      if (!hasWhen('lowHp')) {
        const base = pool().filter((mv) => !(mv.when || []).length).sort((a, b) => b.notes.length - a.notes.length)[0];
        if (base) {
          const notes = base.notes.map((n) => Object.assign({}, n, { id: undefined }));
          const end = Math.ceil(RP.moveLength({ notes }) + 1 - 1e-6);
          const atk = notes[notes.length - 1].attack;
          notes.push(allowed.has('roll') ? N('roll', atk, end, { len: 1 }) : N(ty('double'), atk, end));
          const bands = isMelee(base) && !['dash', 'leap', 'dive'].includes(notes[0].motion) ? ['close', 'mid'] : ALL;
          if (bands.includes('mid') && notes[0].attack === 'melee' && notes[0].motion === 'none') notes[0].motion = gapMotion;
          add('발악 ' + base.name, notes, { bands, when: tierIx >= 3 ? ['lowHp', 'cornered'] : ['lowHp'], align: 'bar', cooldownBeats: 10, weight: 1.5 }, '체력이 30% 아래로 떨어지면 몰아치는 마지막 콤보');
        }
      }
    }

    const out = added.map((mv) => {
      mv.notes = mv.notes.map((n) => p.normalizeNote(Object.assign({}, n, { id: p.newNoteId() })));
      return RP.normalizeMove(mv);
    });
    return moves.concat(out);
  };

  // 지금 몬스터의 패턴은 그대로 두고, 빠진 거리 구간·상황 패턴만 채운다 (직접 만든 패턴에도 사용 가능)
  RP.completeMoveSetsAndApply = function (app, opts) {
    const p = app.project;
    const before = p.snapshotNotes();
    const n0 = p.monster.moves.length;
    p.monster.moves = RP.completeMoveSets(app, p.monster.moves, opts);
    p.assignMoveNoteIds();
    p.pushUndo(before);
    p.changed('moves');
    return { added: p.monster.moves.length - n0 };
  };

  RP.generateMovesAndApply = function (app, opts) {
    const p = app.project;
    const before = p.snapshotNotes();
    const r = RP.generateMoves(app, opts);
    if (!r.moves.length) throw new Error('이 곡에서는 패턴으로 쓸 리듬을 찾지 못했어요');
    const kept = opts.keepManual ? p.monster.moves.filter((mv) => !mv.auto) : [];
    p.monster.moves = kept.concat(r.moves);
    p.assignMoveNoteIds();
    p.pushUndo(before);
    p.changed('moves');
    return Object.assign(r, { kept: kept.length });
  };

  // 몬스터 동작을 처음부터 끝까지 시뮬레이션해서 소화할 수 없는 노트를 찾는다
  RP.validatePattern = function (app) {
    const proxy = { project: app.project, player: { rate: 1, sfx() {} }, keys: {}, auto: true };
    if (!RP._valGame) RP._valGame = new RP.Game(document.createElement('canvas'), proxy);
    const g = RP._valGame;
    g.app = proxy;
    g.schedVersion = -1;
    g.reset(0, true);
    const dt = 1 / 60;
    const end = Math.max(app.player.duration, ...app.project.notes.map((n) => app.project.beatToTime(app.project.noteEndBeat(n)) + 0.5), 0);
    for (let now = 0; now < end; now += dt) g.update(dt, now);
    return { speedWarn: g.stats.speedWarn, rangeWarn: g.stats.rangeWarn, ids: new Set(g.warnIds), warnInfo: new Map(g.warnInfo) };
  };

  // 생성 → 검증 → 걸린 노트 제거를 반복
  RP.generateAndApply = function (app, opts) {
    const p = app.project;
    const before = p.snapshotNotes();
    const { kept, generated } = RP.generatePattern(app, opts);
    p.notes = kept.slice();
    for (const n of generated) {
      n.id = p.nextId++;
      p.notes.push(p.normalizeNote(n));
    }
    p.sortNotes();
    p.version++;
    const genIds = new Set(generated.map((n) => n.id));
    let removed = 0;
    for (let iter = 0; iter < 5; iter++) {
      const v = RP.validatePattern(app);
      const bad = [...v.ids].filter((id) => genIds.has(id));
      if (!bad.length) break;
      p.notes = p.notes.filter((n) => !bad.includes(n.id));
      p.version++;
      removed += bad.length;
    }
    p.pushUndo(before);
    p.changed('notes');
    const made = p.notes.filter((n) => genIds.has(n.id));
    const byType = {};
    for (const n of made) byType[n.type] = (byType[n.type] || 0) + 1;
    return {
      count: made.length,
      removed,
      byType,
      melee: made.filter((n) => n.attack === 'melee').length,
      ranged: made.filter((n) => n.attack === 'ranged').length,
    };
  };
})();
