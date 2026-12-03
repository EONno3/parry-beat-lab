// 음악 분석: 타격 지점(onset), 대역별 타격, BPM, 비트 오프셋, 마디 시작, 에너지 곡선
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  const N = 2048; // FFT 창 크기
  const HOP = 512; // 프레임 간격
  // 스펙트럼 변화량이 최대가 되는 프레임은 실제 타격보다 약 창의 1/4만큼 앞선다 → 보정
  const FRAME_LAG = 0.65;

  const BANDS = {
    low: [30, 150], // 킥, 베이스
    mid: [150, 2500], // 스네어, 보컬, 멜로디
    high: [5000, 16000], // 하이햇, 심벌
  };

  function movingAverage(a, r) {
    const n = a.length;
    const out = new Float32Array(n);
    const ps = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + a[i];
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - r);
      const hi = Math.min(n, i + r + 1);
      out[i] = (ps[hi] - ps[lo]) / (hi - lo);
    }
    return out;
  }

  function percentile(a, p) {
    if (!a.length) return 0;
    const s = Float32Array.from(a).sort();
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  }

  function interp(a, x) {
    const i = Math.floor(x);
    if (i < 0 || i >= a.length - 1) return 0;
    const f = x - i;
    return a[i] + (a[i + 1] - a[i]) * f;
  }

  // 지역 평균을 빼고 0~1로 정규화한 타격 곡선
  function postprocess(env, fps) {
    const avg = movingAverage(env, Math.max(1, Math.round(0.1 * fps)));
    const out = new Float32Array(env.length);
    for (let i = 0; i < env.length; i++) out[i] = Math.max(0, env[i] - avg[i]);
    const ref = percentile(out, 0.995) || 1;
    for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] / ref);
    return out;
  }

  function pickPeaks(env, fps, frameTime) {
    const w = Math.max(1, Math.round(0.035 * fps));
    const avg = movingAverage(env, Math.round(0.25 * fps));
    const minGap = Math.round(0.05 * fps);
    const out = [];
    let last = -1e9;
    for (let i = 1; i < env.length - 1; i++) {
      const v = env[i];
      if (v < 0.12 || v < avg[i] * 1.5 + 0.04) continue;
      let isMax = true;
      for (let j = Math.max(0, i - w); j <= Math.min(env.length - 1, i + w); j++) {
        if (j !== i && (env[j] > v || (env[j] === v && j < i))) { isMax = false; break; }
      }
      if (!isMax || i - last < minGap) continue;
      out.push({ t: +frameTime(i).toFixed(4), s: +v.toFixed(3) });
      last = i;
    }
    return out;
  }

  function combScore(od, period, phase) {
    let s = 0;
    let c = 0;
    for (let x = phase; x < od.length - 1; x += period) { s += interp(od, x); c++; }
    return c ? s / c : 0;
  }

  function bestPhase(od, period, step) {
    let best = 0;
    let bestS = -1;
    for (let ph = 0; ph < period; ph += step) {
      const s = combScore(od, period, ph);
      if (s > bestS) { bestS = s; best = ph; }
    }
    return { phase: best, score: bestS };
  }

  function estimateTempo(od, fps) {
    const n = od.length;
    const minBpm = 70;
    const maxBpm = 190;
    const maxLag = Math.ceil(((fps * 60) / minBpm) * 4) + 2;
    const ac = new Float32Array(maxLag + 1);
    for (let lag = 0; lag <= maxLag && lag < n; lag++) {
      let s = 0;
      for (let t = 0; t + lag < n; t++) s += od[t] * od[t + lag];
      ac[lag] = s / (n - lag);
    }
    // 1차: 자기상관 + 템포 선호도(120 근처)로 대략적 BPM
    const coarse = [];
    for (let bpm = minBpm; bpm <= maxBpm + 1e-6; bpm += 0.1) {
      const L = (60 / bpm) * fps;
      // L/2 항: 반 박(8분음표)도 규칙적인 템포를 선호 → 3:2 오검출 방지
      const raw = interp(ac, L) + 0.5 * interp(ac, 2 * L) + 0.25 * interp(ac, 4 * L) + 0.5 * interp(ac, L / 2);
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 1.0, 2));
      coarse.push({ bpm, s: raw * prior });
    }
    // 후보: 극댓값 중 상위 3개 (서로 3BPM 이상 차이)
    const peaks = coarse.filter((c, i) => i > 0 && i < coarse.length - 1 && c.s >= coarse[i - 1].s && c.s >= coarse[i + 1].s);
    peaks.sort((a, b) => b.s - a.s);
    const cands = [];
    for (const p of peaks) {
      if (cands.every((c) => Math.abs(c.bpm - p.bpm) > 3)) cands.push(p);
      if (cands.length >= 3) break;
    }
    // 2차: 곡 전체에 빗(comb)을 대보며 BPM·위상을 미세 조정
    // (곡 전체 길이에서는 0.1BPM만 틀려도 박이 크게 밀리므로 넓게·촘촘히 찾는다)
    const refine = (bpm, phase) => {
      const P = (60 / bpm) * fps;
      let bp = phase;
      let bs = -1;
      for (let ph = phase - 0.5; ph <= phase + 0.5; ph += 0.05) {
        const q = ((ph % P) + P) % P;
        const s = combScore(od, P, q);
        if (s > bs) { bs = s; bp = q; }
      }
      return { bpm, phase: bp, score: bs };
    };
    const fineAround = (center) => {
      let b = { bpm: center, phase: 0, score: -1 };
      for (let bpm = center - 1.0; bpm <= center + 1.0 + 1e-6; bpm += 0.02) {
        const r = bestPhase(od, (60 / bpm) * fps, 0.5);
        if (r.score > b.score) b = { bpm, phase: r.phase, score: r.score };
      }
      b = refine(b.bpm, b.phase);
      // 대부분의 곡은 정수 BPM → 거의 차이 없으면 정수로 맞춤
      const rounded = Math.round(b.bpm);
      if (rounded !== b.bpm && Math.abs(rounded - b.bpm) <= 0.2) {
        const r = refine(rounded, bestPhase(od, (60 / rounded) * fps, 0.25).phase);
        if (r.score >= b.score * 0.95) b = r;
      }
      return b;
    };
    const fines = (cands.length ? cands : [{ bpm: 120 }]).map((c) => fineAround(c.bpm));
    // 1순위 후보와 반/두 배 관계가 아닌 후보(3:4, 2:3 등)는 곡 전체 박 정렬 점수로 다시 비교.
    // 반/두 배 관계는 점수로 구분이 안 되므로 1차 순위(템포 선호도)를 따른다.
    let best = fines[0];
    for (const f of fines.slice(1)) {
      const r = f.bpm / best.bpm;
      const octave = Math.abs(r - 2) / 2 < 0.03 || Math.abs(r - 0.5) / 0.5 < 0.03;
      if (!octave && f.score > best.score * 1.03) best = f;
    }
    return {
      bpm: +best.bpm.toFixed(2),
      phaseFrame: best.phase,
      debug: fines.map((f) => ({ bpm: +f.bpm.toFixed(2), comb: +f.score.toFixed(3) })),
      // 첫 번째가 선택된 BPM, 나머지는 대안
      candidates: [best.bpm, ...cands.map((c) => c.bpm).filter((b) => Math.abs(b - best.bpm) > 1.5)].map((b) => +b.toFixed(1)),
    };
  }

  RP.analyzeAudio = async function (buffer, onProgress) {
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const nch = buffer.numberOfChannels;
    const mono = new Float32Array(len);
    for (let c = 0; c < nch; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += d[i] / nch;
    }

    // 파형 표시용 피크
    const peakBlock = 256;
    const peaks = new Float32Array(Math.ceil(len / peakBlock));
    let peakNorm = 0;
    for (let b = 0; b < peaks.length; b++) {
      let m = 0;
      const end = Math.min(len, (b + 1) * peakBlock);
      for (let i = b * peakBlock; i < end; i++) {
        const v = mono[i] < 0 ? -mono[i] : mono[i];
        if (v > m) m = v;
      }
      peaks[b] = m;
      if (m > peakNorm) peakNorm = m;
    }

    const fps = sr / HOP;
    const nFrames = Math.max(0, Math.floor((len - N) / HOP) + 1);
    const frameTime = (f) => (f * HOP + FRAME_LAG * N) / sr;
    const timeFrame = (t) => (t * sr - FRAME_LAG * N) / HOP;

    const fft = new RP.FFT(N);
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    const nb = N / 2;
    let prev = new Float32Array(nb);
    let cur = new Float32Array(nb);
    const binHz = sr / N;
    const bandRange = {};
    for (const k in BANDS) {
      const lo = Math.max(1, Math.round(BANDS[k][0] / binHz));
      const hi = Math.min(nb - 1, Math.round(BANDS[k][1] / binHz));
      bandRange[k] = [lo, Math.max(lo + 1, hi)];
    }
    const raw = {
      full: new Float32Array(nFrames),
      low: new Float32Array(nFrames),
      mid: new Float32Array(nFrames),
      high: new Float32Array(nFrames),
    };
    const rms = new Float32Array(nFrames);
    const scale = 1000 / (N / 4);

    for (let f = 0; f < nFrames; f++) {
      const off = f * HOP;
      let sumsq = 0;
      for (let i = 0; i < N; i++) {
        const s = mono[off + i];
        re[i] = s * win[i];
        im[i] = 0;
        sumsq += s * s;
      }
      rms[f] = Math.sqrt(sumsq / N);
      fft.transform(re, im);
      let full = 0;
      for (let k = 1; k < nb; k++) {
        cur[k] = Math.log1p(scale * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
        const d = cur[k] - prev[k];
        if (d > 0) full += d;
      }
      if (f > 0) {
        raw.full[f] = full / nb;
        for (const k in bandRange) {
          const [lo, hi] = bandRange[k];
          let s = 0;
          for (let b = lo; b < hi; b++) {
            const d = cur[b] - prev[b];
            if (d > 0) s += d;
          }
          raw[k][f] = s / (hi - lo);
        }
      }
      const t = prev; prev = cur; cur = t;
      if (f % 300 === 0) {
        if (onProgress) onProgress((0.85 * f) / nFrames, '스펙트럼 분석 중');
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (onProgress) onProgress(0.88, '템포 추정 중');
    await new Promise((r) => setTimeout(r, 0));

    const env = {};
    for (const k in raw) env[k] = postprocess(raw[k], fps);
    // 템포 추정용 곡선: 전체 + 저음 가중
    const od = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) od[i] = env.full[i] + 0.5 * env.low[i];

    const tempo = nFrames > 10 ? estimateTempo(od, fps) : { bpm: 120, phaseFrame: 0, candidates: [] };
    const period = 60 / tempo.bpm;
    let offset = frameTime(tempo.phaseFrame);
    offset = ((offset % period) + period) % period;

    // 마디 시작: 저음(킥)이 가장 강한 박 위치
    const beatsPerBar = 4;
    const bandAt = (arr, t) => {
      const fr = timeFrame(t);
      let m = 0;
      for (let d = -2; d <= 2; d++) m = Math.max(m, interp(arr, fr + d));
      return m;
    };
    const barScore = new Array(beatsPerBar).fill(0);
    for (let k = 0; offset + k * period < buffer.duration; k++) {
      barScore[k % beatsPerBar] += bandAt(env.low, offset + k * period);
    }
    let downbeat = 0;
    for (let i = 1; i < beatsPerBar; i++) if (barScore[i] > barScore[downbeat]) downbeat = i;

    if (onProgress) onProgress(0.94, '타격 지점 추출 중');
    await new Promise((r) => setTimeout(r, 0));

    const onsets = {
      low: pickPeaks(env.low, fps, frameTime),
      mid: pickPeaks(env.mid, fps, frameTime),
      high: pickPeaks(env.high, fps, frameTime),
    };

    // 에너지 곡선 (20Hz)
    const energyRate = 20;
    const sm = movingAverage(rms, Math.round(0.2 * fps));
    const nE = Math.ceil(buffer.duration * energyRate);
    const energy = new Float32Array(nE);
    let eMax = 1e-9;
    for (let i = 0; i < nE; i++) {
      energy[i] = interp(sm, timeFrame(i / energyRate)) || 0;
      if (energy[i] > eMax) eMax = energy[i];
    }
    for (let i = 0; i < nE; i++) energy[i] /= eMax;

    if (onProgress) onProgress(1, '완료');

    return {
      sampleRate: sr,
      duration: buffer.duration,
      fps,
      frameTime,
      timeFrame,
      peaks,
      peakBlock,
      peakNorm: peakNorm || 1,
      env,
      energy,
      energyRate,
      bpm: tempo.bpm,
      offset,
      beatsPerBar,
      downbeat,
      candidates: tempo.candidates,
      tempoDebug: tempo.debug,
      onsets,
      bandAt,
    };
  };

  // AI·외부 도구에 넘길 분석 데이터 (사용자가 보정한 박자 그리드 기준)
  RP.exportAnalysis = function (an, project) {
    const p = project;
    const r4 = (v) => +v.toFixed(4);
    const r3 = (v) => +v.toFixed(3);
    const grid = [];
    const spb = p.spb;
    const lastBeat = Math.floor(p.timeToBeat(an.duration));
    const firstBeat = Math.ceil(p.timeToBeat(0));
    for (let hb = firstBeat * 2; hb <= lastBeat * 2; hb++) {
      const beat = hb / 2;
      const t = p.beatToTime(beat);
      if (t < 0 || t > an.duration) continue;
      const bb = p.barBeat(beat);
      const ei = Math.min(an.energy.length - 1, Math.max(0, Math.round(t * an.energyRate)));
      grid.push({
        beat,
        t: r4(t),
        bar: bb.bar,
        beatInBar: +bb.beat.toFixed(2),
        low: r3(an.bandAt(an.env.low, t)),
        mid: r3(an.bandAt(an.env.mid, t)),
        high: r3(an.bandAt(an.env.high, t)),
        energy: r3(an.energy[ei] || 0),
      });
    }
    const eRate = 4;
    const energy = [];
    for (let i = 0; i * (1 / eRate) < an.duration; i++) {
      const idx = Math.min(an.energy.length - 1, Math.round((i / eRate) * an.energyRate));
      energy.push(r3(an.energy[idx] || 0));
    }
    return {
      format: 'parry-beat-analysis',
      version: 1,
      about: {
        설명: '리듬 패링 게임 패턴 제작용 음악 분석 데이터입니다. 시간 단위는 초, 박 단위는 beat입니다.',
        tempo: 'bpm과 offsetSec(0번 박의 시각)으로 박자 그리드가 정해집니다. t = offsetSec + beat * 60 / bpm',
        grid: '반 박 간격의 격자. low/mid/high는 그 순간 저음(킥·베이스)/중음(스네어·멜로디)/고음(하이햇·심벌) 타격 강도 0~1, energy는 전체 음량 0~1',
        onsets: '대역별 타격 지점 목록 [시각, 강도]. 박자 격자에서 벗어난 엇박·장식음도 포함됩니다.',
        energyCurve: '초당 4회 측정한 전체 음량 0~1. 구간(조용함/고조/클라이맥스) 판단에 씁니다.',
        noteTypes: '노트 종류: tap(단노트, 한 번 패링), hold(장노트, 누르고 유지), double(큰 노트, 두 번 연속), roll(연타), special(특수키와 동시에 패링). attack: melee(근거리) / ranged(원거리 투사체)',
      },
      song: { file: p.song.name, durationSec: r3(an.duration) },
      tempo: {
        bpm: p.grid.bpm,
        offsetSec: r4(p.grid.offset),
        beatsPerBar: p.grid.beatsPerBar,
        downbeatBeat: p.grid.downbeat,
        secPerBeat: r4(spb),
        autoDetectedBpm: an.bpm,
        bpmCandidates: an.candidates,
      },
      grid,
      onsets: {
        low: an.onsets.low.map((o) => [o.t, o.s]),
        mid: an.onsets.mid.map((o) => [o.t, o.s]),
        high: an.onsets.high.map((o) => [o.t, o.s]),
      },
      energyCurve: { rateHz: eRate, values: energy },
    };
  };
})();
