// @ts-check
import assert from 'node:assert/strict';
import { analyzeMotionBuffer, analyzeSafeZones, FRAME_H, FRAME_W, PLATFORM_SAFE_ZONES, resolveSafeZoneProfile } from '../src/lib/motion-probes.mjs';
import { estimateCircularPhase, extractBassOnsets, fitBeatGrid, parseScdetCuts, scoreBeatAlignment } from '../src/lib/rhythm-probe.mjs';
import { assessExpectations, classifyMediaFindings, parseDetectIntervals, parseFrameRate, parseLoudnormJson } from '../src/lib/media-scan.mjs';

export async function run() {
  // 1. Motion probes: static 5s video at 8fps -> 40 frames
  const fs = FRAME_W * FRAME_H;
  const staticBuf = new Uint8Array(40 * fs);
  staticBuf.fill(100);
  const staticOut = analyzeMotionBuffer(staticBuf);
  assert.equal(staticOut.ok, true);
  assert.ok(staticOut.metrics.staticSpanSec >= 4.0);
  assert.ok(staticOut.findings.some((f) => f.code === 'density.static_span'));

  // 2. Motion probes: noisy full-screen flicker -> crowded_area
  const noisyBuf = new Uint8Array(24 * fs);
  for (let f = 0; f < 24; f++) {
    noisyBuf.fill(f % 2 === 0 ? 20 : 220, f * fs, (f + 1) * fs);
  }
  const noisyOut = analyzeMotionBuffer(noisyBuf);
  assert.equal(noisyOut.ok, true);
  assert.ok(noisyOut.metrics.medianAreaShare > 0.33);
  assert.ok(noisyOut.findings.some((f) => f.code === 'motion.crowded_area'));

  // 3. Rhythm probe: synthetic 120 BPM (0.5s period) kick pulses over 10s at 8kHz
  const sr = 8000;
  const pcm = new Float32Array(sr * 10);
  for (let beat = 0; beat < 20; beat++) {
    const start = Math.round((0.1 + beat * 0.5) * sr);
    for (let k = 0; k < 400 && start + k < pcm.length; k++) {
      pcm[start + k] = Math.sin((2 * Math.PI * 60 * k) / sr) * Math.exp(-k / 120);
    }
  }
  const onsets = extractBassOnsets(pcm);
  const grid = fitBeatGrid(onsets);
  assert.ok(grid, 'Beat grid should fit synthetic 120 BPM pulses');
  assert.ok(Math.abs(grid.bpm - 120) < 2.0, `Expected ~120 BPM, got ${grid.bpm}`);

  const aligned = scoreBeatAlignment([1.1, 2.1, 3.6, 5.1], grid, 35);
  assert.ok(aligned.medianOffsetMs <= 35, `Expected median <= 35ms, got ${aligned.medianOffsetMs}`);

  // 4. Media scan helpers: unclosed blackdetect interval & NOT_CHECKED polarity
  const intervals = parseDetectIntervals('[blackdetect] black_start:4.5\n', 'black');
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].end, null);

  const exp = assessExpectations({ width: 1920, height: 1080, fps: 60, duration: 10, hasAudio: true }, {});
  assert.equal(exp.specs.length, 4);
  assert.ok(exp.specs.every((s) => s.status === 'NOT_CHECKED'));

  const ln = parseLoudnormJson('noise\n{\n"input_i": "-14.20",\n"input_tp": "-1.50",\n"input_lra": "4.20"\n}\n');
  assert.equal(ln.input_i, '-14.20');

  // 5. Black interval classification: fade-in vs extended opening vs full black vs short-video mid-black
  assert.equal(
    classifyMediaFindings({ hasVideo: true, duration: 8, black: [{ start: 0, end: 0.4, duration: 0.4 }] })[0].code,
    'black.fade_in',
  );
  assert.equal(
    classifyMediaFindings({ hasVideo: true, duration: 8, black: [{ start: 0, end: 2.5, duration: 2.5 }] })[0].code,
    'black.mid_film',
  );
  assert.equal(
    classifyMediaFindings({ hasVideo: true, duration: 10, black: [{ start: 0, end: 10, duration: 10 }] })[0].code,
    'black.mid_film',
  );
  assert.equal(
    classifyMediaFindings({ hasVideo: true, duration: 1.5, black: [{ start: 0.6, end: 0.9, duration: 0.3 }] })[0].code,
    'black.mid_film',
  );

  // 6. Frame rate 0/0 fallback & scdet / circular phase
  assert.equal(parseFrameRate('0/0'), 0);
  assert.equal(parseFrameRate('60000/1001').toFixed(2), '59.94');

  const scuts = parseScdetCuts(
    '[scdet] lavfi.scd.score: 48.4, lavfi.scd.time: 0.483\n[scdet] lavfi.scd.score: 32.1, lavfi.scd.time: 0.967\n',
  );
  assert.deepEqual(scuts.map((c) => c.t), [0.483, 0.967]);

  const phase = estimateCircularPhase([0.02, 0.5, 1.0, 1.5, 2.0, 2.5], 0.5);
  assert.ok(phase < 0.03 || phase > 0.47, `Expected circular phase near 0, got ${phase}`);

  // 7. Safe-zone probe: portrait 9:16 clean vs bottom 20% intrusion
  const cleanPortrait = analyzeSafeZones(staticBuf, { profile: 'portrait' });
  assert.equal(cleanPortrait.findings.length, 0);

  const intrudedBuf = new Uint8Array(24 * fs);
  intrudedBuf.fill(20);
  // Draw high-contrast striped bar in bottom 15% of frame (y >= 0.85 * FRAME_H)
  for (let f = 0; f < 24; f++) {
    const base = f * fs;
    for (let y = Math.round(0.85 * FRAME_H); y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        intrudedBuf[base + y * FRAME_W + x] = x % 2 === 0 ? 240 : 20;
      }
    }
  }
  const intrudedOut = analyzeSafeZones(intrudedBuf, { profile: 'portrait' });
  assert.ok(intrudedOut.findings.some((f) => f.code === 'layout.safe_zone_intrusion'));
  assert.equal(intrudedOut.zones.bottom.intruded, true);

  // 7. Platform safe-zone presets override mode='none' and check platform-specific regions
  assert.ok(PLATFORM_SAFE_ZONES.tiktok && PLATFORM_SAFE_ZONES.youtube && PLATFORM_SAFE_ZONES.bilibili);
  assert.equal(resolveSafeZoneProfile('none', 1080, 1920, 'tiktok'), 'tiktok');
  const ytOut = analyzeSafeZones(intrudedBuf, { profile: 'youtube' });
  assert.equal(ytOut.profile, 'youtube');
  assert.equal(ytOut.zones.bottom.intruded, true);
  assert.equal(ytOut.zones.bottom_right.intruded, true);
}
