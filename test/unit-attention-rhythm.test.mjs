import assert from 'node:assert/strict';
import { ATTENTION_PROFILES, attentionStrictExitCode, evaluateAttentionRhythm } from '../src/lib/attention-rhythm.mjs';

export async function run() {
  const rhythmEvents = ['pressure', 'hold', 'release', 'residue']
    .map((role, i) => ({ role, start: i * 3, end: (i + 1) * 3 }));
  const encodeAttention = (t, value) => {
    const energy = (value - 0.15) / 0.75;
    return { t, concentration: 0.6, strength: 8 * energy / (1 - energy) };
  };
  const fixture = {
    duration: 12, events: rhythmEvents,
    samples: Array.from({ length: 48 }, (_, i) => encodeAttention(i / 4, 0.50)),
  };
  const flat = evaluateAttentionRhythm(fixture);
  assert.equal(flat.hook.status, 'review');
  assert.ok(flat.waves[0].issues.includes('weak_rise') && flat.waves[0].issues.includes('weak_fall'));
  const planned = { ...fixture, profile: 'bit', samples: flat.series.map(({ t, target }) => encodeAttention(t, target)) };
  const match = evaluateAttentionRhythm(planned);
  assert.equal(match.score, 100);
  assert.equal(match.status, 'observed');
  assert.equal(match.hook.status, 'observed');
  assert.equal(match.waves[0].issues.length, 0);
  // 开头必须及时建立并维持信号，不能靠任意一次峰值/大落差冒充钩子。
  const withOpening = (valueAt, base = planned) => ({ ...base, samples: base.samples.map((sample) =>
    sample.t < 3 ? encodeAttention(sample.t, valueAt(sample.t)) : sample) });
  const collapsedOpening = evaluateAttentionRhythm(withOpening((t) => t < 0.5 ? 0.75 : 0.30));
  assert.equal(collapsedOpening.status, 'review', '先高后垮的低分开头不能报告波形通过');
  assert.equal(collapsedOpening.hook.status, 'review');
  assert.ok(collapsedOpening.hook.issues.includes('hook_collapse'));
  const lateOpening = evaluateAttentionRhythm(withOpening((t) => t < 2.5 ? 0.25 : 0.75));
  assert.equal(lateOpening.status, 'review', '2.5秒才起势不能补交首秒钩子');
  assert.ok(lateOpening.hook.issues.includes('hook_late'));
  const strongOpening = evaluateAttentionRhythm(withOpening(() => 0.65));
  assert.equal(strongOpening.hook.status, 'observed', '持续高位的开头无需人为制造波动');
  assert.equal(strongOpening.status, 'observed');
  assert.equal(evaluateAttentionRhythm({ ...planned, samples: planned.samples.filter((_, i) => i % 4 === 0) }).status,
    'unmeasured', '稀疏采样不能把一张画面外推成一整秒的证据');
  assert.equal(evaluateAttentionRhythm({ ...planned, samples: [...planned.samples].reverse() }).reason, 'invalid_samples');
  assert.equal(evaluateAttentionRhythm({ ...planned, samples: planned.samples.filter((r) => r.t >= 1) }).hook.status,
    'unmeasured', '缺首秒样本不可冒充开头已评');
  const badlyFittedBody = evaluateAttentionRhythm({ ...planned, samples: planned.samples.map((sample) =>
    sample.t < 3 ? sample : encodeAttention(sample.t, sample.t >= 6 && sample.t < 9 ? 0.85 : 0.15)) });
  assert.equal(badlyFittedBody.hook.status, 'observed');
  assert.equal(badlyFittedBody.body, 'observed');
  assert.ok(badlyFittedBody.score < badlyFittedBody.minScore);
  assert.equal(badlyFittedBody.status, 'review', '即使首尾峰谷达线，低拟合分也不能被忽略');
  assert.ok(badlyFittedBody.issues.includes('low_score'));
  for (const result of [collapsedOpening, lateOpening, badlyFittedBody, { status: 'unmeasured' }, undefined]) {
    assert.equal(attentionStrictExitCode(result), 1, '--strict 下待复看或未评必须非零');
  }
  assert.equal(attentionStrictExitCode(strongOpening), 0);
  const weighted = evaluateAttentionRhythm({ ...fixture, samples: flat.series
    .map(({ t, target }) => encodeAttention(t, target + (t < 3 ? 0.04 : -0.04))) });
  assert.ok(Math.abs(weighted.bias + 0.008) < 1e-10);
  assert.ok(Math.abs(weighted.variance - 0.001536) < 1e-10, 'the first 3 of 12 seconds must contribute 6/15 of the weight');
  const sustained = evaluateAttentionRhythm({ ...fixture, samples: flat.series
    .map(({ t, target }) => encodeAttention(t, t >= 9 ? 0.80 : target)) });
  assert.ok(sustained.waves[0].issues.includes('weak_fall'));
  assert.equal(evaluateAttentionRhythm({ ...planned, only: ['intro'] }).reason, 'partial');
  assert.equal(evaluateAttentionRhythm({ ...planned, events: rhythmEvents.slice(1) }).reason, 'incomplete_events');
  assert.deepEqual(Object.keys(ATTENTION_PROFILES), ['bit', 'aigen']);
  // fixture 事件布局：pressure[0,3) hold[3,6) release[6,9) residue[9,12)；前3s走hook包络
  const bitPlan = evaluateAttentionRhythm(planned);
  assert.equal(bitPlan.profile, 'bit');
  const bitTarget = (t) => bitPlan.series.find((r) => Math.abs(r.t - t) < 1e-9)?.target;
  assert.ok(Math.abs(bitTarget(5.75) - 0.393) < 0.01, 'bit hold 末段应≈0.39（低位期待）');
  assert.ok(bitTarget(4.5) < 0.45, 'bit hold 应低位');
  assert.ok(Math.max(...bitPlan.series.filter((r) => r.t >= 6 && r.t < 9).map((r) => r.target)) >= 0.69, 'bit release 峰应≈0.70');
  assert.ok(Math.abs(bitTarget(6) - 0.35) < 0.01, 'bit release 起于蓄势低点0.35');
  // pressure 深蹲直接验包络（fixture 的 pressure 落在 hook 窗内）
  assert.ok(Math.abs(ATTENTION_PROFILES.bit.pressure(1) - 0.30) < 1e-9, 'bit pressure 末段应=0.30');
  assert.ok(ATTENTION_PROFILES.aigen.pressure(1) > 0.5, 'aigen pressure 浅蹲不下0.5');
  // aigen 档：同一时间线目标整体上移，hold≥0.55、无深谷
  const aigenPlan = evaluateAttentionRhythm({ ...fixture, profile: 'aigen', samples: fixture.samples });
  assert.equal(aigenPlan.profile, 'aigen');
  const aigenTarget = (t) => aigenPlan.series.find((r) => Math.abs(r.t - t) < 1e-9)?.target;
  assert.ok(aigenTarget(4.5) >= 0.55, 'aigen hold 中高位');
  assert.ok(Math.min(...aigenPlan.series.filter((r) => r.t >= 3).map((r) => r.target)) > 0.5, 'aigen 全片无深谷');
  // aigen 完美贴合自己的曲线也应满分
  const aigenMatch = evaluateAttentionRhythm({ ...fixture, profile: 'aigen',
    samples: aigenPlan.series.map(({ t, target }) => encodeAttention(t, target)) });
  assert.equal(aigenMatch.score, 100);
  assert.equal(aigenMatch.hook.status, 'observed');
  const aigenSustained = evaluateAttentionRhythm(withOpening(() => 0.70, { ...fixture, profile: 'aigen',
    samples: aigenPlan.series.map(({ t, target }) => encodeAttention(t, target)) }));
  assert.equal(aigenSustained.hook.status, 'observed', '高位保持档同样不要求开头人为起伏');
  assert.equal(aigenSustained.status, 'observed');
  for (const base of [planned, { ...fixture, profile: 'aigen', samples: aigenPlan.series
    .map(({ t, target }) => encodeAttention(t, target)) }]) {
    const halfSecond = evaluateAttentionRhythm({ ...base, samples: base.samples.filter((_, i) => i % 2 === 0) });
    assert.equal(halfSecond.hook.status, 'observed', '0.5秒采样的目标开头应仍可验收');
  }
  // 未知档位回落 bit
  assert.equal(evaluateAttentionRhythm({ ...planned, profile: 'nonsense' }).profile, 'bit');
}
