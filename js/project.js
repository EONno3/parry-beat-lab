// 프로젝트 데이터: 박자 그리드, 노트, 몬스터(스탯·패턴), 판정 설정 + 되돌리기 + 내보내기
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  // 타격 종류 (패턴 안의 공격 한 번). 내부 키(tap 등)는 저장 파일 호환용이라 그대로 둔다
  RP.NOTE_TYPES = {
    tap: { label: '일반 공격', short: '일반', key: '1', color: '#4fc3f7', hasLen: false, desc: '타격 순간에 패링 1번' },
    hold: { label: '지속 공격', short: '지속', key: '2', color: '#69db7c', hasLen: true, desc: '패링 키를 누른 채 끝까지 버티기 (빔·밀어붙이기)' },
    double: { label: '강공격', short: '강', key: '3', color: '#ffa94d', hasLen: false, desc: '무거운 한 방 — 패링 키 2번 빠르게' },
    roll: { label: '연속 공격', short: '연속', key: '4', color: '#ff6b6b', hasLen: true, desc: '난무·탄막 — 구간 동안 패링 연타' },
    special: { label: '특수 공격', short: '특수', key: '5', color: '#cc5de8', hasLen: false, desc: '상단(W)·하단(S)·잡기(L) — 그 키와 함께 패링' },
  };
  RP.NOTE_ORDER = ['tap', 'hold', 'double', 'roll', 'special'];
  RP.ATTACKS = { melee: '근접 공격', ranged: '투사체' };
  RP.SPECIAL_KEYS = { L: 'L · 잡기', W: 'W · 상단', S: 'S · 하단' };
  RP.ALIGNS = { beat: '정박', half: '엇박 (반 박)', bar: '마디 첫 박' };
  RP.STYLES = { melee: '근접만', ranged: '투사체만', mixed: '근접·투사체 혼합' };
  RP.STAGES = { field: '필드 (넓은 맵)', arena: '보스 방 (잠긴 방)' };

  // ---- 몬스터 크기: 몸 크기 = 판정·사거리·위로 닿는 높이 ----
  //  half: 몸 반폭(m) · height: 키(m) · reachUp: 제자리 근접 공격이 위로 닿는 높이 (발판 위 플레이어를 칠 수 있나)
  RP.SIZES = {
    small: { label: '소형', half: 0.4, height: 1.1, reachUp: 1.3, desc: '작고 빠름. 발판 위는 못 침 → 도약으로 덮침, 치고 빠지기' },
    medium: { label: '중형', half: 0.65, height: 1.8, reachUp: 1.9, desc: '사람 크기. 발판(2m) 위 플레이어는 제자리로 못 침 → 도약·원거리' },
    large: { label: '대형', half: 1.1, height: 3.0, reachUp: 3.2, desc: '거대함. 낮은 발판(2m) 위도 제자리로 내려침, 높은 발판은 뛰어올라 내려찍기 · 돌진·충격파' },
  };
  RP.LOCOMOTION = { ground: '지상', flying: '비행' };
  RP.FLY_HEIGHT = 2.8; // 비행 몬스터가 떠 있는 높이 (m)

  // ---- 거리 구간: 패턴마다 "이 거리에서 쓸 수 있음"을 정한다 (거리별 패턴 세트) ----
  //  근접: 사거리 + 0.8m 안 · 중거리: farFrom(m) 안 · 원거리: 그 밖
  RP.BANDS = {
    close: { label: '가까이', short: '가', color: '#ff8787' },
    mid: { label: '중간', short: '중', color: '#ffd43b' },
    far: { label: '멀리', short: '멀', color: '#74c0fc' },
  };
  RP.BAND_ORDER = ['close', 'mid', 'far'];
  RP.bandOf = function (m, dist) {
    if (dist <= m.meleeRange + 0.8) return 'close';
    if (dist <= Math.max(m.meleeRange + 2, m.farFrom || 7)) return 'mid';
    return 'far';
  };

  // ---- 상황: 패턴에 상황을 달면 그 상황일 때 우선(×3.5), 아닐 땐 거의 안 씀(×0.25). 비우면 언제나 ----
  RP.SITUATIONS = {
    air: { label: '플레이어 공중', desc: '점프 중 — 대공기·올려베기' },
    above: { label: '플레이어가 위', desc: '발판 위라 제자리 공격이 안 닿음 — 도약·원거리·큰 몸' },
    behind: { label: '등 뒤', desc: '플레이어가 몬스터를 등지고 있음 — 빠른 기습' },
    approach: { label: '다가옴', desc: '플레이어가 다가오는 중 — 맞받아치기' },
    retreat: { label: '도망감', desc: '플레이어가 물러나는 중 — 추격·견제' },
    parried: { label: '막힌 직후', desc: '방금 콤보가 패링됨 — 빠지거나 기습' },
    lowHp: { label: '체력 30%↓', desc: '궁지 — 발악 패턴' },
    cornered: { label: '벽에 몰림', desc: '플레이어가 벽 앞 — 몰아치기' },
  };
  RP.SITUATION_ORDER = ['air', 'above', 'behind', 'approach', 'retreat', 'parried', 'lowHp', 'cornered'];

  // ---- 노트 동작: 타격을 넣으려고 몸이 어떻게 움직이나 (선딜 마지막 beats박 동안 움직여서 타격 박에 도착) ----
  RP.MOTIONS = {
    none: { label: '제자리', beats: 0, maxDist: 0, desc: '그 자리에서 친다 (미리 걸어서 붙음)' },
    dash: { label: '돌진', beats: 0.5, maxDist: 10, desc: '땅을 박차고 돌진해 플레이어 앞에 도착 → 점프로 넘을 수 있음' },
    leap: { label: '도약 덮치기', beats: 1, maxDist: 9, desc: '포물선으로 뛰어올라 플레이어 자리에 내려찍음 (발판 위도 닿음)' },
    dive: { label: '급강하', beats: 0.75, maxDist: 9, desc: '비행 몬스터가 내리꽂고 다시 떠오름' },
    back: { label: '치고 빠지기', beats: 0, maxDist: 0, desc: '제자리에서 친 뒤 3m 뒤로 뛰어 물러남' },
  };
  RP.MOTION_ORDER = ['none', 'dash', 'leap', 'dive', 'back'];
  RP.motionBeats = (n) => (n.attack === 'melee' && RP.MOTIONS[n.motion] ? RP.MOTIONS[n.motion].beats : 0);
  // 패턴의 거리 구간 기본값 (첫 노트로 추정)
  RP.defaultBands = function (mv, m) {
    const f = mv.notes[0];
    if (!f) return ['close'];
    if (f.attack === 'ranged') return m && m.style === 'ranged' ? ['close', 'mid', 'far'] : ['mid', 'far'];
    if (f.motion === 'dash' || f.motion === 'leap' || f.motion === 'dive') return ['mid', 'far'];
    return ['close'];
  };

  // ---- 플레이어 무기 (테스트용) ----
  //  attack: U 기본 공격 · fire: K 보조 사격 · parry: 패링 성공 시 효과
  //  dmg 단위는 몬스터 체력과 같음. 반격 기회 중 근접 ×counterMul, 박에 맞추면 ×beatMul
  RP.WEAPONS = {
    sword: {
      label: '한손검 + 정크젯', short: '검', key: '1',
      desc: '근접·원거리 둘 다. 원거리 공격을 패링하면 투사체가 위로 튕겨 올랐다 떨어지고, 점프로 잡거나 주우면 정크젯 탄약 +1',
      range: 1.5, dmg: 1.6, cooldown: 0.3, windup: 0, gunDmg: 3,
    },
    katana: {
      label: '태도', short: '태도', key: '2',
      desc: '근접만. 패링하면 그 공격을 즉시 되돌려 적에게 피해 (근접·투사체 모두)',
      range: 1.8, dmg: 1.4, cooldown: 0.4, windup: 0.05, reflectDmg: 2.5,
    },
    axe: {
      label: '도끼', short: '도끼', key: '3',
      desc: '근접만, 느리고 강함. 휘두르는 동안 패링 불가. 패링할 때마다 게이지가 차고 단계가 오를수록 공격력 증가 (2단계부터 가드 파괴)',
      range: 1.7, dmg: 2.8, cooldown: 0.9, windup: 0.3, gaugePerLevel: 2, gaugeMul: [1, 1.5, 2.2, 3],
    },
    pistol: {
      label: '권총 + 샷건', short: '권총', key: '4',
      desc: '기본 공격이 약한 원거리 권총. 패링하면 특수 탄이 차고, K로 소모해 근거리 샷건 (가드 파괴)',
      range: 12, dmg: 0.5, cooldown: 0.28, windup: 0, ranged: true, parryReach: 1.2, chargeMax: 3, shotgunRange: 3, shotgunDmg: 5,
    },
  };
  RP.WEAPON_ORDER = ['sword', 'katana', 'axe', 'pistol'];
  RP.COUNTER_MUL = 2; // 반격 기회 중 근접 공격 배수
  RP.BEAT_MUL = 1.25; // 박에 맞춘 공격 배수

  // 몬스터 등급
  //  [고정 채보 자동 생성용]
  //  maxSub: 쓸 수 있는 가장 잘게 쪼갠 박 (1=정박, 2=1/2박, 4=1/4박) — 난이도보다 우선
  //  minGap: 노트 사이 최소 간격(박) · densMul/actMul: 공격량·공격 구간 비율 배수
  //  maxStreak: 연속 공격 구간(2마디 단위) 수 — hardRest면 그 뒤 반드시 쉼
  //  maxPerPhrase: 2마디당 최대 노트 수 · climax: 고조 구간 시작에서 반드시 공격
  //  maxIdle: 이 시간(초) 넘게 공격이 없으면 조용한 구간이라도 공격 (완전히 무음인 곳은 제외)
  //  [AI 전투용]
  //  hp: 기본 체력 · restBeats: 패턴 하나를 끝내고 다음 패턴까지 쉬는 박 [최소, 최대]
  //  moveCount/moveBars/moveNotes: 자동 생성할 패턴 수, 패턴 하나의 최대 길이(마디)·최대 노트 수 · phases: 페이즈 수
  //  comboMin/basicMax: 콤보 패턴의 최소 노트 수, 그보다 짧은 기본기는 최대 몇 개까지
  //  chain[페이즈]: 패턴이 끝나자마자 다음 패턴으로 이어갈 확률 · restMul[페이즈]: 쉬는 시간 배수 (뒤 페이즈일수록 몰아침)
  //  stage: 테스트 기본 무대 (field = 넓은 맵 탐색, arena = 잠긴 보스 방)
  //  [전투 대응]
  //  guard: 공격하지 않을 때 플레이어 공격을 막을 확률 (반격 기회 중 공격·가드 파괴 공격은 못 막음)
  //  punish: 플레이어가 휘두르거나 쏘는 빈틈에 바로 빠른 패턴으로 끼어들 확률
  //  dashMul: 멀리서 붙을 때 이동 속도 배수 (돌진) · flank: 여러 마리일 때 뒤로 돌아가 협공할 확률
  RP.TIERS = {
    mob: {
      label: '일반 몹', desc: '패턴 3~4개. 짧게 치고 잠깐 쉼. 정박 위주, 가드 없음',
      maxSub: 1, minGap: 2, densMul: 0.45, actMul: 0.8, maxStreak: 1, hardRest: true, maxPerPhrase: 2, maxIdle: 12,
      extrasMul: 0.3, climax: false, holdCap: 1, types: ['tap', 'double', 'hold'],
      hp: 10, restBeats: [1, 2], moveCount: 4, moveBars: 1, moveNotes: 2, phases: 1,
      comboMin: 1, basicMax: 9, chain: [0.05], restMul: [1], stage: 'field',
      guard: 0, punish: 0.25, dashMul: 1.6, flank: 0.3, guardAdv: 0.3, dodge: 0.15, bait: 0,
    },
    elite: {
      label: '정예 몹', desc: '패턴 5개, 1/2박 콤보. 가드하고 빈틈을 노림',
      maxSub: 2, minGap: 1, densMul: 0.65, actMul: 0.9, maxStreak: 2, hardRest: true, maxPerPhrase: 4, maxIdle: 10,
      extrasMul: 0.8, climax: false, holdCap: 1, types: ['tap', 'double', 'hold', 'roll', 'special'],
      hp: 30, restBeats: [0.5, 1.5], moveCount: 5, moveBars: 2, moveNotes: 4, phases: 1,
      comboMin: 1, basicMax: 9, chain: [0.2], restMul: [1], stage: 'field',
      guard: 0.35, punish: 0.5, dashMul: 2, flank: 0.5, guardAdv: 0.55, dodge: 0.3, bait: 0.2,
    },
    midboss: {
      label: '중간 보스', desc: '패턴 7개, 콤보 위주. 체력이 줄면 2페이즈',
      maxSub: 4, minGap: 0, densMul: 0.8, actMul: 0.95, maxStreak: 3, hardRest: false, maxPerPhrase: 7, maxIdle: 9,
      extrasMul: 0.9, climax: true, holdCap: 1, types: ['tap', 'hold', 'double', 'roll', 'special'],
      hp: 140, restBeats: [0.25, 1], moveCount: 7, moveBars: 2, moveNotes: 6, phases: 2,
      comboMin: 3, basicMax: 3, chain: [0.35, 0.6], restMul: [1, 0.6], stage: 'arena',
      guard: 0.55, punish: 0.7, dashMul: 2.3, flank: 0.6, guardAdv: 0.7, dodge: 0.35, bait: 0.3,
    },
    boss: {
      label: '보스', desc: '패턴 9개, 3페이즈. 긴 콤보·연계, 쉬는 틈이 거의 없음',
      maxSub: 4, minGap: 0, densMul: 1, actMul: 1, maxStreak: 3, hardRest: false, maxPerPhrase: 99, maxIdle: 8,
      extrasMul: 1, climax: true, holdCap: 2, types: ['tap', 'hold', 'double', 'roll', 'special'],
      hp: 220, restBeats: [0.25, 1], moveCount: 9, moveBars: 4, moveNotes: 8, phases: 3,
      comboMin: 3, basicMax: 3, chain: [0.4, 0.6, 0.8], restMul: [1, 0.7, 0.45], stage: 'arena',
      guard: 0.7, punish: 0.85, dashMul: 2.6, flank: 0.7, guardAdv: 0.8, dodge: 0.45, bait: 0.35,
    },
  };
  RP.TIER_ORDER = ['mob', 'elite', 'midboss', 'boss'];

  // ---- 패턴 (몬스터가 AI로 골라 쓰는 짧은 패턴) ----
  // notes[].beat 는 패턴 시작점(정렬된 박) 기준 박 위치
  let moveSeq = 1;
  RP.newMoveId = () => 'mv' + Date.now().toString(36) + (moveSeq++).toString(36);

  RP.normalizeMove = function (mv) {
    mv.id = mv.id || RP.newMoveId();
    mv.name = mv.name || '패턴';
    mv.notes = (mv.notes || []).map((n) => normalizeNote(n));
    mv.notes.sort((a, b) => a.beat - b.beat);
    if (!RP.ALIGNS[mv.align]) mv.align = 'beat';
    if (!(mv.cooldownBeats >= 0)) mv.cooldownBeats = 4;
    if (!(mv.weight > 0)) mv.weight = 1;
    if (!(mv.minPhase >= 1)) mv.minPhase = 1;
    if (!Array.isArray(mv.bands) || !mv.bands.length) mv.bands = RP.defaultBands(mv);
    mv.bands = RP.BAND_ORDER.filter((b) => mv.bands.includes(b));
    if (!mv.bands.length) mv.bands = ['close'];
    mv.when = Array.isArray(mv.when) ? RP.SITUATION_ORDER.filter((k) => mv.when.includes(k)) : [];
    return mv;
  };
  RP.moveLength = function (mv) {
    let e = 0;
    for (const n of mv.notes) e = Math.max(e, n.beat + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0));
    return e;
  };

  // 프리셋용 짧은 표기: '타입 공격 박 [길이|특수키]'  타입 t/h/d/r/s, 공격 m/r
  const TYPE_CODE = { t: 'tap', h: 'hold', d: 'double', r: 'roll', s: 'special' };
  //  추가 표기: '@dash' '@leap' '@dive' '@back' = 노트 동작, '!j' = 점프로 피할 수 있는 하단 공격
  function mv(name, notes, opts) {
    const list = notes.map((s) => {
      const parts = s.split(' ');
      const flags = parts.filter((x) => x[0] === '@' || x[0] === '!');
      const [t, a, b, x] = parts.filter((x) => x[0] !== '@' && x[0] !== '!');
      const n = { type: TYPE_CODE[t], attack: a === 'r' ? 'ranged' : 'melee', beat: +b, len: 0, key: 'L', hits: 0, motion: 'none', jumpable: false };
      if (n.type === 'special') n.key = x || 'L';
      else if (x) n.len = +x;
      for (const f of flags) {
        if (f[0] === '@') n.motion = f.slice(1);
        if (f === '!j') n.jumpable = true;
      }
      if (n.motion === 'dash') n.jumpable = true;
      return n;
    });
    return Object.assign({ name, notes: list, align: 'beat', cooldownBeats: 4, weight: 1, minPhase: 1 }, opts);
  }
  RP.mvShort = mv;

  RP.defaultMonster = function () {
    return {
      name: '테스트 몬스터',
      style: 'melee', // 공격 방식: melee 근거리만 / ranged 원거리만 / mixed 섞어서
      size: 'medium', // 몸 크기: small / medium / large (RP.SIZES)
      locomotion: 'ground', // 이동: ground 지상 / flying 비행
      farFrom: 7, // 이 거리(m)부터 '원거리' 구간 (그 안은 중거리)
      moveSpeed: 3.5,
      meleeRange: 1.8,
      meleeWindupBeats: 1,
      castBeats: 0.5,
      travelMode: 'distance', // 'distance' = 거리에 따라 비행 박 수를 바꿔 항상 박에 맞게 / 'fixed' = 항상 travelBeats
      travelBeats: 1,
      preferredMin: 5,
      preferredMax: 7,
      attackRange: 12, // 원거리 공격을 시작하는 최대 거리 (m)
      aggroRange: 10, // 플레이어를 알아채는 거리 (m) — 필드에서만
      projSpeedMin: 5,
      projSpeedMax: 18,
      tracking: 0.5,
      approachBeats: 2,
      tier: 'elite', // 몬스터 등급 (RP.TIERS)
      hp: 12,
      phaseHp: [100, 60, 30], // 페이즈 시작 체력(%) — 중간 보스는 2개, 보스는 3개까지 사용
      // 자동 생성용 성향
      meleeRatio: 1, // 섞어서일 때 근거리 비율 0~1
      aggression: 0.6, // 공격 빈도 0~1 (낮을수록 쉬는 구간이 많음)
      allowedTypes: ['tap', 'hold', 'double', 'roll', 'special'],
      moves: [
        mv('베기', ['t m 0']),
        mv('2연베기', ['t m 0', 't m 1']),
        mv('내려찍기', ['d m 0'], { align: 'bar', cooldownBeats: 6 }),
      ],
    };
  };

  // 기본 몬스터 프리셋 (스탯은 모두 박 단위라 BPM이 바뀌어도 그대로 쓸 수 있음)
  const BASE = { castBeats: 0.5, travelMode: 'distance', travelBeats: 1, projSpeedMin: 5, projSpeedMax: 16, tracking: 0.5, approachBeats: 2 };
  // 거리 구간 줄임: C = 근접만, M = 중거리, F = 원거리
  const C = ['close'];
  const CM = ['close', 'mid'];
  const MF = ['mid', 'far'];
  const ALL = ['close', 'mid', 'far'];
  RP.MONSTER_PRESETS = [
    Object.assign({}, BASE, {
      name: '일반 몹 · 검사', style: 'melee', size: 'medium', moveSpeed: 4, meleeRange: 1.8, meleeWindupBeats: 1,
      preferredMin: 2, preferredMax: 4, attackRange: 0, aggroRange: 9, farFrom: 6,
      tier: 'mob', hp: 10, meleeRatio: 1, aggression: 0.6, allowedTypes: ['tap', 'double', 'hold', 'special'],
      moves: [
        mv('베기', ['t m 0'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('2연 베기', ['t m 0', 't m 1'], { cooldownBeats: 4, bands: C }),
        mv('엇박 찌르기', ['t m 0.5'], { align: 'half', cooldownBeats: 4, bands: C }),
        mv('돌진 베기', ['t m 0 @dash'], { cooldownBeats: 4, bands: MF }),
        mv('올려베기', ['s m 0 W'], { cooldownBeats: 4, bands: CM, when: ['air'] }),
        mv('뛰어올라 베기', ['t m 0 @leap'], { cooldownBeats: 4, bands: ALL, when: ['above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '일반 몹 · 들쥐 (소형)', style: 'melee', size: 'small', moveSpeed: 5.5, meleeRange: 1.2, meleeWindupBeats: 0.5,
      preferredMin: 1.5, preferredMax: 3, attackRange: 0, aggroRange: 10, farFrom: 5, approachBeats: 1,
      tier: 'mob', hp: 6, meleeRatio: 1, aggression: 0.75, allowedTypes: ['tap', 'roll'],
      moves: [
        mv('물기', ['t m 0'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('연속 물기', ['t m 0', 't m 0.5'], { align: 'half', cooldownBeats: 3, bands: C }),
        mv('뛰어들기', ['t m 0 @leap'], { cooldownBeats: 3, bands: MF }),
        mv('치고 빠지기', ['t m 0 @back'], { cooldownBeats: 4, bands: C, when: ['parried', 'approach'] }),
        mv('발판 덮치기', ['t m 0 @leap'], { cooldownBeats: 3, bands: ALL, when: ['above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '일반 몹 · 궁수', style: 'ranged', size: 'medium', moveSpeed: 3.5, meleeRange: 1.5, meleeWindupBeats: 1,
      preferredMin: 6, preferredMax: 10, attackRange: 15, aggroRange: 14, projSpeedMin: 6, projSpeedMax: 16, tracking: 0.4, farFrom: 7,
      tier: 'mob', hp: 8, meleeRatio: 0, aggression: 0.6, allowedTypes: ['tap', 'double'],
      moves: [
        mv('화살', ['t r 0'], { weight: 2, cooldownBeats: 2, bands: MF }),
        mv('두 발', ['t r 0', 't r 1'], { cooldownBeats: 4, bands: MF }),
        mv('속사', ['t r 0', 't r 0.5'], { align: 'half', cooldownBeats: 6, bands: ['far'] }),
        mv('발로 차고 빠지기', ['t m 0 @back'], { cooldownBeats: 4, bands: C }),
        mv('대공 사격', ['t r 0', 't r 0.5'], { align: 'half', cooldownBeats: 4, bands: ALL, when: ['air', 'above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '정예 몹 · 돌진 짐승', style: 'melee', size: 'medium', moveSpeed: 6, meleeRange: 2.2, meleeWindupBeats: 0.5,
      preferredMin: 2, preferredMax: 4, attackRange: 0, aggroRange: 11, approachBeats: 1, farFrom: 7,
      tier: 'elite', hp: 30, meleeRatio: 1, aggression: 0.7, allowedTypes: ['tap', 'double', 'roll', 'special'],
      moves: [
        mv('할퀴기', ['t m 0', 't m 0.5'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('물어뜯기', ['r m 0 1'], { cooldownBeats: 6, bands: C }),
        mv('3연 할퀴기', ['t m 0', 't m 0.5', 'd m 1.5'], { cooldownBeats: 6, bands: C }),
        mv('꼬리 휩쓸기', ['t m 0 !j', 't m 1'], { cooldownBeats: 5, bands: C, when: ['behind', 'approach'] }),
        mv('몸통박치기', ['d m 0 @dash'], { align: 'bar', cooldownBeats: 4, bands: MF }),
        mv('도약 덮치기', ['d m 0 @leap', 't m 1'], { cooldownBeats: 6, bands: MF }),
        mv('발판 덮치기', ['d m 0 @leap'], { cooldownBeats: 4, bands: ALL, when: ['above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '정예 몹 · 마법사', style: 'ranged', size: 'medium', moveSpeed: 3, meleeRange: 1.5, meleeWindupBeats: 1, castBeats: 1,
      preferredMin: 7, preferredMax: 11, attackRange: 17, aggroRange: 16, projSpeedMin: 4, projSpeedMax: 14, tracking: 0.6, farFrom: 8,
      tier: 'elite', hp: 24, meleeRatio: 0, aggression: 0.65, allowedTypes: ['tap', 'hold', 'roll', 'double'],
      moves: [
        mv('마탄', ['t r 0'], { weight: 2, cooldownBeats: 2, bands: MF }),
        mv('삼연탄', ['t r 0', 't r 1', 't r 2'], { cooldownBeats: 5, bands: ['far'] }),
        mv('빔', ['h r 0 2'], { align: 'bar', cooldownBeats: 8, bands: MF }),
        mv('엇박 유도탄', ['t r 0.5', 't r 1.5'], { align: 'half', cooldownBeats: 5, bands: MF }),
        mv('마탄 난사', ['r r 0 1'], { cooldownBeats: 8, bands: ['far'] }),
        mv('근접 폭발', ['d m 0 @back'], { cooldownBeats: 5, bands: C }),
        mv('대공 마탄', ['t r 0', 't r 0.5'], { align: 'half', cooldownBeats: 4, bands: ALL, when: ['air', 'above'] }),
        mv('땅 파동', ['t r 0 !j', 't r 1 !j'], { cooldownBeats: 6, bands: MF, when: ['approach'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '정예 몹 · 박쥐 (비행·소형)', style: 'mixed', size: 'small', locomotion: 'flying', moveSpeed: 5, meleeRange: 1.3, meleeWindupBeats: 0.5,
      preferredMin: 3, preferredMax: 6, attackRange: 11, aggroRange: 13, projSpeedMin: 6, projSpeedMax: 14, tracking: 0.5, farFrom: 6,
      tier: 'elite', hp: 18, meleeRatio: 0.7, aggression: 0.7, allowedTypes: ['tap', 'double', 'roll'],
      moves: [
        mv('급강하', ['t m 0 @dive'], { weight: 2, cooldownBeats: 2, bands: ALL }),
        mv('급강하 할퀴기', ['t m 0 @dive', 't m 0.5', 't m 1'], { cooldownBeats: 5, bands: CM }),
        mv('초음파', ['t r 0'], { cooldownBeats: 3, bands: MF }),
        mv('초음파 연사', ['t r 0', 't r 0.5', 't r 1'], { align: 'half', cooldownBeats: 6, bands: ['far'] }),
        mv('공중 요격', ['d m 0 @dive'], { cooldownBeats: 4, bands: ALL, when: ['air', 'above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '정예 몹 · 창술사', style: 'mixed', size: 'medium', moveSpeed: 4.5, meleeRange: 2.6, meleeWindupBeats: 1,
      preferredMin: 3, preferredMax: 6, attackRange: 12, aggroRange: 12, farFrom: 7,
      tier: 'elite', hp: 30, meleeRatio: 0.6, aggression: 0.7, allowedTypes: ['tap', 'double', 'hold', 'special'],
      moves: [
        mv('찌르기', ['t m 0', 't m 1'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('하단 휩쓸기', ['s m 0 S !j'], { cooldownBeats: 5, bands: C }),
        mv('창 던지기', ['t r 0'], { weight: 1.5, cooldownBeats: 3, bands: MF }),
        mv('돌진 찌르기', ['h m 0 1 @dash'], { align: 'bar', cooldownBeats: 6, bands: ['mid'] }),
        mv('던지고 돌진', ['t r 0', 't m 2 @dash'], { cooldownBeats: 6, bands: ['far'] }),
        mv('대공 찌르기', ['s m 0 W'], { cooldownBeats: 4, bands: CM, when: ['air'] }),
        mv('뛰어 찌르기', ['d m 0 @leap'], { cooldownBeats: 4, bands: ALL, when: ['above'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '중간 보스 · 망치 거인 (대형)', style: 'mixed', size: 'large', moveSpeed: 3.5, meleeRange: 3, meleeWindupBeats: 1.5, castBeats: 1,
      preferredMin: 3, preferredMax: 6, attackRange: 14, aggroRange: 14, projSpeedMin: 4, projSpeedMax: 14, tracking: 0.3, farFrom: 8,
      tier: 'midboss', hp: 140, meleeRatio: 0.7, aggression: 0.75, allowedTypes: ['tap', 'hold', 'double', 'special'],
      moves: [
        mv('휘두르기', ['t m 0', 't m 1'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('내려찍기', ['d m 0'], { align: 'bar', cooldownBeats: 3, bands: C }),
        mv('3연 휘두르기', ['t m 0', 't m 1', 'd m 2'], { align: 'bar', cooldownBeats: 5, bands: C }),
        mv('발 구르기', ['s m 0 S !j', 't m 1'], { cooldownBeats: 5, bands: C, when: ['approach', 'behind'] }),
        mv('충격파', ['t r 0 !j'], { weight: 1.5, cooldownBeats: 3, bands: MF }),
        mv('돌진', ['d m 0 @dash'], { cooldownBeats: 5, bands: MF }),
        mv('뛰어올라 내려찍기', ['d m 0 @leap', 't m 1'], { cooldownBeats: 4, bands: ALL, when: ['above'] }),
        mv('휘두르고 충격파', ['t m 0', 't m 1', 't r 2 !j', 't r 3 !j'], { cooldownBeats: 6, bands: C }),
        mv('연속 내려찍기', ['d m 0', 't m 1', 't m 1.5', 'd m 2', 's m 3 S !j'], { align: 'bar', minPhase: 2, cooldownBeats: 8, bands: C }),
        mv('대지 진동', ['t r 0 !j', 't r 0.5 !j', 't r 1 !j', 'h r 2 2'], { align: 'bar', minPhase: 2, cooldownBeats: 10, bands: MF }),
        mv('발악 난타', ['d m 0', 'd m 1', 'r m 2 1', 'd m 3.5'], { align: 'bar', cooldownBeats: 10, bands: CM, when: ['lowHp'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '보스 · 기사', style: 'mixed', size: 'medium', moveSpeed: 5, meleeRange: 2.2, meleeWindupBeats: 1,
      preferredMin: 2.5, preferredMax: 5, attackRange: 14, aggroRange: 20, projSpeedMin: 5, projSpeedMax: 18, farFrom: 7,
      tier: 'boss', hp: 220, meleeRatio: 0.7, aggression: 0.85, allowedTypes: ['tap', 'hold', 'double', 'roll', 'special'],
      moves: [
        mv('베기', ['t m 0'], { weight: 2, cooldownBeats: 2, bands: C }),
        mv('엇박 2연 베기', ['t m 0.5', 't m 1'], { align: 'half', cooldownBeats: 3, bands: C }),
        mv('4연격', ['t m 0', 't m 0.5', 't m 1', 'd m 2'], { weight: 1.5, cooldownBeats: 5, bands: C }),
        mv('베고 검기', ['t m 0', 't m 1', 't r 2', 't r 2.5', 'd r 3'], { cooldownBeats: 7, bands: C }),
        mv('검기', ['t r 0'], { weight: 1.2, cooldownBeats: 3, bands: MF }),
        mv('돌진 베기', ['t m 0 @dash', 't m 1', 'd m 2'], { cooldownBeats: 5, bands: ['mid'] }),
        mv('도약 내려베기', ['d m 0 @leap', 't m 1'], { cooldownBeats: 6, bands: ['far'] }),
        mv('올려베기', ['t m 0', 's m 1 W'], { cooldownBeats: 4, bands: CM, when: ['air'] }),
        mv('발판 도약베기', ['d m 0 @leap'], { cooldownBeats: 4, bands: ALL, when: ['above'] }),
        mv('물러나며 검기', ['t m 0 @back', 't r 1.5'], { cooldownBeats: 5, bands: C, when: ['parried'] }),
        mv('배후 일섬', ['t m 0.5', 'd m 1'], { align: 'half', cooldownBeats: 5, bands: C, when: ['behind'] }),
        mv('돌진 난무', ['h m 0 1 @dash', 't m 1.5', 't m 2', 'r m 3 1'], { align: 'bar', minPhase: 2, cooldownBeats: 8, bands: MF }),
        mv('검기 폭풍', ['t r 0', 't r 0.5', 't r 1', 't r 1.5', 'r r 2 2'], { minPhase: 2, cooldownBeats: 10, bands: ['far'] }),
        mv('필살 콤보', ['t m 0', 't m 0.5', 'd m 1', 't m 2', 't m 2.5', 'd r 3', 's m 4 W'], { align: 'bar', minPhase: 3, cooldownBeats: 12, bands: C }),
        mv('발악 검무', ['t m 0 @dash', 't m 0.5', 't m 1', 'd m 1.5', 'r m 2 1', 'd r 3.5'], { align: 'bar', cooldownBeats: 10, bands: CM, when: ['lowHp', 'cornered'] }),
      ],
    }),
    Object.assign({}, BASE, {
      name: '보스 · 검귀 (근접 전용)', style: 'melee', size: 'medium', moveSpeed: 6, meleeRange: 2.4, meleeWindupBeats: 0.75,
      preferredMin: 1.5, preferredMax: 3.5, attackRange: 0, aggroRange: 20, approachBeats: 1, farFrom: 7,
      tier: 'boss', hp: 200, meleeRatio: 1, aggression: 0.9, allowedTypes: ['tap', 'hold', 'double', 'roll', 'special'],
      moves: [
        mv('베기', ['t m 0'], { weight: 2, cooldownBeats: 1, bands: C }),
        mv('2연 베기', ['t m 0', 't m 1'], { weight: 1.5, cooldownBeats: 2, bands: C }),
        mv('엇박 찌르기', ['t m 0.5', 't m 1.5'], { align: 'half', cooldownBeats: 3, bands: C }),
        mv('하단 베기', ['t m 0', 's m 1 S !j'], { cooldownBeats: 4, bands: C }),
        mv('5연격', ['t m 0', 't m 0.5', 't m 1', 't m 1.5', 'd m 2'], { cooldownBeats: 5, bands: C }),
        mv('순보 베기', ['t m 0 @dash', 't m 0.5', 't m 1'], { cooldownBeats: 4, bands: ['mid'] }),
        mv('돌진 베기', ['h m 0 1 @dash', 'd m 2'], { align: 'bar', cooldownBeats: 5, bands: MF }),
        mv('도약 베기', ['d m 0 @leap', 't m 1', 't m 1.5'], { cooldownBeats: 5, bands: ['far'] }),
        mv('올려베기', ['s m 0 W', 't m 1'], { cooldownBeats: 4, bands: CM, when: ['air'] }),
        mv('발판 도약베기', ['d m 0 @leap'], { cooldownBeats: 3, bands: ALL, when: ['above'] }),
        mv('배후 기습', ['t m 0.5'], { align: 'half', cooldownBeats: 4, bands: C, when: ['behind'] }),
        mv('되받아 베기', ['t m 0 @back', 't m 1.5 @dash'], { cooldownBeats: 5, bands: C, when: ['parried'] }),
        mv('회전 베기', ['r m 0 2', 'd m 3'], { align: 'bar', minPhase: 2, cooldownBeats: 7, bands: C }),
        mv('잡기 연계', ['s m 0 L', 't m 1', 't m 1.5', 'd m 2'], { minPhase: 2, cooldownBeats: 8, bands: C }),
        mv('귀신 난무', ['t m 0', 't m 0.5', 't m 0.75', 't m 1', 'd m 1.5', 'r m 2 1', 's m 3.5 S !j'], { align: 'bar', minPhase: 3, cooldownBeats: 10, bands: C }),
        mv('발악 순보', ['t m 0 @dash', 't m 0.5 ', 't m 1 @dash', 'd m 1.5'], { align: 'bar', cooldownBeats: 8, bands: ALL, when: ['lowHp', 'retreat'] }),
      ],
    }),
  ];

  RP.defaultSettings = function () {
    return {
      perfectMs: 45, goodMs: 100, inputOffsetMs: 0, snap: 2, laneHud: true, debug: false,
      genDifficulty: 2, genDensity: 1, genSeed: 1, genKeepManual: true, genKeepMoves: false, genRange: 'all',
      mode: 'ai', // 'ai' = AI 전투 (패턴) / 'chart' = 고정 채보 (보스 연출)
      spawn: ['cur'], // AI 전투 테스트에 나오는 몬스터 ('cur' = 편집 중인 몬스터, 'b:2' = 기본 프리셋 등)
      spawnX: [20, 32, 44], // 필드에서 각 몬스터가 서 있는 위치 (m, 플레이어 시작 = 3m)
      stage: 'field', // 'field' 넓은 맵 / 'arena' 잠긴 보스 방
      fieldLen: 60, // 필드 길이 (m)
      viewW: 20, // 게임 화면에 보이는 폭 (m) — 유니티 카메라에 맞추기
      pilot: true, // 자동 플레이일 때 플레이어가 알아서 걸어가며 싸움
      weapon: 'sword', // 테스트 플레이 무기 (RP.WEAPONS)
      botSkill: 0.85, // 실전 시뮬레이션 봇의 패링 성공률 (사람처럼 가끔 실수)
      weapons: {}, // 무기 수치 중 사용자가 바꾼 것만 (플레이어 탭에서 수정, 비우면 기본값)
    };
  };
  // 저장된 무기 수치에 새로 생긴 항목 채우기
  RP.weaponOf = function (settings, key) {
    const k = RP.WEAPONS[key] ? key : 'sword';
    const saved = (settings && settings.weapons && settings.weapons[k]) || {};
    const out = Object.assign({}, RP.WEAPONS[k], { key: k });
    for (const f in saved) if (typeof saved[f] === 'number' || Array.isArray(saved[f])) out[f] = saved[f]; // 수치만 덮어씀
    return out;
  };
  RP.ARENA_W = 24;

  // 투사체 속도: 'distance'(같은 속도) 모드에서 몬스터의 투사체는 항상 이 속도로 난다
  RP.projSpeedOf = (m) => Math.sqrt(Math.max(0.1, m.projSpeedMin) * Math.max(0.1, m.projSpeedMax));
  // 원거리 비행 시간(박): 'distance' 모드면 판정선까지 거리 ÷ 같은 속도 → 발사 시점만 거리에 따라 달라지고
  //  투사체 속도는 매번 같다 (멀리서 쏘면 일찍 쏨). 도착(타격)은 항상 박 위
  RP.travelFor = function (m, dist, spb) {
    if (m.travelMode !== 'distance' || !(dist > 0)) return m.travelBeats;
    return Math.max(0.05, Math.min(8, dist / RP.projSpeedOf(m) / spb)); // 아주 가까우면 거의 즉발 (속도는 그대로)
  };

  function normalizeNote(n) {
    if (!RP.NOTE_TYPES[n.type]) n.type = 'tap';
    if (n.attack !== 'ranged') n.attack = 'melee';
    if (RP.NOTE_TYPES[n.type].hasLen) {
      if (!(n.len > 0)) n.len = 1;
    } else n.len = 0;
    if (!RP.SPECIAL_KEYS[n.key]) n.key = 'L';
    if (!(n.hits >= 0)) n.hits = 0;
    n.beat = Number(n.beat) || 0;
    if (!RP.MOTIONS[n.motion] || n.attack === 'ranged') n.motion = 'none';
    n.jumpable = !!n.jumpable;
    return n;
  }

  RP.normalizeMonster = function (o) {
    const m = Object.assign(RP.defaultMonster(), JSON.parse(JSON.stringify(o || {})));
    if (!RP.TIERS[m.tier]) m.tier = 'elite';
    if (!Array.isArray(m.phaseHp) || !m.phaseHp.length) m.phaseHp = [100, 60, 30];
    if (!(m.hp > 0)) m.hp = RP.TIERS[m.tier].hp;
    if (!RP.STYLES[m.style]) {
      // 예전 파일: 근거리 비율로 추정
      const r = o && o.meleeRatio != null ? o.meleeRatio : 0.5;
      m.style = r >= 0.95 ? 'melee' : r <= 0.05 ? 'ranged' : 'mixed';
    }
    if (m.travelMode !== 'fixed' && m.travelMode !== 'distance') m.travelMode = 'distance';
    if (!RP.SIZES[m.size]) m.size = 'medium';
    if (!RP.LOCOMOTION[m.locomotion]) m.locomotion = 'ground';
    if (!(m.farFrom > 0)) m.farFrom = 7;
    m.moves = (m.moves || []).map((x) => RP.normalizeMove(x));
    return m;
  };

  // 노트 하나의 실제 시각들 (몬스터 스탯 반영)
  RP.timingOf = function (n, m, grid) {
    const spb = 60 / grid.bpm;
    const hit = grid.offset + n.beat * spb;
    const end = hit + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0) * spb;
    if (n.attack === 'melee') return { hit, end, windup: hit - (m.meleeWindupBeats + RP.motionBeats(n)) * spb, launch: null };
    const launch = hit - (n.travel != null ? n.travel : m.travelBeats) * spb;
    return { hit, end, windup: launch - m.castBeats * spb, launch };
  };
  // 타격까지 선딜이 걸리는 박 수 (n.travel = AI가 거리로 정한 비행 박)
  //  근접은 선딜 + 동작(돌진·도약) 박 — 동작은 선딜 끝에서 타격 박까지
  RP.leadBeats = (n, m) => (n.attack === 'melee' ? m.meleeWindupBeats + RP.motionBeats(n) : m.castBeats + (n.travel != null ? n.travel : m.travelBeats));

  class Project {
    constructor() {
      this.listeners = [];
      this.undoStack = [];
      this.redoStack = [];
      this.version = 0;
      this.reset();
    }

    reset() {
      this.song = { name: '', duration: 0 };
      this.grid = { bpm: 120, offset: 0, beatsPerBar: 4, downbeat: 0 };
      this.notes = [];
      this.monster = RP.normalizeMonster(RP.defaultMonster());
      this.settings = RP.defaultSettings();
      this.nextId = 1;
      this.assignMoveNoteIds();
      this.undoStack = [];
      this.redoStack = [];
    }

    get spb() {
      return 60 / this.grid.bpm;
    }
    beatToTime(b) {
      return this.grid.offset + b * this.spb;
    }
    timeToBeat(t) {
      return (t - this.grid.offset) / this.spb;
    }
    isDownbeat(b) {
      const bpb = this.grid.beatsPerBar;
      return ((((b - this.grid.downbeat) % bpb) + bpb) % bpb) === 0;
    }
    barBeat(b) {
      const bpb = this.grid.beatsPerBar;
      const rel = b - this.grid.downbeat;
      const bar = Math.floor(rel / bpb);
      return { bar: bar + 1, beat: rel - bar * bpb + 1 };
    }
    formatBeat(b) {
      const bb = this.barBeat(b);
      const beat = Math.abs(bb.beat - Math.round(bb.beat)) < 1e-6 ? Math.round(bb.beat) : +bb.beat.toFixed(3);
      return `${bb.bar}마디 ${beat}박`;
    }

    onChange(fn) {
      this.listeners.push(fn);
    }
    changed(kind) {
      this.version++;
      for (const fn of this.listeners) fn(kind);
    }

    // ---- 되돌리기 (채보 노트 + 몬스터 패턴) ----
    snapshotNotes() {
      return JSON.stringify({ notes: this.notes, nextId: this.nextId, moves: this.monster.moves });
    }
    pushUndo(snap) {
      this.undoStack.push(snap || this.snapshotNotes());
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    restoreNotes(s) {
      const o = JSON.parse(s);
      this.notes = o.notes;
      this.nextId = o.nextId;
      if (o.moves) this.monster.moves = o.moves;
      this.sortNotes();
      this.changed('notes');
    }
    undo() {
      if (!this.undoStack.length) return false;
      this.redoStack.push(this.snapshotNotes());
      this.restoreNotes(this.undoStack.pop());
      return true;
    }
    redo() {
      if (!this.redoStack.length) return false;
      this.undoStack.push(this.snapshotNotes());
      this.restoreNotes(this.redoStack.pop());
      return true;
    }

    // ---- 노트 ----
    sortNotes() {
      this.notes.sort((a, b) => a.beat - b.beat || (a.attack < b.attack ? -1 : a.attack > b.attack ? 1 : 0));
    }
    normalizeNote(n) {
      return normalizeNote(n);
    }
    addNote(fields) {
      const n = this.normalizeNote(Object.assign({ id: this.nextId++, type: 'tap', attack: 'melee', beat: 0, len: 0, key: 'L', hits: 0 }, fields));
      this.notes.push(n);
      this.sortNotes();
      this.changed('notes');
      return n;
    }
    getNote(id) {
      return this.notes.find((n) => n.id === id) || null;
    }
    removeNote(id) {
      const i = this.notes.findIndex((n) => n.id === id);
      if (i < 0) return false;
      this.notes.splice(i, 1);
      this.changed('notes');
      return true;
    }
    noteEndBeat(n) {
      return n.beat + (RP.NOTE_TYPES[n.type].hasLen ? n.len : 0);
    }
    rollHits(n) {
      return n.hits > 0 ? n.hits : Math.max(2, Math.round(n.len * 4));
    }

    // ---- 패턴 ----
    getMove(id) {
      return this.monster.moves.find((x) => x.id === id) || null;
    }
    // 패턴 안의 노트 찾기 → { move, note }
    findMoveNote(id) {
      for (const mv of this.monster.moves) {
        const n = mv.notes.find((x) => x.id === id);
        if (n) return { move: mv, note: n };
      }
      return null;
    }
    newNoteId() {
      return this.nextId++;
    }

    // 노트 하나의 실제 시각들 (몬스터 스탯 반영)
    noteTiming(n, m) {
      return RP.timingOf(n, m || this.monster, this.grid);
    }

    // ---- 저장 / 불러오기 ----
    toJSON() {
      return {
        format: 'parry-beat-lab-project',
        version: 2,
        song: this.song,
        grid: this.grid,
        notes: this.notes,
        monster: this.monster,
        settings: this.settings,
        nextId: this.nextId,
      };
    }
    loadJSON(o) {
      if (!o || o.format !== 'parry-beat-lab-project') throw new Error('이 툴의 프로젝트 파일이 아니에요');
      this.song = Object.assign({ name: '', duration: 0 }, o.song);
      this.grid = Object.assign({ bpm: 120, offset: 0, beatsPerBar: 4, downbeat: 0 }, o.grid);
      this.notes = (o.notes || []).map((n) => this.normalizeNote(Object.assign({}, n)));
      this.monster = RP.normalizeMonster(o.monster);
      this.settings = Object.assign(RP.defaultSettings(), o.settings);
      this.nextId = Math.max(o.nextId || 1, ...this.notes.map((n) => n.id + 1), 1);
      this.assignMoveNoteIds();
      this.undoStack = [];
      this.redoStack = [];
      this.sortNotes();
      this.changed('all');
    }
    // 패턴 노트에도 편집용 id 부여 (채보 노트와 겹치지 않게)
    assignMoveNoteIds() {
      const used = new Set(this.notes.map((n) => n.id));
      for (const mv of this.monster.moves) {
        for (const n of mv.notes) {
          if (!(n.id > 0) || used.has(n.id)) n.id = this.nextId++;
          used.add(n.id);
          this.nextId = Math.max(this.nextId, n.id + 1);
        }
      }
    }
    setMonster(src) {
      this.monster = RP.normalizeMonster(src);
      this.assignMoveNoteIds();
    }

    // 유니티에서 바로 읽을 채보 (고정 채보 / 보스 연출)
    exportChart() {
      const r4 = (v) => (v === null ? null : +v.toFixed(4));
      const spb = this.spb;
      return {
        format: 'parry-beat-chart',
        version: 1,
        song: this.songInfo(),
        judgement: { perfectMs: this.settings.perfectMs, goodMs: this.settings.goodMs },
        monster: this.monsterStats(),
        notes: this.notes.map((n) => {
          const tm = this.noteTiming(n);
          const hasLen = RP.NOTE_TYPES[n.type].hasLen;
          return {
            id: n.id,
            type: n.type,
            attack: n.attack,
            beat: r4(n.beat),
            lengthBeats: hasLen ? r4(n.len) : 0,
            hitSec: r4(tm.hit),
            endSec: r4(tm.end),
            windupStartSec: r4(tm.windup),
            launchSec: r4(tm.launch),
            specialKey: n.type === 'special' ? n.key : null,
            rollHits: n.type === 'roll' ? this.rollHits(n) : 0,
            generated: !!n.auto,
            reason: n.reason || null,
          };
        }),
        secPerBeat: +spb.toFixed(6),
      };
    }

    songInfo() {
      const r4 = (v) => +v.toFixed(4);
      return {
        file: this.song.name,
        durationSec: +(this.song.duration || 0).toFixed(3),
        bpm: this.grid.bpm,
        offsetSec: r4(this.grid.offset),
        secPerBeat: r4(this.spb),
        beatsPerBar: this.grid.beatsPerBar,
        downbeatBeat: this.grid.downbeat,
      };
    }
    monsterStats() {
      const m = this.monster;
      const o = {};
      for (const k of ['name', 'tier', 'style', 'hp', 'moveSpeed', 'meleeRange', 'meleeWindupBeats', 'castBeats', 'travelMode', 'travelBeats', 'preferredMin', 'preferredMax',
        'attackRange', 'aggroRange', 'projSpeedMin', 'projSpeedMax', 'tracking', 'approachBeats', 'meleeRatio', 'aggression']) o[k] = m[k];
      return o;
    }

    // 유니티 AI용 몬스터 데이터 (영어 키 · JsonUtility 호환) — 내용은 export.js
    exportMonster() {
      return RP.buildMonsterExport(this);
    }
  }

  RP.Project = Project;
})();
