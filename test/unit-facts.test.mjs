// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyFactsAgainstFiles } from '../src/lib/facts-probe.mjs';

export async function run() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'vqa-facts-'));
  try {
    const factsPath = path.join(tmp, 'FACTS.md');
    writeFileSync(
      factsPath,
      '# Facts\n- Base rate: 0.6%\n- Soft pity starts at 74 pulls\n- Sample size: 10,000 trials\n',
      'utf8',
    );

    const srtPath = path.join(tmp, 'captions.srt');
    writeFileSync(
      srtPath,
      [
        '1',
        '00:00:00,000 --> 00:00:03,500',
        'The base rate is only 0.6% and soft pity begins at 74 pulls.',
        '',
        '2',
        '00:00:03,500 --> 00:00:06,200',
        'Across 10,000 trials, the worst outlier hit 99%!',
        '',
      ].join('\n'),
      'utf8',
    );

    const tsxPath = path.join(tmp, 'Chart.tsx');
    writeFileSync(
      tsxPath,
      [
        'export const Chart = () => (',
        '  <div style={{ width: 1920, height: 1080 }} durationInFrames={150}>',
        '    <h1>0.6% base rate</h1>',
        '    <p>{"Across 10,000 trials"}</p>',
        '  </div>',
        ');',
        'export const meta = { caption: "99% faster!" };',
      ].join('\n'),
      'utf8',
    );
    const pyPath = path.join(tmp, 'scene.py');
    writeFileSync(pyPath, 'class Demo(Scene):\n    def construct(self):\n        t = Text("0.6% rate", font_size=48)\n', 'utf8');
    const rsPath = path.join(tmp, 'scene.rs');
    writeFileSync(rsPath, 'fn main() {}\n', 'utf8');

    const res = verifyFactsAgainstFiles(factsPath, [srtPath, tsxPath, pyPath, rsPath]);
    // SRT cue numbers (1, 2) and timestamps (00:00:03,500) + TSX/PY style/props (1920, 1080, 150, 48) must NOT trigger false positives!
    assert.equal(res.verified_count, 6, '0.6%, 74, 10,000 (srt) + 0.6%, 10,000 (tsx) + 0.6% (py) should all verify');
    assert.equal(res.unverified_count, 2, '99% in srt and 99% in Chart.tsx caption should be flagged');
    assert.equal(res.unverified[0].token, '99%');
    assert.equal(res.unverified[0].line, 7);
    assert.equal(res.scanned_code_files.length, 2);
    assert.deepEqual(res.scanned_code_files, [tsxPath, pyPath]);
    assert.equal(res.unchecked_files.length, 1);
    assert.equal(res.unchecked_files[0].path, rsPath);

    // Boundary & unit-aware checks: dates, hyphen ranges, IDs, word-initial m/b, and unit mismatch
    const edgeFacts = path.join(tmp, 'EDGE_FACTS.md');
    writeFileSync(
      edgeFacts,
      '# Edge Facts\n- Latency: 50 ms\n- Model count: 100 models\n- Trials: 10,000 benchmarks\n- Window: 10-20%\n- Date: 2026-12-06\n',
      'utf8',
    );
    const edgeSrt = path.join(tmp, 'edge.srt');
    writeFileSync(
      edgeSrt,
      [
        '1',
        '00:00:00,000 --> 00:00:03,000',
        'On 2026-12-06, UTF-8 ran 100 models across 10,000 benchmarks in 10-20% time.',
        '',
        '2',
        '00:00:03,000 --> 00:00:06,000',
        'Latency dropped by 50% and saved 50亿 tokens!',
        '',
      ].join('\n'),
      'utf8',
    );
    const edgeRes = verifyFactsAgainstFiles(edgeFacts, [edgeSrt]);
    assert.deepEqual(
      edgeRes.unverified.map((u) => u.token),
      ['50%', '50亿'],
      `Expected only unit-mismatched 50% and 50亿 to fail, got: ${JSON.stringify(edgeRes.unverified)}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
