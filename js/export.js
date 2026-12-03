// 유니티 · 개발용 AI 내보내기
//  1) monster.json — 영어 키, 유니티 JsonUtility로 바로 읽히는 구조 (null·딕셔너리·혼합 타입 없음)
//  2) MonsterPatternData.cs — 위 json을 읽는 [Serializable] 클래스 + 거리 구간·상황·패턴 고르기 참고 구현
//  3) monster-pattern-guide.md — 개발용 AI가 읽고 새 패턴을 만들 수 있게 규칙·스키마·설계 지침·예시를 정리
//  + 되읽기: monster.json(또는 AI가 만든 moves 배열)을 다시 불러와 도구에서 테스트
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});
  const SCHEMA = 4;
  const r4 = (v) => +(+v || 0).toFixed(4);

  // 판정·AI 상수 (game.js / ai.js 와 같은 값)
  const CONST = {
    playerBodyHalfWidth: 0.35, counterWindowBeats: 1.5, staggerBeats: 0.75, gapBeats: 0.75, reactionBeats: 0.25,
    situationBoost: 3.5, situationPenalty: 0.25, offBandMul: 0.4, waitSameBandBeats: 1.5, parriedWindowBeats: 2.5,
    lowHpRatio: 0.3, cornerDist: 2.5, moveSpeedThreshold: 1.5, airborneHeight: 0.4, motionApproachRatio: 0.8,
    motionStopGap: 0.45, backstepDist: 3, backstepWindowBeats: 0.5, jumpableLaunchHeight: 0.3, flyReachBelow: 1.3,
  };
  RP.EXPORT_CONST = CONST;

  // 사람이 읽는 실행 규칙 (유니티 구현 기준) — json의 rules 배열 · 가이드 문서에 같이 들어감
  const RULES = [
    '[단위] 시간은 모두 박(beat). 초 = 박 × 60 / BPM. 거리는 m (유니티 1 unit = 1m). x는 오른쪽 +, y는 위 +, 지면 y = 0.',
    '[등장] 필드에서는 플레이어가 aggroRange 안에 들어오거나 맞기 전까지 순찰만 한다. 보스 방에서는 바로 전투.',
    '[거리 구간] 몬스터-플레이어 가로 거리 d: d ≤ rangeBands.closeMax → close(근접), d ≤ rangeBands.midMax → mid(중거리), 그 밖 → far(원거리). closeMax = meleeRange + 0.8, midMax = max(meleeRange + 2, farFrom).',
    '[상황] air: 플레이어 발이 서 있는 바닥(지면·발판)보다 0.4m 넘게 위 · above: (지상 몬스터) 플레이어가 선 바닥 높이 − 몬스터 높이 > body.reachUp − 0.2 · behind: 플레이어가 몬스터를 등짐 · approach: 플레이어가 1.5m/s 넘게 다가옴 · retreat: 1.5m/s 넘게 멀어지고 사거리 밖 · parried: 이 몬스터의 근접이 2.5박 안에 패링됨 · lowHp: 체력 30% 미만 · cornered: 플레이어가 벽 2.5m 안.',
    '[닿는지] 패턴 첫 노트 기준. ranged는 항상 가능. motion=dive는 비행만, leap는 지상만, dash는 above가 아니고 플레이어 바닥 높이와 몬스터 높이 차 < 0.6일 때만. 제자리 근접(none/back): 지상은 above가 아닐 때, 비행은 몬스터가 플레이어보다 1.3m 이상 높지 않을 때.',
    '[패턴 고르기 1] 쉬는 시간(restBeats 사이 무작위 × (1.3 − aggression×0.6) × restMul[페이즈])이 끝나면 후보 = minPhase ≤ 현재 페이즈 · 쿨타임 끝 · 첫 노트가 닿음 · rangeBands에 지금 거리 구간이 있음.',
    '[패턴 고르기 2] 후보가 없으면: 지금 구간 패턴 중 쿨타임이 1.5박 안에 끝나는 게 있으면 그만큼 기다린다. 없으면 구간 무시하고 닿는 패턴 전부(점수 ×0.4). 그래도 없고 above면 발판 아래에서 1박 기다린다(플레이어 바로 밑).',
    '[패턴 고르기 3] 점수 = weight × 상황 배율 × 거리 배율 × 반복 방지 × 기타, 점수³ 비율로 무작위. 상황 배율: situations가 비어 있으면 1, 지금 상황 중 하나라도 있으면 ×3.5, 없으면 ×0.25.',
    '[거리 배율] 첫 노트가 근접 + 동작(dash/leap/dive)이면 (d − maxDist×0.8)를 걷는 박 수 w에 대해 exp(−w/2). 제자리 근접이면 meleeRange×0.6까지 걷는 박 수가 approachBeats 이하면 1, 넘으면 감점. 원거리면 preferredMin×0.75 ~ max(preferredMax, attackRange) 안이면 1.',
    '[반복 방지] 직전 패턴 ×0.12, 그 전 ×0.5. 연속으로 많이 패링당한 패턴 ×0.5, 플레이어가 못 막은 패턴 ×1.3. 방금 열린 페이즈 패턴 ×1.6.',
    '[타이밍] 시작점 = 지금 + 이동 시간 + 첫 노트 leadBeats 이후 박 중 align(beat 정박 / half 반 박 / bar 마디 첫 박)에 맞는 가장 가까운 박. 노트 타격 박 = 시작점 + offsetBeats. 선딜 시작 = 타격 박 − leadBeats. 다른 몬스터의 타격 구간(앞뒤 gapBeats)과 겹치면 다음 정렬 박으로 미룬다.',
    '[이동 시간] 첫 노트가 동작 근접이면 max(0, d − maxDist×0.8) ÷ (moveSpeed × dashMul × 0.85), 제자리 근접이면 사거리까지 같은 속도, 원거리면 attackRange 밖일 때만.',
    '[동작] leadBeats = meleeWindupBeats + motionBeats. 타격 motionBeats 전에 동작을 시작하고, 시작 순간 플레이어 위치 앞(플레이어 몸 반폭 0.35 + 0.45 + 몬스터 body.halfWidth)을 목표로 잡아 타격 박에 도착한다. dash: 지면 직선 돌진(감속), 점프로 넘을 수 있음 · leap: 포물선으로 뛰어 플레이어가 선 높이(발판 포함)에 착지 · dive: 비행 몬스터가 내리꽂았다가 다시 떠오름 · back: 제자리에서 친 뒤 0.5박 안에 3m 뒤로 뛴다.',
    '[점프 회피] jumpable 노트는 타격 박에 플레이어가 air면 빗나간다(패링 불필요). 원거리 jumpable은 땅을 타는 파동: 발사 높이 0.3m, 플레이어 발 높이로 날아감.',
    '[원거리 비행] travelMode=distance: 투사체 속도는 항상 monster.projSpeed(= sqrt(projSpeedMin×projSpeedMax)). 비행 박 = 거리 ÷ 속도 ÷ 초/박 (최대 8박). 발사 = 타격 박 − 비행 박, 발사 직전까지 거리를 다시 잰다. travelMode=fixed: 항상 travelBeats.',
    '[판정 위치] 무기 범위 = 플레이어 몸 앞(0.35m) ~ 무기 사거리. 투사체는 범위 맨 앞 판정선에 타격 박에 도착, 근접은 몬스터 몸 가장자리가 닿는 곳이 접촉점. 플레이어가 등지고 있으면 못 막고 맞는다 (강공격 2, 나머지 1).',
    '[패링 후] 근접 콤보 마지막 타가 패링되면 다음 패턴(선딜 전)을 취소하고 1.5박 반격 기회. 중간 타가 패링되면 0.75박 경직, 남은 타격은 그대로 온다. parried 상황 패턴은 이 2.5박 안에서 우선.',
    '[가드·응징] 공격 중(선딜~타격)이 아닐 때 플레이어 공격을 ai.guard 확률로 막는다(반격 기회·가드 파괴는 못 막음). 플레이어가 휘두르거나 쏘는 순간 ai.punish 확률로 첫 타 0.5박 안·전체 1.5박 이하 패턴으로 끼어든다(4박에 한 번).',
    '[전술 의도] 4~8박마다 press(압박)/poke(견제)/bait(유인) 중 하나. 압박: 근접 시작 ×2.2·계속 다가감 · 견제: 원거리 시작 ×1.8 · 유인: 무기 범위 바로 밖에서 맴돌다 플레이어가 휘두르면 응징. 원거리 기본 공격(권총) 상대: 압박 중엔 guardAdv 확률로 총알 가드하며 전진, 견제 중엔 dodge 확률로 회피.',
    '[크기] body.halfWidth = 피격·접촉 판정 반폭, body.height = 키(투사체·플레이어 공격이 맞는 높이), body.reachUp = 제자리 근접이 위로 닿는 높이. 비행 몬스터는 body.flyHeight 높이에 떠 있고 플레이어가 발판에 오르면 그 위 2.4m로 따라 오른다.',
    '[BGM 기준] 몬스터 이동·예약은 BGM 재생 시간 기준으로 계산한다(프레임이 느려도 박에 안 늦게). BGM이 반복되면 예약만 비우고 전투는 이어간다.',
  ];

  // ---- 1) monster.json ----
  RP.buildMonsterExport = function (project) {
    const m = project.monster;
    const T = RP.TIERS[m.tier] || RP.TIERS.elite;
    const sz = RP.SIZES[m.size] || RP.SIZES.medium;
    const spb = project.spb;
    return {
      format: 'parry-beat-monster',
      schemaVersion: SCHEMA,
      units: { time: 'beats', distance: 'meters', axes: 'x right +, y up +, ground y = 0', secondsPerBeat: '60 / BPM of the BGM playing in game' },
      toolSong: { file: project.song.name || '', bpm: project.grid.bpm, secPerBeat: r4(spb), beatsPerBar: project.grid.beatsPerBar },
      monster: {
        name: m.name, tier: m.tier, style: m.style, size: m.size, locomotion: m.locomotion,
        hp: m.hp, moveSpeed: m.moveSpeed, meleeRange: m.meleeRange, meleeWindupBeats: m.meleeWindupBeats,
        castBeats: m.castBeats, travelMode: m.travelMode, travelBeats: m.travelBeats,
        projSpeed: r4(RP.projSpeedOf(m)), projSpeedMin: m.projSpeedMin, projSpeedMax: m.projSpeedMax, tracking: m.tracking,
        preferredMin: m.preferredMin, preferredMax: m.preferredMax, attackRange: m.attackRange, aggroRange: m.aggroRange,
        approachBeats: m.approachBeats, farFrom: m.farFrom, aggression: m.aggression,
        body: { halfWidth: sz.half, height: sz.height, reachUp: sz.reachUp, flyHeight: m.locomotion === 'flying' ? RP.FLY_HEIGHT : 0 },
      },
      rangeBands: { closeMax: r4(m.meleeRange + 0.8), midMax: r4(Math.max(m.meleeRange + 2, m.farFrom || 7)) },
      phaseHpPercent: m.phaseHp.slice(0, T.phases),
      ai: Object.assign({
        restBeats: T.restBeats, restMul: T.restMul, chain: T.chain,
        guard: T.guard || 0, punish: T.punish || 0, dashMul: T.dashMul || 1.5, flank: T.flank || 0,
        guardAdv: T.guardAdv || 0, dodge: T.dodge || 0, bait: T.bait || 0,
      }, CONST),
      motions: RP.MOTION_ORDER.map((k) => ({ id: k, label: RP.MOTIONS[k].label, beats: RP.MOTIONS[k].beats, maxDist: RP.MOTIONS[k].maxDist, desc: RP.MOTIONS[k].desc })),
      situations: RP.SITUATION_ORDER.map((k) => ({ id: k, label: RP.SITUATIONS[k].label, desc: RP.SITUATIONS[k].desc })),
      moves: m.moves.map((x) => {
        const f = x.notes[0] || { attack: 'melee', motion: 'none' };
        return {
          id: x.id,
          name: x.name,
          align: x.align,
          cooldownBeats: x.cooldownBeats,
          weight: x.weight,
          minPhase: x.minPhase,
          rangeBands: (x.bands || []).slice(),
          situations: (x.when || []).slice(),
          lengthBeats: r4(RP.moveLength(x)),
          firstAttack: f.attack,
          firstMotion: f.attack === 'melee' ? f.motion || 'none' : 'none',
          generated: !!x.auto,
          reason: x.reason || '',
          notes: x.notes.map((n) => ({
            type: n.type,
            attack: n.attack,
            offsetBeats: r4(n.beat),
            lengthBeats: RP.NOTE_TYPES[n.type].hasLen ? r4(n.len) : 0,
            leadBeats: r4(RP.leadBeats(n, m)),
            motion: n.attack === 'melee' ? n.motion || 'none' : 'none',
            motionBeats: r4(RP.motionBeats(n)),
            jumpable: !!n.jumpable,
            specialKey: n.type === 'special' ? n.key : '',
            rollHits: n.type === 'roll' ? project.rollHits(n) : 0,
            travel: n.attack === 'ranged' ? m.travelMode : '',
            travelBeats: n.attack === 'ranged' && m.travelMode === 'fixed' ? r4(m.travelBeats) : 0,
          })),
        };
      }),
      rules: RULES.slice(),
    };
  };

  // ---- 되읽기: monster.json / AI가 만든 moves 배열 → 도구 몬스터 ----
  function noteFromExport(n) {
    return {
      type: RP.NOTE_TYPES[n.type] ? n.type : 'tap',
      attack: n.attack === 'ranged' ? 'ranged' : 'melee',
      beat: +n.offsetBeats || +n.beat || 0,
      len: +n.lengthBeats || +n.len || 0,
      key: n.specialKey || n.key || 'L',
      hits: +n.rollHits || 0,
      motion: n.motion || 'none',
      jumpable: !!n.jumpable,
    };
  }
  RP.movesFromExport = function (arr) {
    return (arr || []).map((x) => RP.normalizeMove({
      name: x.name || '패턴',
      align: x.align,
      cooldownBeats: +x.cooldownBeats,
      weight: +x.weight,
      minPhase: +x.minPhase || 1,
      bands: x.rangeBands || x.bands,
      when: x.situations || x.when,
      reason: x.reason || '',
      auto: false,
      notes: (x.notes || []).map(noteFromExport),
    })).filter((mv) => mv.notes.length);
  };
  RP.monsterFromExport = function (o) {
    const s = o.monster || {};
    const m = {};
    for (const k of ['name', 'tier', 'style', 'size', 'locomotion', 'hp', 'moveSpeed', 'meleeRange', 'meleeWindupBeats', 'castBeats', 'travelMode', 'travelBeats',
      'projSpeedMin', 'projSpeedMax', 'tracking', 'preferredMin', 'preferredMax', 'attackRange', 'aggroRange', 'approachBeats', 'farFrom', 'aggression']) if (s[k] != null) m[k] = s[k];
    if (Array.isArray(o.phaseHpPercent) && o.phaseHpPercent.length) m.phaseHp = o.phaseHpPercent.slice();
    m.moves = RP.movesFromExport(o.moves);
    return m;
  };

  // ---- 2) 유니티 C# ----
  RP.exportUnityCs = function () {
    return `// MonsterPatternData.cs — Parry Beat Lab monster.json (schemaVersion ${SCHEMA}) 을 읽는 클래스
// 사용법: monster.json 을 Assets 에 넣고 TextAsset 으로 연결
//   var data = MonsterPatternFile.Load(jsonAsset);
//   var band = data.rangeBands.BandOf(Mathf.Abs(player.x - monster.x));
//   var move = MonsterPatternSelector.Pick(data, ctx, random);
// 시간은 모두 박(beat). 초 = 박 * 60 / 현재 BGM의 BPM. 거리는 m.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace ParryBeat
{
    public static class NoteType { public const string Tap = "tap", Hold = "hold", Double = "double", Roll = "roll", Special = "special"; }
    public static class AttackKind { public const string Melee = "melee", Ranged = "ranged"; }
    public static class MotionId { public const string None = "none", Dash = "dash", Leap = "leap", Dive = "dive", Back = "back"; }
    public static class Band { public const string Close = "close", Mid = "mid", Far = "far"; }
    public static class Situation
    {
        public const string Air = "air", Above = "above", Behind = "behind", Approach = "approach",
            Retreat = "retreat", Parried = "parried", LowHp = "lowHp", Cornered = "cornered";
    }
    public static class Align { public const string Beat = "beat", Half = "half", Bar = "bar"; }

    [Serializable]
    public class MonsterPatternFile
    {
        public string format;
        public int schemaVersion;
        public ToolSong toolSong;
        public MonsterStats monster;
        public RangeBands rangeBands;
        public float[] phaseHpPercent;
        public AiParams ai;
        public MotionInfo[] motions;
        public SituationInfo[] situations;
        public MovePattern[] moves;
        public string[] rules;

        public static MonsterPatternFile Load(TextAsset asset) { return Load(asset.text); }
        public static MonsterPatternFile Load(string json)
        {
            var f = JsonUtility.FromJson<MonsterPatternFile>(json);
            if (f == null || f.format != "parry-beat-monster") throw new Exception("Parry Beat Lab monster.json 이 아니에요");
            return f;
        }

        public MotionInfo GetMotion(string id)
        {
            if (motions != null) foreach (var m in motions) if (m.id == id) return m;
            return null;
        }

        /// 체력 비율(0~1)로 현재 페이즈(1부터)
        public int PhaseOf(float hpRatio)
        {
            int ph = 1;
            if (phaseHpPercent == null) return ph;
            for (int i = 1; i < phaseHpPercent.Length; i++) if (hpRatio * 100f <= phaseHpPercent[i]) ph = i + 1;
            return ph;
        }
    }

    [Serializable] public class ToolSong { public string file; public float bpm; public float secPerBeat; public int beatsPerBar; }

    [Serializable]
    public class MonsterStats
    {
        public string name, tier, style, size, locomotion, travelMode;
        public float hp, moveSpeed, meleeRange, meleeWindupBeats, castBeats, travelBeats;
        public float projSpeed, projSpeedMin, projSpeedMax, tracking;
        public float preferredMin, preferredMax, attackRange, aggroRange, approachBeats, farFrom, aggression;
        public BodyInfo body;
        public bool IsFlying { get { return locomotion == "flying"; } }
    }

    [Serializable] public class BodyInfo { public float halfWidth, height, reachUp, flyHeight; }

    [Serializable]
    public class RangeBands
    {
        public float closeMax, midMax;
        public string BandOf(float dist) { return dist <= closeMax ? Band.Close : dist <= midMax ? Band.Mid : Band.Far; }
    }

    [Serializable]
    public class AiParams
    {
        public float[] restBeats, restMul, chain;
        public float guard, punish, dashMul, flank, guardAdv, dodge, bait;
        public float playerBodyHalfWidth, counterWindowBeats, staggerBeats, gapBeats, reactionBeats;
        public float situationBoost, situationPenalty, offBandMul, waitSameBandBeats, parriedWindowBeats;
        public float lowHpRatio, cornerDist, moveSpeedThreshold, airborneHeight, motionApproachRatio;
        public float motionStopGap, backstepDist, backstepWindowBeats, jumpableLaunchHeight, flyReachBelow;
    }

    [Serializable] public class MotionInfo { public string id, label, desc; public float beats, maxDist; }
    [Serializable] public class SituationInfo { public string id, label, desc; }

    [Serializable]
    public class MovePattern
    {
        public string id, name, align, firstAttack, firstMotion, reason;
        public float cooldownBeats, weight, lengthBeats;
        public int minPhase;
        public string[] rangeBands;
        public string[] situations;
        public bool generated;
        public PatternNote[] notes;

        public bool HasBand(string band) { return rangeBands != null && Array.IndexOf(rangeBands, band) >= 0; }
        public bool IsSituational { get { return situations != null && situations.Length > 0; } }
        public PatternNote First { get { return notes != null && notes.Length > 0 ? notes[0] : null; } }
        /// 첫 노트 선딜(박) — 패턴 시작점을 고를 때 지금부터 최소 이만큼 뒤여야 함
        public float LeadBeats { get { return First != null ? First.leadBeats : 0f; } }
    }

    [Serializable]
    public class PatternNote
    {
        public string type, attack, motion, specialKey, travel;
        public float offsetBeats, lengthBeats, leadBeats, motionBeats, travelBeats;
        public bool jumpable;
        public int rollHits;
        public bool IsMelee { get { return attack == AttackKind.Melee; } }
        /// 타격 박 (패턴 시작 박 기준)
        public double HitBeat(double patternStartBeat) { return patternStartBeat + offsetBeats; }
        /// 선딜(동작 포함) 시작 박
        public double WindupBeat(double patternStartBeat) { return patternStartBeat + offsetBeats - leadBeats; }
        /// 돌진·도약·급강하 시작 박 (동작 없으면 타격 박)
        /// motionBeats = 타격 "전" 이동 시간. back(치고 빠지기)은 타격 후에 움직이므로 0 → BackstepEndBeat 사용
        public double MotionStartBeat(double patternStartBeat) { return patternStartBeat + offsetBeats - motionBeats; }
        public bool IsBackstep { get { return motion == MotionId.Back; } }
        /// back: 타격 박부터 이 박까지 ai.backstepDist(m) 뒤로 뛴다. back이 아니면 타격 박
        public double BackstepEndBeat(double patternStartBeat, AiParams ai)
        { return patternStartBeat + offsetBeats + (IsBackstep ? ai.backstepWindowBeats : 0f); }
    }

    /// 지금 상황 (게임에서 매 판단마다 채워서 넘김)
    public struct SituationContext
    {
        public float distance;          // 몬스터-플레이어 가로 거리 (m)
        public bool playerAirborne;     // 플레이어 발이 서 있는 바닥보다 0.4m 넘게 위
        public float playerGroundY;     // 플레이어가 선 바닥(지면·발판) 높이
        public float playerY, monsterY; // 발 높이
        public bool playerFacingAway;   // 플레이어가 몬스터를 등짐
        public float closingSpeed;      // 플레이어가 다가오는 속도 (+ 다가옴, - 멀어짐) m/s
        public bool parriedRecently;    // 이 몬스터 근접이 parriedWindowBeats 안에 패링됨
        public float hpRatio;           // 몬스터 체력 0~1
        public bool playerCornered;     // 플레이어가 벽 cornerDist 안
        public int phase;               // 현재 페이즈 (1부터)
        public double nowBeat;          // 지금 박
        public float secPerBeat;        // 지금 BGM의 초/박 (0이면 toolSong 값)
        public Dictionary<string, double> cooldownUntil; // 패턴 id → 다시 쓸 수 있는 박
        public string lastMoveId, prevMoveId;
    }

    /// 거리 구간 + 상황 + 쿨타임 + 페이즈로 패턴을 고르는 참고 구현 (도구 AI의 핵심 규칙과 같음)
    public static class MonsterPatternSelector
    {
        public static bool Active(MonsterPatternFile f, SituationContext c, string situation)
        {
            var m = f.monster;
            switch (situation)
            {
                case Situation.Air: return c.playerAirborne;
                case Situation.Above: return !m.IsFlying && c.playerGroundY - c.monsterY > m.body.reachUp - 0.2f;
                case Situation.Behind: return c.playerFacingAway;
                case Situation.Approach: return c.closingSpeed > f.ai.moveSpeedThreshold;
                case Situation.Retreat: return c.closingSpeed < -f.ai.moveSpeedThreshold && c.distance > m.meleeRange;
                case Situation.Parried: return c.parriedRecently;
                case Situation.LowHp: return c.hpRatio < f.ai.lowHpRatio;
                case Situation.Cornered: return c.playerCornered;
            }
            return false;
        }

        /// 첫 노트가 지금 위치 관계에서 닿을 수 있나
        public static bool Reachable(MonsterPatternFile f, MovePattern mv, SituationContext c)
        {
            var n = mv.First;
            if (n == null) return false;
            if (!n.IsMelee) return true;
            var m = f.monster;
            bool above = Active(f, c, Situation.Above);
            switch (n.motion)
            {
                case MotionId.Dive: return m.IsFlying;
                case MotionId.Leap: return !m.IsFlying;
                case MotionId.Dash: return !above && Mathf.Abs(c.playerGroundY - c.monsterY) < 0.6f;
            }
            if (m.IsFlying) return c.monsterY - c.playerY < f.ai.flyReachBelow;
            return !above;
        }

        static bool Ready(MovePattern mv, SituationContext c)
        {
            double t;
            return c.cooldownUntil == null || !c.cooldownUntil.TryGetValue(mv.id, out t) || t <= c.nowBeat;
        }

        /// 고른 패턴. null이면 waitBeats 만큼 기다렸다 다시 고르기 (camp=true면 발판 아래에서 대기)
        public static MovePattern Pick(MonsterPatternFile f, SituationContext c, System.Random rng, out float waitBeats, out bool camp)
        {
            waitBeats = 0; camp = false;
            string band = f.rangeBands.BandOf(c.distance);
            var usable = new List<MovePattern>();
            foreach (var mv in f.moves) if (mv.minPhase <= Math.Max(1, c.phase) && mv.notes != null && mv.notes.Length > 0 && Reachable(f, mv, c)) usable.Add(mv);
            var cand = new List<MovePattern>();
            foreach (var mv in usable) if (Ready(mv, c) && mv.HasBand(band)) cand.Add(mv);
            bool offBand = false;
            if (cand.Count == 0)
            {
                double soon = double.MaxValue;
                foreach (var mv in usable)
                {
                    double t;
                    if (mv.HasBand(band) && c.cooldownUntil != null && c.cooldownUntil.TryGetValue(mv.id, out t) && t - c.nowBeat <= f.ai.waitSameBandBeats) soon = Math.Min(soon, t - c.nowBeat);
                }
                if (soon < double.MaxValue) { waitBeats = Mathf.Max(0.25f, (float)soon); return null; }
                foreach (var mv in usable) if (Ready(mv, c)) cand.Add(mv);
                offBand = true;
            }
            if (cand.Count == 0)
            {
                if (Active(f, c, Situation.Above)) { waitBeats = 1; camp = true; }
                return null;
            }
            var scores = new float[cand.Count];
            float sum = 0;
            for (int i = 0; i < cand.Count; i++)
            {
                var mv = cand[i];
                float s = Mathf.Max(0.01f, mv.weight);
                if (mv.IsSituational)
                {
                    bool hit = false;
                    foreach (var k in mv.situations) if (Active(f, c, k)) { hit = true; break; }
                    s *= hit ? f.ai.situationBoost : f.ai.situationPenalty;
                }
                if (offBand) s *= f.ai.offBandMul;
                var n = mv.First;
                var mo = f.GetMotion(n.motion);
                if (n.IsMelee && mo != null && mo.maxDist > 0)
                {
                    // 돌진·도약·급강하: 동작 거리(80%)까지 걸어가야 하는 박 수만큼 감점
                    float walk = Mathf.Max(0, c.distance - mo.maxDist * f.ai.motionApproachRatio);
                    float walkBeats = walk / Mathf.Max(0.1f, f.monster.moveSpeed) / Mathf.Max(0.05f, c.secPerBeat > 0 ? c.secPerBeat : f.toolSong.secPerBeat);
                    s *= Mathf.Exp(-walkBeats / 2f);
                }
                if (mv.id == c.lastMoveId) s *= 0.12f; else if (mv.id == c.prevMoveId) s *= 0.5f;
                s = s * s * s;
                scores[i] = s; sum += s;
            }
            double r = rng.NextDouble() * sum;
            for (int i = 0; i < cand.Count; i++) { r -= scores[i]; if (r <= 0) return cand[i]; }
            return cand[cand.Count - 1];
        }

        /// align 규칙으로 패턴 시작 박: earliestBeat(= 지금 + 이동 + 첫 노트 선딜) 이후 가장 가까운 정렬 박
        public static double AlignStart(string align, double earliestBeat, int beatsPerBar, double downbeatBeat = 0)
        {
            const double eps = 1e-6;
            if (align == Align.Half) return Math.Ceiling(earliestBeat * 2 - eps) / 2.0;
            if (align == Align.Bar) return downbeatBeat + Math.Ceiling((earliestBeat - downbeatBeat) / beatsPerBar - eps) * beatsPerBar;
            return Math.Ceiling(earliestBeat - eps);
        }
    }
}
`;
  };

  // ---- 3) AI 작성 가이드 (markdown) ----
  RP.exportAIGuide = function (project) {
    const m = project.monster;
    const T = RP.TIERS[m.tier] || RP.TIERS.elite;
    const sz = RP.SIZES[m.size] || RP.SIZES.medium;
    const ex = RP.buildMonsterExport(project);
    const cl = ex.rangeBands.closeMax;
    const mf = ex.rangeBands.midMax;
    const noteTypes = RP.NOTE_ORDER.map((k) => `| \`${k}\` | ${RP.NOTE_TYPES[k].label} | ${RP.NOTE_TYPES[k].desc}${RP.NOTE_TYPES[k].hasLen ? ' (lengthBeats 필요)' : ''} |`).join('\n');
    const motions = RP.MOTION_ORDER.map((k) => `| \`${k}\` | ${RP.MOTIONS[k].label} | ${RP.MOTIONS[k].beats} | ${RP.MOTIONS[k].maxDist || '-'} | ${RP.MOTIONS[k].desc} |`).join('\n');
    const sits = RP.SITUATION_ORDER.map((k) => `| \`${k}\` | ${RP.SITUATIONS[k].label} | ${RP.SITUATIONS[k].desc} |`).join('\n');
    const sizes = Object.keys(RP.SIZES).map((k) => `| \`${k}\` | ${RP.SIZES[k].label} | ${RP.SIZES[k].half * 2} | ${RP.SIZES[k].height} | ${RP.SIZES[k].reachUp} | ${RP.SIZES[k].desc} |`).join('\n');
    const tiers = RP.TIER_ORDER.map((k) => {
      const t = RP.TIERS[k];
      return `| \`${k}\` | ${t.label} | ${t.moveCount} | ${t.moveNotes} | ${t.moveBars} | ${t.maxSub === 1 ? '정박만' : t.maxSub === 2 ? '1/2박' : '1/4박'} | ${t.types.join(', ')} | ${t.phases} |`;
    }).join('\n');
    const fmtNote = (n) => {
      let s = `${n.offsetBeats}:${n.type}/${n.attack}`;
      if (n.type === 'special') s += `(${n.specialKey})`;
      if (n.lengthBeats) s += `[${n.lengthBeats}박]`;
      if (n.motion !== 'none') s += `@${n.motion}`;
      if (n.jumpable) s += '⤒';
      return s;
    };
    const moveRows = ex.moves.map((mv) => `| ${mv.name} | ${mv.rangeBands.join(', ')} | ${mv.situations.join(', ') || '-'} | ${mv.align} | ${mv.cooldownBeats} | ${mv.weight} | ${mv.minPhase} | ${mv.notes.map(fmtNote).join(' ')} |`).join('\n');
    const sample = ex.moves.find((mv) => mv.firstMotion !== 'none') || ex.moves[0];
    const sampleJson = sample ? JSON.stringify({ name: sample.name, align: sample.align, cooldownBeats: sample.cooldownBeats, weight: sample.weight, minPhase: sample.minPhase, rangeBands: sample.rangeBands, situations: sample.situations, notes: sample.notes.map((n) => ({ type: n.type, attack: n.attack, offsetBeats: n.offsetBeats, lengthBeats: n.lengthBeats, motion: n.motion, jumpable: n.jumpable, specialKey: n.specialKey })) }, null, 2) : '{}';

    return `# 몬스터 공격 패턴 작성 가이드 (Parry Beat Lab · schemaVersion ${SCHEMA})

이 문서는 **개발용 AI가 읽고 몬스터 공격 패턴을 만들거나 고치기 위한 자료**예요. 함께 내보낸 \`monster.json\`이 실제 데이터, \`MonsterPatternData.cs\`가 유니티에서 읽는 클래스예요.

## 1. 게임 요약
- 2D 메트로배니아. 몬스터 공격의 **타격 순간이 항상 BGM의 박** 위에 온다. 플레이어는 박에 맞춰 **J로 패링**(엘든 링식 쳐내기), Space로 점프(발판·하단 회피).
- 몬스터는 정해진 채보가 아니라 **짧은 패턴 여러 개**를 갖고, AI가 **거리 구간 + 상황**을 보고 하나를 골라 박에 맞춰 쓴다.
- 시간은 모두 **박 단위**라 BPM이 다른 곡에서도 그대로 쓴다. 거리는 m.

## 2. 패턴을 고르는 방식 (꼭 이해할 것)
1. **거리 구간** — 몬스터-플레이어 가로 거리 d: \`close\` ≤ closeMax(= 사거리+0.8m), \`mid\` ≤ midMax(= max(사거리+2, farFrom)), 그 밖 \`far\`. 이 몬스터는 근접 ~${cl}m · 중거리 ~${mf}m · 원거리 ${mf}m~.
   패턴의 \`rangeBands\`에 지금 구간이 있어야 후보가 된다. **세 구간 모두에 최소 1개씩** 있어야 몬스터가 멍하니 걷지 않는다.
2. **닿는지** — 첫 노트가 지금 위치에서 닿아야 한다: 원거리는 항상 / \`dive\`는 비행만 / \`leap\`는 지상만(발판 위도 닿음) / \`dash\`는 같은 높이에서만 / 제자리 근접은 플레이어가 발판 위(above)면 못 침.
3. **상황** — \`situations\`가 비어 있으면 언제나 쓰는 기본 패턴. 하나라도 적으면 **그 상황일 때 ×3.5, 아닐 때 ×0.25**.
4. 점수 = weight × 상황 × 거리(동작 사거리까지 걸어야 하면 감점) × 반복 방지(직전 ×0.12) → 점수³ 비율로 무작위.
5. 시작 박 = 지금 + 이동 + 첫 노트 선딜 이후 **align**(beat/half/bar)에 맞는 첫 박. 각 노트 타격 박 = 시작 + offsetBeats.

## 3. 데이터 구조 (moves[] 한 개)
| 키 | 타입 | 뜻 |
|---|---|---|
| name | string | 표시 이름 |
| align | "beat" \\| "half" \\| "bar" | 시작을 정박 / 반 박 / 마디 첫 박에 |
| cooldownBeats | number | 다시 쓰기까지 박 |
| weight | number | 고를 비중 (기본 1, 자주 0.5~3) |
| minPhase | int | 이 페이즈부터 사용 (보스 1~3) |
| rangeBands | string[] | "close","mid","far" 중 쓰는 거리 |
| situations | string[] | 아래 상황 id. 비우면 기본 패턴 |
| notes | PatternNote[] | 타격들 (offsetBeats 오름차순) |

PatternNote: \`type\`, \`attack\`("melee"|"ranged"), \`offsetBeats\`(≥0, 패턴 시작 기준), \`lengthBeats\`(hold/roll만), \`motion\`(근접만), \`jumpable\`(bool), \`specialKey\`("L"|"W"|"S", special만). leadBeats·motionBeats·rollHits 는 도구가 계산해서 넣으니 만들 때는 생략해도 된다.

### 노트 종류
| type | 이름 | 플레이어 대응 |
|---|---|---|
${noteTypes}

### 동작 (근접 노트의 motion)
| id | 이름 | 추가 선딜(박) | 최대 거리(m) | 설명 |
|---|---|---|---|---|
${motions}

### 상황 (situations)
| id | 이름 | 언제 / 어울리는 패턴 |
|---|---|---|
${sits}

### 크기 (monster.size)
| id | 이름 | 몸 폭 | 키 | 위로 닿음 | 특징 |
|---|---|---|---|---|---|
${sizes}

### 등급 (monster.tier)
| id | 이름 | 패턴 수 | 패턴당 최대 노트 | 최대 길이(마디) | 가장 잘게 | 쓸 노트 | 페이즈 |
|---|---|---|---|---|---|---|---|
${tiers}

## 4. 설계 지침 — 상황별로 패턴을 나눠 만들기
**거리별 세트 (기본 패턴, situations 비움)**
- \`close\`: 리듬 콤보 본체. 제자리(\`none\`) 근접 1~(등급 최대)타. 일반 몹 1~2타, 보스는 3타 이상 콤보 위주.
- \`mid\`: 붙는 기술. 지상 중형은 \`dash\`(점프로 넘기 가능 → jumpable), 소형은 \`leap\`, 대형은 무거운 \`dash\` + (혼합형이면) 땅 충격파(원거리 + jumpable), 비행은 \`dive\`. 원거리형은 짧은 사격.
- \`far\`: 크게 뛰는 \`leap\` 또는 원거리 견제/탄막. 근접만 하는 몹도 반드시 하나(돌진·도약)는 두기.
- 원거리 전용 몹도 \`close\`에 \`back\`(차고 빠지기) 근접 하나를 두면 붙었을 때 거리를 벌린다.

**상황 패턴 (situations 지정)**
- \`air\`: 올려베기(special W) 또는 대공 사격 2연발. 비행은 \`dive\`.
- \`above\`: 발판 위 플레이어 → 지상은 \`leap\`로 덮치기(대형은 뛰어올라 내려찍기), 원거리형은 대공 사격. **지상 근접 몹은 이게 없으면 발판 아래에서 기다리기만 한다.**
- \`behind\`: 반 박(\`align: "half"\`) 빠른 1~2타 기습.
- \`approach\`: 다가오는 플레이어에게 하단 휩쓸기(special S + jumpable) / 땅 파동.
- \`retreat\`: 도망치면 \`dash\`/\`leap\`로 추격.
- \`parried\`: 막힌 직후 \`back\`으로 빠지고 + 원거리 견제 또는 재돌진.
- \`lowHp\`: 가장 긴 콤보 + 마무리 연속 공격(보스 발악). \`cornered\`: 벽에 몬 플레이어 몰아치기.

**리듬 규칙**
- 노트는 등급의 가장 잘게 쪼갠 박을 넘지 않기 (일반 몹 정박만, 정예 1/2박, 보스 1/4박).
- 첫 노트가 \`dash/leap/dive\`이면 그 노트 뒤 0.5~1박 간격으로 이어 치면 자연스럽다.
- \`back\` 뒤에 바로 이어지는 근접은 1.5박 이상 띄우기 (3m 물러난 뒤 다시 붙어야 함).
- hold/roll은 1~2박. special은 한 패턴에 1개 정도.
- jumpable은 하단 공격·돌진·땅 파동에만. 패턴의 첫 타가 jumpable이면 플레이어가 점프로 넘어 등 뒤를 잡을 수 있다(보상).

## 5. 검증 체크리스트 (만든 뒤 반드시 확인)
- [ ] close / mid / far 각각 기본 패턴이 1개 이상
- [ ] 공격 방식이 \`${m.style}\`${m.style === 'mixed' ? '' : `이므로 attack이 모두 "${m.style}" (원거리형의 back 근접 1개는 예외)`}
- [ ] motion은 근접 노트에만, \`dive\`는 비행 몬스터만, \`leap\`는 지상만
- [ ] mid/far 근접 기본 패턴은 첫 노트에 dash/leap/dive
- [ ] 지상 근접 몹은 \`above\` 상황 패턴(leap 또는 원거리) 보유
- [ ] offsetBeats 오름차순, 첫 노트 0 또는 0.5(반 박 시작), 패턴 길이 ≤ ${T.moveBars}마디, 노트 ≤ ${T.moveNotes}개 (발악·콤보 제외)
- [ ] 쿨타임: 1타 2~3박, 콤보 4~8박, 발악 10박 이상
- [ ] 도구에 다시 불러와(파일을 창에 끌어다 놓기) 테스트 탭의 무기별 대결에서 경고 0인지

## 6. 지금 몬스터: ${m.name}
- 등급 \`${m.tier}\` (${T.label}) · 공격 방식 \`${m.style}\` · 크기 \`${m.size}\` (${sz.label}) · 이동 \`${m.locomotion}\`
- 체력 ${m.hp} · 이동 ${m.moveSpeed}m/s · 근접 사거리 ${m.meleeRange}m · 근접 선딜 ${m.meleeWindupBeats}박${m.style !== 'melee' ? ` · 원거리 사거리 ${m.attackRange}m · 투사체 ${ex.monster.projSpeed}m/s` : ''}
- 거리 구간: 근접 ~${cl}m · 중거리 ~${mf}m · 원거리 그 밖

| 이름 | 거리 | 상황 | 시작 | 쿨 | 비중 | 페이즈 | 노트 (박:종류/공격 · @동작 · ⤒점프 회피) |
|---|---|---|---|---|---|---|---|
${moveRows}

## 7. AI에게 요청하는 법 (프롬프트 예시)
> 위 가이드와 monster.json을 읽고, 이 몬스터에 **발판 위 플레이어 대응 패턴 2개와 보스 3페이즈용 콤보 1개**를 추가해 줘. 5장 체크리스트를 지키고, 결과는 moves 배열에 바로 넣을 수 있는 JSON으로만 줘.

출력 형식 (이 모양의 객체 배열 — 도구 창에 \`.json\`으로 끌어다 놓으면 지금 몬스터에 추가돼요):
\`\`\`json
[
${sampleJson.split('\n').map((l) => '  ' + l).join('\n')}
]
\`\`\`

## 8. 실행 규칙 전문 (유니티 구현 기준)
${RULES.map((r) => `- ${r}`).join('\n')}
`;
  };
})();
