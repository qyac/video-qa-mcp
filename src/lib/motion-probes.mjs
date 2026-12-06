// @ts-check
import { ffmpegArgv, runAsync, runSync } from './proc.mjs';

export const MOTION_FPS = 8;
export const DENSITY_FPS = 4;
export const FRAME_W = 480;
export const FRAME_H = 270;
export const STATIC_DIFF = 0.30;

/**
 * Compute changed grid cells between two grayscale frames.
 * @param {Uint8Array} prev
 * @param {Uint8Array} cur
 * @param {number} [w]
 * @param {number} [h]
 * @param {number} [cell]
 * @param {number} [thr]
 */
export function cellMask(prev, cur, w = FRAME_W, h = FRAME_H, cell = 8, thr = 12) {
  const cols = Math.floor(w / cell);
  const rows = Math.floor(h / cell);
  const mask = new Uint8Array(cols * rows);
  let changed = 0;
  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      let sum = 0;
      let count = 0;
      for (let y = ry * cell; y < (ry + 1) * cell; y++) {
        const base = y * w + rx * cell;
        for (let x = 0; x < cell; x++) {
          sum += Math.abs(cur[base + x] - prev[base + x]);
          count++;
        }
      }
      if (sum / Math.max(1, count) > thr) {
        mask[ry * cols + rx] = 1;
        changed++;
      }
    }
  }
  return { cols, rows, mask, share: changed / Math.max(1, cols * rows) };
}

/**
 * Count 8-connected components in a binary cell mask.
 * @param {Uint8Array} mask
 * @param {number} cols
 * @param {number} rows
 */
export function countConnectedBlocks(mask, cols, rows) {
  const seen = new Uint8Array(cols * rows);
  const q = new Int32Array(cols * rows);
  let blocks = 0;
  for (let i = 0; i < cols * rows; i++) {
    if (!mask[i] || seen[i]) continue;
    blocks++;
    let head = 0;
    let tail = 0;
    q[tail++] = i;
    seen[i] = 1;
    while (head < tail) {
      const idx = q[head++];
      const x = idx % cols;
      const y = (idx / cols) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const ni = ny * cols + nx;
          if (mask[ni] && !seen[ni]) {
            seen[ni] = 1;
            q[tail++] = ni;
          }
        }
      }
    }
  }
  return blocks;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Analyze an in-memory buffer of 8fps grayscale frames (480x270 by default) in one pass:
 *   - 8fps concurrency (1/3 changed area share + connected moving clusters)
 *   - 4fps even-frame sampling for event density (static span + sparse 2s windows) & C7 drift CV
 *
 * @param {Uint8Array} rawGray
 * @param {{ w?: number, h?: number, fps?: number, cell?: number, thr?: number,
 *           maxStaticSec?: number, maxSparseRatio?: number, maxAreaShare?: number,
 *           maxBlocks?: number, minMotionCv?: number }} [opts]
 */
export function analyzeMotionBuffer(rawGray, opts = {}) {
  const w = opts.w ?? FRAME_W;
  const h = opts.h ?? FRAME_H;
  const fps = opts.fps ?? MOTION_FPS;
  const cell = opts.cell ?? 8;
  const thr = opts.thr ?? 12;
  const maxStaticSec = opts.maxStaticSec ?? 3.5;
  const maxSparseRatio = opts.maxSparseRatio ?? 0.25;
  const maxAreaShare = opts.maxAreaShare ?? 0.33;
  const maxBlocks = opts.maxBlocks ?? 6;
  const minMotionCv = opts.minMotionCv ?? 0.30;

  const frameSize = w * h;
  const n = Math.floor(rawGray.length / frameSize);
  if (n < 16) {
    return { ok: false, reason: 'INSUFFICIENT_FRAMES', frames: n, metrics: null, findings: [] };
  }

  // 1. 8fps concurrency metrics
  const shares = [];
  const blockCounts = [];
  for (let i = 1; i < n; i++) {
    const prev = rawGray.subarray((i - 1) * frameSize, i * frameSize);
    const cur = rawGray.subarray(i * frameSize, (i + 1) * frameSize);
    const { cols, rows, mask, share } = cellMask(prev, cur, w, h, cell, thr);
    shares.push(share);
    blockCounts.push(countConnectedBlocks(mask, cols, rows));
  }
  const medianAreaShare = median(shares);
  const medianBlocks = median(blockCounts);

  // 2. 4fps sub-sampled frame-diff series (even frames when fps=8)
  const stride = Math.max(1, Math.round(fps / DENSITY_FPS));
  const subDiff = [];
  let prevSub = 0;
  for (let i = stride; i < n; i += stride) {
    const a = prevSub * frameSize;
    const b = i * frameSize;
    let sum = 0;
    let cnt = 0;
    for (let k = 0; k < frameSize; k += 5) {
      sum += Math.abs(rawGray[b + k] - rawGray[a + k]);
      cnt++;
    }
    subDiff.push(sum / Math.max(1, cnt));
    prevSub = i;
  }

  const effFps = fps / stride;
  const meanDiff = subDiff.reduce((a, b) => a + b, 0) / Math.max(1, subDiff.length);
  const sdDiff = Math.sqrt(subDiff.reduce((a, b) => a + (b - meanDiff) ** 2, 0) / Math.max(1, subDiff.length));
  const motionCv = meanDiff > 0 ? sdDiff / meanDiff : 0;

  let run = 0;
  let worstRun = 0;
  let worstAt = 0;
  for (let i = 0; i < subDiff.length; i++) {
    if (subDiff[i] < STATIC_DIFF) {
      run++;
      if (run > worstRun) {
        worstRun = run;
        worstAt = (i - run + 1) / effFps;
      }
    } else {
      run = 0;
    }
  }
  const staticSpanSec = worstRun / effFps;

  const winFrames = Math.max(1, Math.round(2 * effFps));
  const windows = [];
  for (let i = 0; i + winFrames <= subDiff.length; i += winFrames) {
    let s = 0;
    for (let k = 0; k < winFrames; k++) s += subDiff[i + k];
    windows.push(s / winFrames);
  }
  const sparseWindows = windows.filter((v) => v < meanDiff * 0.5).length;
  const sparseRatio = windows.length ? sparseWindows / windows.length : 0;

  const findings = [];
  if (staticSpanSec > maxStaticSec) {
    findings.push({
      code: 'density.static_span',
      at: Number(worstAt.toFixed(2)),
      message: `Static span ${staticSpanSec.toFixed(2)}s at ${worstAt.toFixed(2)}s exceeds ${maxStaticSec}s`,
    });
  }
  if (windows.length >= 2 && sparseRatio > maxSparseRatio) {
    findings.push({
      code: 'density.sparse_windows',
      at: null,
      message: `${Math.round(sparseRatio * 100)}% of 2s windows have low motion (> ${Math.round(maxSparseRatio * 100)}%)`,
    });
  }
  if (medianAreaShare > maxAreaShare) {
    findings.push({
      code: 'motion.crowded_area',
      at: null,
      message: `Median changed screen area ${Math.round(medianAreaShare * 100)}% exceeds ${Math.round(maxAreaShare * 100)}%`,
    });
  }
  if (medianBlocks > maxBlocks) {
    findings.push({
      code: 'motion.crowded_blocks',
      at: null,
      message: `Median simultaneous moving clusters ${medianBlocks} exceeds ${maxBlocks}`,
    });
  }
  // Only flag uniform drift when video actually has continuous movement (meanDiff >= STATIC_DIFF)
  if (meanDiff >= STATIC_DIFF && motionCv < minMotionCv) {
    findings.push({
      code: 'motion.uniform_drift',
      at: null,
      message: `Frame-diff CV ${motionCv.toFixed(2)} < ${minMotionCv} (uniform drift without punctuation)`,
    });
  }

  return {
    ok: true,
    frames: n,
    metrics: {
      staticSpanSec: Number(staticSpanSec.toFixed(2)),
      worstStaticAtSec: Number(worstAt.toFixed(2)),
      sparseWindowRatio: Number(sparseRatio.toFixed(3)),
      medianAreaShare: Number(medianAreaShare.toFixed(3)),
      medianMovingBlocks: medianBlocks,
      meanFrameDiff: Number(meanDiff.toFixed(3)),
      motionCv: Number(motionCv.toFixed(3)),
    },
    findings,
  };
}

/**
 * Decode a video once at 8fps 480x270 gray and run all motion/density probes.
 * @param {string} file
 * @param {Parameters<typeof analyzeMotionBuffer>[1]} [opts]
 */
export function runMotionProbes(file, opts = {}) {
  const r = runSync([
    ...ffmpegArgv(), '-v', 'error', '-i', file,
    '-vf', `fps=${MOTION_FPS},scale=${FRAME_W}:${FRAME_H}`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], { maxBuffer: 1 << 30 });
  if (r.status !== 0) {
    return { ok: false, reason: 'FFMPEG_DECODE_FAILED', frames: 0, metrics: null, findings: [] };
  }
  return analyzeMotionBuffer(r.stdoutBuf, opts);
}

/**
 * Asynchronously decode a video once at 8fps 480x270 gray and run all motion/density probes.
 * @param {string} file
 * @param {Parameters<typeof analyzeMotionBuffer>[1]} [opts]
 */
export async function runMotionProbesAsync(file, opts = {}) {
  const r = await runAsync([
    ...ffmpegArgv(), '-v', 'error', '-i', file,
    '-vf', `fps=${MOTION_FPS},scale=${FRAME_W}:${FRAME_H}`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], { maxBuffer: 1 << 30 });
  if (r.status !== 0) {
    return { ok: false, reason: 'FFMPEG_DECODE_FAILED', frames: 0, metrics: null, findings: [] };
  }
  return analyzeMotionBuffer(r.stdoutBuf, opts);
}
