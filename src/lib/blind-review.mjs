// @ts-check
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, link, mkdir, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson, ffmpegArgv, runAsync, spawnCommand } from './proc.mjs';
import { probeMediaInfoAsync } from './media-scan.mjs';

const CHECK_KEYS = ['question', 'causality', 'mapping', 'conclusion'];
const WORKER_PATH = fileURLToPath(new URL('./blind-worker.mjs', import.meta.url));
const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function assertValidRequestId(requestId) {
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
    throw new Error(`Invalid requestId "${requestId}": must match ${REQUEST_ID_RE}`);
  }
  return requestId;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err?.code === 'EPERM'; }
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function readJsonSafe(filePath) {
  try { return JSON.parse(await readFile(filePath, 'utf8')); }
  catch { return null; }
}

export function reviewRootDir(workDir = process.cwd()) {
  return path.join(path.resolve(workDir), '.video-qa', 'reviews');
}

export function harnessRegistryDir() {
  return process.env.VIDEO_QA_HARNESS_DIR || path.join(homedir(), '.video-qa', 'harnesses');
}

/**
 * Load external reviewer harnesses if registered in ~/.video-qa/harnesses.
 */
export async function listExternalHarnesses() {
  const dir = harnessRegistryDir();
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const list = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const data = await readJsonSafe(path.join(dir, ent.name));
    if (data && typeof data.id === 'string' && typeof data.command === 'string') {
      list.push(data);
    }
  }
  return list.sort((a, b) => a.id.localeCompare(b.id));
}

async function generateFrameStripAsync(videoPath, outPath, { duration, cols, rows, windowSec }) {
  const count = cols * rows;
  const span = Math.max(0.2, windowSec ? Math.min(duration, windowSec) : duration);
  const fpsExpr = (count / span).toFixed(4);
  const vf = `fps=${fpsExpr},scale=320:-1,tile=${cols}x${rows}`;
  const args = [
    ...ffmpegArgv(), '-y', '-v', 'error',
    ...(windowSec ? ['-t', span.toFixed(3)] : []),
    '-i', videoPath, '-frames:v', '1', '-vf', vf, outPath,
  ];
  const r = await runAsync(args, { maxBuffer: 1 << 26 });
  if (r.status !== 0 || !existsSync(outPath)) {
    throw new Error(`Failed to generate ${path.basename(outPath)}: ${(r.stderr || '').trim()}`);
  }
  const timestamps = Array.from({ length: count }, (_, i) => Number((((i + 0.5) / count) * span).toFixed(2)));
  return timestamps;
}

/**
 * Stage 1: Prepare an anonymous blind review package (or dispatch external CLI worker).
 */
export async function prepareBlindReview(opts) {
  const videoPath = path.resolve(opts.video_path);
  if (!existsSync(videoPath)) throw new Error(`Video not found: ${videoPath}`);

  const info = await probeMediaInfoAsync(videoPath);
  if (!info.hasVideo || !(info.duration > 0)) {
    throw new Error('Input file has no valid video stream or duration');
  }

  const requestId = assertValidRequestId(opts.requestId || randomUUID());
  const workDir = opts.work_dir || path.dirname(videoPath);
  const jobDir = path.join(reviewRootDir(workDir), requestId);
  await mkdir(jobDir, { recursive: true });

  const ext = path.extname(videoPath) || '.mp4';
  const candidatePath = path.join(jobDir, `candidate${ext}`);
  await link(videoPath, candidatePath).catch(() => copyFile(videoPath, candidatePath));
  const sha256 = await sha256File(candidatePath);

  const harnesses = await listExternalHarnesses();
  let mode = opts.mode || 'auto';
  if (mode === 'auto') {
    mode = harnesses.length > 0 && opts.reviewer ? 'external' : 'pack';
  }

  const job = {
    protocol: 'video-qa.blind/1',
    requestId,
    mode,
    audience: opts.audience || 'First-time viewer unfamiliar with the topic',
    sourceVideo: videoPath,
    candidatePath,
    sha256,
    duration: Number(info.duration.toFixed(3)),
    hasAudio: info.hasAudio,
    createdAt: new Date().toISOString(),
  };

  if (mode === 'external') {
    const capable = harnesses.filter((h) => (!info.hasAudio || h.audio) && (!opts.reviewer || h.id === opts.reviewer));
    if (!capable.length) {
      throw new Error('No eligible external reviewer harness registered in ' + harnessRegistryDir());
    }
    job.peer = capable[0];
    await atomicWriteJson(path.join(jobDir, 'job.json'), job);

    const child = spawnCommand(process.execPath, [WORKER_PATH, jobDir], {
      cwd: jobDir,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref();
    await atomicWriteJson(path.join(jobDir, 'worker.json'), {
      pid: child.pid,
      startedAt: new Date().toISOString(),
    });
    return {
      requestId,
      mode: 'external',
      status: 'running',
      jobDir,
      sha256,
      reviewer: job.peer.id,
    };
  }

  // Zero-config "pack" mode for host subagent blind review
  const openingPath = path.join(jobDir, 'opening_0_3s.jpg');
  const contactPath = path.join(jobDir, 'contact_sheet.jpg');
  const [openingTimestamps, contactTimestamps] = await Promise.all([
    generateFrameStripAsync(candidatePath, openingPath, {
      duration: info.duration,
      cols: 6,
      rows: 1,
      windowSec: 3.0,
    }),
    generateFrameStripAsync(candidatePath, contactPath, {
      duration: info.duration,
      cols: 4,
      rows: 3,
      windowSec: null,
    }),
  ]);

  job.artifacts = {
    opening_0_3s: { path: openingPath, timestamps_sec: openingTimestamps },
    contact_sheet: { path: contactPath, timestamps_sec: contactTimestamps },
  };
  await atomicWriteJson(path.join(jobDir, 'job.json'), job);

  const blindInstructions = [
    `You are an independent BLIND reviewer for an anonymous video (${job.duration}s, audio=${job.hasAudio ? 'yes' : 'no'}).`,
    `Target audience: ${job.audience}.`,
    `Inspect ONLY the anonymous artifacts below without reading project scripts, briefs, or source code:`,
    `1. Opening 0-3s strip: ${openingPath} (timestamps: ${openingTimestamps.join(', ')}s)`,
    `2. Full contact sheet (4x3): ${contactPath} (timestamps: ${contactTimestamps.join(', ')}s)`,
    `Return blind_report JSON: { impression: string, hook_clarity: string, observations: [{ second: number, observation: string }] }`,
    `Then call review_blind(action="verify", requestId="${requestId}", work_dir="${workDir}", blind_report=..., checks=...) with script/brief/facts.`,
  ].join('\n');

  return {
    requestId,
    mode: 'pack',
    status: 'awaiting_blind_review',
    jobDir,
    sha256,
    duration: job.duration,
    hasAudio: job.hasAudio,
    artifacts: job.artifacts,
    blind_instructions: blindInstructions,
  };
}

/**
 * Stage 2: Verify SHA-256 integrity, seal blind.json, validate 4 narrative checks, seal result.json.
 */
export async function verifyBlindReview(opts) {
  const requestId = assertValidRequestId(opts.requestId);
  const workDir = opts.work_dir || process.cwd();
  const jobDir = path.join(reviewRootDir(workDir), requestId);
  const job = await readJsonSafe(path.join(jobDir, 'job.json'));
  if (!job) throw new Error(`Blind review job not found: ${requestId}`);

  // Verify candidate integrity
  if (!existsSync(job.candidatePath)) {
    throw new Error('Candidate video missing from review directory');
  }
  const currentHash = await sha256File(job.candidatePath);
  if (currentHash !== job.sha256) {
    throw new Error(`Candidate SHA-256 mismatch (expected ${job.sha256}, got ${currentHash})`);
  }

  const blind = opts.blind_report;
  if (!blind || typeof blind !== 'object') {
    throw new Error('blind_report object is required for verify');
  }
  if (typeof blind.impression !== 'string' || !blind.impression.trim()) {
    throw new Error('blind_report.impression must be a non-empty string');
  }
  if (!Array.isArray(blind.observations) || blind.observations.length === 0) {
    throw new Error('blind_report.observations must contain at least one timestamped observation');
  }
  for (const obs of blind.observations) {
    if (!Number.isFinite(obs?.second) || obs.second < 0 || obs.second > job.duration) {
      throw new Error(`Observation second ${obs?.second} out of range [0, ${job.duration}]`);
    }
    if (typeof obs?.observation !== 'string' || !obs.observation.trim()) {
      throw new Error('Each observation must include a non-empty observation string');
    }
  }

  const sealedBlind = {
    protocol: job.protocol,
    requestId,
    sha256: job.sha256,
    sealedAt: new Date().toISOString(),
    ...blind,
  };
  await atomicWriteJson(path.join(jobDir, 'blind.json'), sealedBlind);

  const checks = opts.checks;
  if (!checks || typeof checks !== 'object') {
    throw new Error('checks object (question, causality, mapping, conclusion) is required');
  }
  const normalizedChecks = {};
  for (const key of CHECK_KEYS) {
    const c = checks[key];
    if (!c || !['pass', 'revise', 'pending'].includes(c.status)) {
      throw new Error(`checks.${key}.status must be pass | revise | pending`);
    }
    if (typeof c.evidence !== 'string' || !c.evidence.trim()) {
      throw new Error(`checks.${key}.evidence must be a non-empty string`);
    }
    normalizedChecks[key] = {
      status: c.status,
      evidence: c.evidence.trim(),
      ...(Number.isFinite(c.second) ? { second: c.second } : {}),
    };
  }

  const statuses = CHECK_KEYS.map((k) => normalizedChecks[k].status);
  const overall = statuses.includes('revise') ? 'revise' : (statuses.includes('pending') ? 'pending' : 'pass');

  const result = {
    protocol: job.protocol,
    requestId,
    status: overall,
    sha256: job.sha256,
    script_or_brief_path: opts.script_or_brief_path ?? null,
    facts_path: opts.facts_path ?? null,
    checks: normalizedChecks,
    verifiedAt: new Date().toISOString(),
  };
  await atomicWriteJson(path.join(jobDir, 'result.json'), result);
  return result;
}

/**
 * Query blind review status.
 */
export async function getBlindReviewStatus(opts) {
  const requestId = assertValidRequestId(opts.requestId);
  const workDir = opts.work_dir || process.cwd();
  const jobDir = path.join(reviewRootDir(workDir), requestId);
  const job = await readJsonSafe(path.join(jobDir, 'job.json'));
  if (!job) return { requestId, status: 'not_found' };

  const result = await readJsonSafe(path.join(jobDir, 'result.json'));
  if (result) {
    const currentHash = await sha256File(job.candidatePath).catch(() => null);
    if (currentHash !== job.sha256) {
      return { requestId, status: 'invalidated', reason: 'Candidate file changed or missing after review' };
    }
    return result;
  }

  const blind = await readJsonSafe(path.join(jobDir, 'blind.json'));
  if (job.mode === 'external') {
    const worker = await readJsonSafe(path.join(jobDir, 'worker.json'));
    if (worker?.pid && !isProcessAlive(worker.pid)) {
      if (blind) {
        return { requestId, mode: 'external', status: 'blind_sealed_awaiting_verify', hasBlind: true };
      }
      return { requestId, status: 'pending', reason: 'External worker exited without sealing blind.json' };
    }
    return { requestId, mode: 'external', status: 'running', hasBlind: Boolean(blind) };
  }

  return {
    requestId,
    mode: 'pack',
    status: blind ? 'blind_sealed_awaiting_verify' : 'awaiting_blind_review',
    artifacts: job.artifacts,
  };
}

/**
 * Read anonymous blind review JPEG artifacts as MCP image content blocks.
 * @param {{ opening_0_3s?: { path?: string }, contact_sheet?: { path?: string } } | null | undefined} artifacts
 * @returns {Promise<Array<{ type: 'image', mimeType: 'image/jpeg', data: string }>>}
 */
export async function readBlindArtifactImages(artifacts) {
  const paths = [artifacts?.opening_0_3s?.path, artifacts?.contact_sheet?.path].filter(
    (p) => typeof p === 'string' && existsSync(p),
  );
  /** @type {Array<{ type: 'image', mimeType: 'image/jpeg', data: string }>} */
  const blocks = [];
  for (const imgPath of paths) {
    const buf = await readFile(imgPath);
    blocks.push({ type: 'image', mimeType: 'image/jpeg', data: buf.toString('base64') });
  }
  return blocks;
}
