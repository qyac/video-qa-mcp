// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './proc.mjs';
import { FINDING_CODES, tierOf } from './tiers.mjs';

export const WAIVER_MIN_REASON = 12;
export const HOUSE_STYLE_THRESHOLD = 3;
export const RULE_REQUIRED_JUDGES = new Set(['external.error', 'external.warn']);

export const WAIVABLE_JUDGES = Object.fromEntries(
  Object.entries(FINDING_CODES)
    .filter(([, meta]) => meta.tier === 'reflex')
    .map(([code, meta]) => [code, meta.summary]),
);

/**
 * Validate a single waiver entry.
 * @param {any} w
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateWaiver(w) {
  const errors = [];
  if (!w || typeof w !== 'object') {
    return { ok: false, errors: ['Waiver entry must be an object'] };
  }
  if (!w.judge || typeof w.judge !== 'string') {
    errors.push('Missing judge (finding code to waive)');
  } else if (!FINDING_CODES[w.judge]) {
    errors.push(`Unknown judge "${w.judge}"`);
  } else if (tierOf(w.judge) !== 'reflex') {
    errors.push(`Judge "${w.judge}" is tier "${tierOf(w.judge)}" and cannot be waived`);
  }

  if (!w.guard || typeof w.guard !== 'string' || !w.guard.trim()) {
    errors.push('Missing guard (verifiable evidence/condition for waiver)');
  }

  if (w.judge && RULE_REQUIRED_JUDGES.has(w.judge)) {
    const r = typeof w.rule === 'string' ? w.rule.trim() : '';
    if (!r || r === '*') {
      errors.push(`Judge "${w.judge}" requires a non-empty specific "rule" (wildcard "*" is forbidden)`);
    }
  } else if (w.rule !== undefined) {
    const r = typeof w.rule === 'string' ? w.rule.trim() : '';
    if (!r || r === '*') {
      errors.push('Optional "rule" must be a non-empty string (wildcard "*" is forbidden)');
    }
  }

  const reason = String(w.reason ?? '').trim();
  if (reason.length < WAIVER_MIN_REASON) {
    errors.push(`Reason must be >= ${WAIVER_MIN_REASON} characters specific to this video`);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Audit a list of waiver entries for structural validity, verbatim reuse, and house-style promotion.
 * @param {any[]} waivers
 */
export function auditWaivers(waivers) {
  const list = Array.isArray(waivers) ? waivers : [];
  const reasonCounts = new Map();
  for (const w of list) {
    const r = String(w?.reason ?? '').trim();
    if (r) reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
  }
  const dupReasons = new Set([...reasonCounts.entries()].filter(([, n]) => n >= 2).map(([r]) => r));

  const valid = [];
  const invalid = [];
  const reused = [];
  const judgeCounts = new Map();

  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const check = validateWaiver(w);
    const reason = String(w?.reason ?? '').trim();
    const isReused = Boolean(reason && dupReasons.has(reason));
    if (isReused) reused.push(reason);

    if (!check.ok || isReused) {
      invalid.push({
        index: i,
        judge: w?.judge ?? '(missing)',
        structuralInvalid: !check.ok,
        reused: isReused,
        errors: isReused ? [...check.errors, 'Reason reused verbatim across multiple waivers'] : check.errors,
      });
      continue;
    }

    valid.push({ index: i, waiver: w });
    const rule = typeof w.rule === 'string' && w.rule.trim() ? w.rule.trim() : '';
    const countKey = rule ? `${w.judge}:${rule}` : w.judge;
    judgeCounts.set(countKey, (judgeCounts.get(countKey) || 0) + 1);
  }

  const houseStyle = [...judgeCounts.entries()]
    .filter(([, count]) => count >= HOUSE_STYLE_THRESHOLD)
    .map(([judge, count]) => ({ judge, count }));

  const activeJudges = new Set(
    valid.filter((v) => !(typeof v.waiver.rule === 'string' && v.waiver.rule.trim())).map((v) => v.waiver.judge),
  );
  /** @type {Map<string, Set<string>>} */
  const activeRuleWaivers = new Map();
  for (const v of valid) {
    const rule = typeof v.waiver.rule === 'string' ? v.waiver.rule.trim() : '';
    if (!rule) continue;
    if (!activeRuleWaivers.has(v.waiver.judge)) activeRuleWaivers.set(v.waiver.judge, new Set());
    activeRuleWaivers.get(v.waiver.judge).add(rule);
  }
  return { valid, invalid, reused: [...new Set(reused)], houseStyle, activeJudges, activeRuleWaivers };
}

/**
 * Filter valid blanket judges and rule-scoped waivers by optional target path(s).
 * Waivers without `target` apply globally within the directory.
 * @param {{ valid: Array<{ waiver: { judge: string, target?: string, rule?: string } }>, activeJudges: Set<string>, activeRuleWaivers?: Map<string, Set<string>> }} audit
 * @param {string | string[] | null | undefined} targetPaths
 * @returns {{ activeJudges: Set<string>, activeRuleWaivers: Map<string, Set<string>> }}
 */
export function activeWaiversForTarget(audit, targetPaths) {
  const list = Array.isArray(targetPaths)
    ? targetPaths
    : (targetPaths ? [targetPaths] : []);
  if (!list.length) {
    return {
      activeJudges: audit.activeJudges,
      activeRuleWaivers: audit.activeRuleWaivers ?? new Map(),
    };
  }

  const resolved = list.map((p) => path.resolve(String(p)));
  const activeJudges = new Set();
  /** @type {Map<string, Set<string>>} */
  const activeRuleWaivers = new Map();
  for (const item of audit.valid) {
    const t = item.waiver?.target ? String(item.waiver.target).trim() : '';
    const matches = !t || resolved.some((abs) => {
      const normT = t.replace(/\\/g, '/');
      const resolvedT = path.resolve(t);
      const normAbs = abs.replace(/\\/g, '/');
      return path.basename(abs) === t || abs === resolvedT || normAbs.endsWith(`/${normT}`);
    });
    if (!matches) continue;
    const rule = typeof item.waiver?.rule === 'string' ? item.waiver.rule.trim() : '';
    if (rule) {
      if (!activeRuleWaivers.has(item.waiver.judge)) activeRuleWaivers.set(item.waiver.judge, new Set());
      activeRuleWaivers.get(item.waiver.judge).add(rule);
    } else {
      activeJudges.add(item.waiver.judge);
    }
  }
  return { activeJudges, activeRuleWaivers };
}

/**
 * Filter valid waiver judges by optional target path(s).
 * @param {{ valid: Array<{ waiver: { judge: string, target?: string, rule?: string } }>, activeJudges: Set<string>, activeRuleWaivers?: Map<string, Set<string>> }} audit
 * @param {string | string[] | null | undefined} targetPaths
 * @returns {Set<string>}
 */
export function activeJudgesForTarget(audit, targetPaths) {
  return activeWaiversForTarget(audit, targetPaths).activeJudges;
}

/**
 * Load and audit a waivers JSON file if it exists, optionally scoped to target path(s).
 * @param {string|null|undefined} filePath
 * @param {string|string[]|null|undefined} [targetPaths]
 */
export function loadAndAuditWaivers(filePath, targetPaths) {
  if (!filePath || !existsSync(filePath)) {
    return { exists: false, path: filePath ?? null, waivers: [], audit: auditWaivers([]) };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    return {
      exists: true,
      path: filePath,
      parseError: `Failed to parse waivers file: ${err.message}`,
      waivers: [],
      audit: auditWaivers([]),
    };
  }
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.waivers) ? raw.waivers : null);
  if (!list) {
    return {
      exists: true,
      path: filePath,
      parseError: 'Waivers JSON must be an array or { waivers: [...] }',
      waivers: [],
      audit: auditWaivers([]),
    };
  }
  const audit = auditWaivers(list);
  if (targetPaths) {
    const filtered = activeWaiversForTarget(audit, targetPaths);
    audit.activeJudges = filtered.activeJudges;
    audit.activeRuleWaivers = filtered.activeRuleWaivers;
  }
  return { exists: true, path: filePath, waivers: list, audit };
}

/**
 * Add a validated waiver entry to a waivers JSON file atomically.
 * @param {string} filePath
 * @param {{ judge: string, guard: string, reason: string, target?: string, rule?: string }} entry
 */
export async function addWaiverEntry(filePath, entry) {
  const check = validateWaiver(entry);
  if (!check.ok) {
    throw new Error(`Invalid waiver: ${check.errors.join('; ')}`);
  }
  const loaded = loadAndAuditWaivers(filePath);
  if (loaded.parseError) throw new Error(loaded.parseError);

  const nextEntry = {
    judge: entry.judge,
    guard: entry.guard.trim(),
    reason: entry.reason.trim(),
    ...(entry.rule ? { rule: String(entry.rule).trim() } : {}),
    ...(entry.target ? { target: String(entry.target).trim() } : {}),
    createdAt: new Date().toISOString(),
  };

  const nextList = [...loaded.waivers, nextEntry];
  const audit = auditWaivers(nextList);
  const reusedMatch = audit.invalid.find((inv) => inv.index === nextList.length - 1 && inv.reused);
  if (reusedMatch) {
    throw new Error('Waiver reason is identical to an existing waiver; write a specific reason for this case');
  }

  await atomicWriteJson(filePath, { schema: 'video-qa.waivers/1', waivers: nextList });
  return { entry: nextEntry, audit };
}
