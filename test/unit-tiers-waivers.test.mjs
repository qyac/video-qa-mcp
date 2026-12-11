// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyWaiversAndSummarize, isGatePassing } from '../src/lib/tiers.mjs';
import { addWaiverEntry, auditWaivers, loadAndAuditWaivers, validateWaiver } from '../src/lib/waivers.mjs';

export async function run() {
  // 1. Floor cannot be waived
  const floorRes = applyWaiversAndSummarize(
    [
      { code: 'decode.corrupt', message: 'broken stream' },
      { code: 'density.static_span', message: 'hold 4s' },
    ],
    new Set(['decode.corrupt', 'density.static_span']),
  );
  assert.equal(floorRes.tiers.floor.active, 1, 'Floor finding must remain active even if listed in waivers');
  assert.equal(floorRes.tiers.reflex.active, 0, 'Reflex finding should be waived');
  assert.equal(floorRes.tiers.reflex.waived, 1);
  assert.equal(isGatePassing(floorRes.tiers, false), false, 'Floor failure must fail even non-strict');

  // 2. Reflex fails only under --strict when unwaived
  const reflexRes = applyWaiversAndSummarize([{ code: 'density.static_span', message: 'hold 4s' }]);
  assert.equal(isGatePassing(reflexRes.tiers, false), true);
  assert.equal(isGatePassing(reflexRes.tiers, true), false);

  // 3. Waiver validation & duplicate reason rejection
  assert.equal(validateWaiver({ judge: 'decode.corrupt', guard: 'x', reason: 'long enough reason text' }).ok, false);
  assert.equal(validateWaiver({ judge: 'density.static_span', guard: 'x', reason: 'short' }).ok, false);
  assert.equal(
    validateWaiver({
      judge: 'density.static_span',
      guard: 'shot_2 intentionally holds equation for narration',
      reason: 'Narration explains Bayes theorem over 4.2s static equation',
    }).ok,
    true,
  );

  const dupAudit = auditWaivers([
    { judge: 'density.static_span', guard: 's1', reason: 'Identical boilerplate reason string' },
    { judge: 'motion.uniform_drift', guard: 's2', reason: 'Identical boilerplate reason string' },
  ]);
  assert.equal(dupAudit.invalid.length, 2);
  assert.equal(dupAudit.reused.length, 1);

  // 4. >=3 waivers for same judge triggers house_style
  const tmp = mkdtempSync(path.join(tmpdir(), 'vqa-waiver-'));
  try {
    const wFile = path.join(tmp, 'waivers.json');
    await addWaiverEntry(wFile, { judge: 'density.static_span', guard: 'seg1', reason: 'Segment 1 holds title card for 4 seconds.' });
    await addWaiverEntry(wFile, { judge: 'density.static_span', guard: 'seg2', reason: 'Segment 2 holds formula derivation for 4.5s.' });
    const third = await addWaiverEntry(wFile, { judge: 'density.static_span', guard: 'seg3', reason: 'Segment 3 holds final summary diagram.' });
    assert.equal(third.audit.houseStyle.length, 1);
    assert.equal(third.audit.houseStyle[0].judge, 'density.static_span');
    assert.equal(third.audit.houseStyle[0].count, 3);

    // 5. Structural invalid floor waiver + reused reason must stay structuralInvalid (not downgraded)
    const floorDupAudit = auditWaivers([
      { judge: 'decode.corrupt', guard: 'g1', reason: 'Identical long reason for floor attempt' },
      { judge: 'media.no_video', guard: 'g2', reason: 'Identical long reason for floor attempt' },
    ]);
    assert.equal(floorDupAudit.invalid.length, 2);
    assert.ok(floorDupAudit.invalid.every((inv) => inv.structuralInvalid === true));

    // 6. Target-scoped waiver applies only to matching target file
    const scopedFile = path.join(tmp, 'scoped-waivers.json');
    await addWaiverEntry(scopedFile, {
      judge: 'density.static_span',
      guard: 'intro holds equation',
      reason: 'Intro intentionally pauses on equation for narration.',
      target: 'intro.mp4',
    });
    const introLoaded = loadAndAuditWaivers(scopedFile, [path.join(tmp, 'intro.mp4')]);
    const outroLoaded = loadAndAuditWaivers(scopedFile, [path.join(tmp, 'outro.mp4')]);
    assert.equal(introLoaded.audit.activeJudges.has('density.static_span'), true);
    assert.equal(outroLoaded.audit.activeJudges.has('density.static_span'), false);

    // 7. Rule-scoped waivers: external.error/external.warn require non-empty rule (wildcard '*' forbidden)
    assert.equal(
      validateWaiver({ judge: 'external.error', guard: 'raea --despite', reason: 'Verified manually on screen' }).ok,
      false,
      'external.error without rule must fail validation',
    );
    assert.equal(
      validateWaiver({ judge: 'external.warn', rule: '*', guard: 'all', reason: 'Trying to wildcard all rules' }).ok,
      false,
      'wildcard rule "*" must fail validation',
    );
    assert.equal(
      validateWaiver({ judge: 'external.error', rule: 'text.contrast', guard: 'dark pill', reason: 'Stylized neon glow meets AA on inner stroke' }).ok,
      true,
    );

    const ruleFile = path.join(tmp, 'rule-waivers.json');
    await addWaiverEntry(ruleFile, {
      judge: 'external.error',
      rule: 'text.contrast',
      guard: 'neon pill',
      reason: 'Neon glow contrast verified on hero inner stroke.',
    });
    const loadedRule = loadAndAuditWaivers(ruleFile);
    assert.equal(loadedRule.audit.activeJudges.has('external.error'), false, 'rule-scoped waiver must not enter blanket activeJudges');
    const ruleSummary = applyWaiversAndSummarize(
      [
        { code: 'external.error', message: 'contrast', detail: { rule: 'text.contrast' } },
        { code: 'external.error', message: 'overflow', detail: { rule: 'text.overflow' } },
      ],
      loadedRule.audit.activeJudges,
      loadedRule.audit.activeRuleWaivers,
    );
    assert.equal(ruleSummary.tiers.reflex.waived, 1, 'only matching rule should be waived');
    assert.equal(ruleSummary.tiers.reflex.active, 1, 'sibling rule must remain active');

    // houseStyle counts rule-scoped waivers per judge:rule
    const hsAudit = auditWaivers([
      { judge: 'external.warn', rule: 'motion.jerk', guard: 'g1', reason: 'Specific reason one for motion jerk.' },
      { judge: 'external.warn', rule: 'motion.jerk', guard: 'g2', reason: 'Specific reason two for motion jerk.' },
      { judge: 'external.warn', rule: 'motion.jerk', guard: 'g3', reason: 'Specific reason three for motion jerk.' },
    ]);
    assert.equal(hsAudit.houseStyle.length, 1);
    assert.equal(hsAudit.houseStyle[0].judge, 'external.warn:motion.jerk');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
