// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadExternalReport } from '../src/lib/external-reports.mjs';

export async function run() {
  const tmp = mkdtempSync(path.join(tmpdir(), 'vqa-ext-'));
  try {
    // 1. Missing report -> external.invalid_report (floor)
    const missing = loadExternalReport(path.join(tmp, 'does-not-exist.json'));
    assert.equal(missing.ok, false);
    assert.equal(missing.findings[0].code, 'external.invalid_report');

    // 2. Corrupt JSON -> external.invalid_report
    const badJson = path.join(tmp, 'bad.json');
    writeFileSync(badJson, '{not valid', 'utf8');
    assert.equal(loadExternalReport(badJson).findings[0].code, 'external.invalid_report');

    // 3. Unrecognized JSON -> external.invalid_report
    const unknown = path.join(tmp, 'unknown.json');
    writeFileSync(unknown, JSON.stringify({ hello: 'world' }), 'utf8');
    assert.equal(loadExternalReport(unknown).findings[0].code, 'external.invalid_report');

    // 4. raea check -o check.json
    const raeaPath = path.join(tmp, 'raea-check.json');
    writeFileSync(raeaPath, JSON.stringify({
      file: 'main.raea',
      fps: 30,
      passed: ['text.truncation', 'motion.bounds'],
      findings: [
        {
          check: 'text.contrast',
          level: 'error',
          about: [{ name: 'HeroTitle', key: 'hero' }],
          frames: [60, 120],
          says: 'Contrast ratio 2.4:1 < 4.5:1',
          measure: '2.4:1',
          fix: 'Darken background',
          by: 'wcag-aa',
        },
        {
          check: 'motion.jerk',
          level: 'warn',
          frames: [150, 180],
          says: 'High jerk at transition',
          by: 'motion-probe',
        },
        {
          check: 'craft.hint',
          level: 'note',
          frames: null,
          says: 'Consider subtle vignette',
          by: 'craft',
        },
      ],
    }), 'utf8');

    const raeaRes = loadExternalReport(raeaPath);
    assert.equal(raeaRes.engine, 'raea');
    assert.equal(raeaRes.ok, false);
    assert.deepEqual(raeaRes.summary, { error: 1, warn: 1, note: 1, passed: 2 });
    assert.equal(raeaRes.findings[0].code, 'external.error');
    assert.equal(raeaRes.findings[0].at, 2);
    assert.equal(raeaRes.findings[0].detail.rule, 'text.contrast');
    assert.equal(raeaRes.findings[1].code, 'external.warn');
    assert.equal(raeaRes.findings[2].code, 'external.note');

    // 5. hyperframes check --json
    const hfPath = path.join(tmp, 'hf-check.json');
    writeFileSync(hfPath, JSON.stringify({
      ok: false,
      browserSkipped: false,
      lint: { ok: true },
      layout: {
        ok: false,
        findings: [
          { rule: 'text-overflow', level: 'error', message: 'Text clips outside card', target: '.card > h1', at: 1.5 },
        ],
      },
      contrast: {
        ok: true,
        warnings: [{ rule: 'low-contrast', message: 'Muted label contrast 3.8:1' }],
      },
    }), 'utf8');

    const hfRes = loadExternalReport(hfPath);
    assert.equal(hfRes.engine, 'hyperframes');
    assert.equal(hfRes.ok, false);
    assert.equal(hfRes.summary.error, 1);
    assert.equal(hfRes.summary.warn, 1);
    assert.equal(hfRes.summary.passed, 1);
    assert.equal(hfRes.findings[0].code, 'external.error');
    assert.equal(hfRes.findings[0].detail.rule, 'text-overflow');
    assert.equal(hfRes.findings[0].detail.domain, 'layout');
    assert.equal(hfRes.findings[1].code, 'external.warn');
    assert.equal(hfRes.findings[1].detail.rule, 'low-contrast');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
