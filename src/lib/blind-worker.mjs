// @ts-check
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson, spawnCommand, terminate } from './proc.mjs';

const jobDir = process.argv[2];
if (!jobDir) process.exit(2);

async function runExternalPeer(peer, payload) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnCommand(peer.command, peer.args ?? [], {
        cwd: jobDir,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return reject(err);
    }

    const chunks = [];
    const errChunks = [];
    const timer = setTimeout(() => {
      terminate(child);
      reject(new Error('External reviewer timed out'));
    }, 15 * 60 * 1000);

    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const tail = Buffer.concat(errChunks).toString('utf8').slice(-1000).trim();
        return reject(new Error(`Reviewer exit ${code}${tail ? ': ' + tail : ''}`));
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')));
      } catch (err) {
        reject(new Error(`Invalid JSON from external reviewer: ${err.message}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

const CHECK_KEYS = ['question', 'causality', 'mapping', 'conclusion'];

function hasValidNarrativeChecks(checks) {
  if (!checks || typeof checks !== 'object') return false;
  return CHECK_KEYS.every((k) => {
    const c = checks[k];
    return c && ['pass', 'revise', 'pending'].includes(c.status) && typeof c.evidence === 'string' && c.evidence.trim().length > 0;
  });
}

try {
  const job = JSON.parse(await readFile(path.join(jobDir, 'job.json'), 'utf8'));
  const blind = await runExternalPeer(job.peer, {
    stage: 'blind',
    candidate: job.candidatePath,
    duration: job.duration,
    audio: job.hasAudio,
    audience: job.audience,
    sha256: job.sha256,
  });
  await atomicWriteJson(path.join(jobDir, 'blind.json'), blind);
  if (hasValidNarrativeChecks(blind.checks)) {
    const statuses = CHECK_KEYS.map((k) => blind.checks[k].status);
    const overall = statuses.includes('revise') ? 'revise' : (statuses.includes('pending') ? 'pending' : 'pass');
    await atomicWriteJson(path.join(jobDir, 'result.json'), {
      protocol: job.protocol,
      requestId: job.requestId,
      status: overall,
      reviewer: job.peer.id,
      sha256: job.sha256,
      checks: blind.checks,
      blind,
      verifiedAt: new Date().toISOString(),
    });
  }
} catch (err) {
  await atomicWriteJson(path.join(jobDir, 'result.json'), {
    status: 'pending',
    reason: err.message,
    failedAt: new Date().toISOString(),
  }).catch(() => {});
  process.exitCode = 1;
}
