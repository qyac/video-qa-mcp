// @ts-check
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ffmpegArgv, runSync } from '../../src/lib/proc.mjs';
import { dispatchToolCall } from '../../src/mcp-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FACTS = path.join(HERE, 'FACTS.md');

const tmp = mkdtempSync(path.join(tmpdir(), 'vqa-demo-'));
try {
  const ff = ffmpegArgv();
  const beforeMp4 = path.join(tmp, 'before-slop.mp4');
  const afterMp4 = path.join(tmp, 'after-fixed.mp4');
  const beforeSrt = path.join(tmp, 'before.srt');
  const afterSrt = path.join(tmp, 'after.srt');

  // Before: 1.5s color + 1s black flash + 4.5s frozen slide + silent audio + hallucinated 99% stat
  runSync([
    ...ff, '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=steelblue:s=640x360:r=24:d=1.5',
    '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=1.0',
    '-f', 'lavfi', '-i', 'color=c=teal:s=640x360:r=24:d=4.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=7.0',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', beforeMp4,
  ]);
  writeFileSync(beforeSrt, '1\n00:00:00,000 --> 00:00:04,000\nOur engine is 99% faster in every benchmark!\n', 'utf8');

  // After: punctuated 0.5s cuts + audible 120 BPM audio + verified 70% fact
  runSync([
    ...ff, '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=orange:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=green:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=yellow:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=cyan:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=magenta:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=purple:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=4.0',
    '-filter_complex', '[0:v][1:v][2:v][3:v][4:v][5:v][6:v][7:v]concat=n=8:v=1:a=0[v];[8:a]volume=\'if(lt(mod(t,0.5),0.08),0.7,0.08)\':eval=frame[a]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', afterMp4,
  ]);
  writeFileSync(afterSrt, '1\n00:00:00,000 --> 00:00:04,000\nMemory reduction reached 70% at 24.0 fps.\n', 'utf8');

  const beforeQa = await dispatchToolCall('qa_video', { video_path: beforeMp4, strict: true });
  const beforeFacts = await dispatchToolCall('qa_facts', { facts_path: FACTS, target_paths: [beforeSrt] });

  const afterQa = await dispatchToolCall('qa_video', {
    video_path: afterMp4,
    expect_size: '640x360',
    expect_fps: 24,
    expect_audio: 'required',
    strict: true,
  });
  const afterFacts = await dispatchToolCall('qa_facts', { facts_path: FACTS, target_paths: [afterSrt] });

  console.log('=== BEFORE (AI Slop Draft) ===');
  console.log('qa_video ok:', beforeQa.ok, '| findings:', beforeQa.findings.map((f) => `${f.code}@${f.at ?? '-'}`));
  console.log('qa_facts ok:', beforeFacts.ok, '| unverified:', beforeFacts.unverified.map((u) => u.token));

  console.log('\n=== AFTER (Fixed Cut) ===');
  console.log('qa_video ok:', afterQa.ok, '| reflex active:', afterQa.tiers.reflex.active);
  console.log('qa_facts ok:', afterFacts.ok, '| verified:', afterFacts.verified_count);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
