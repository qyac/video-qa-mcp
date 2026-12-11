// @ts-check
import { existsSync, readFileSync } from 'node:fs';

const HYPERFRAMES_DOMAINS = ['lint', 'runtime', 'layout', 'motion', 'contrast', 'craft'];

/**
 * Map severity/level string to canonical external finding code.
 * @param {string} level
 * @returns {'external.error'|'external.warn'|'external.note'}
 */
function mapSeverityToCode(level) {
  const norm = String(level ?? '').trim().toLowerCase();
  if (norm === 'error' || norm === 'fail' || norm === 'failed' || norm === 'critical') return 'external.error';
  if (norm === 'warn' || norm === 'warning') return 'external.warn';
  return 'external.note';
}

function invalidReport(reportPath, reason) {
  return {
    ok: false,
    engine: 'unknown',
    path: reportPath,
    summary: { error: 0, warn: 0, note: 0, passed: 0 },
    findings: [
      {
        code: 'external.invalid_report',
        at: null,
        message: reason,
        detail: { path: reportPath },
      },
    ],
  };
}

/**
 * Load and normalize an external engine QA JSON report (`raea check -o check.json`
 * or `hyperframes check --json`) into canonical video-qa-mcp findings.
 *
 * Missing, unreadable, corrupt, or unrecognized reports emit `external.invalid_report` (`floor`).
 *
 * @param {string} reportPath
 */
export function loadExternalReport(reportPath) {
  if (!reportPath || !existsSync(reportPath)) {
    return invalidReport(reportPath, `External QA report not found: ${reportPath}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    return invalidReport(reportPath, `Failed to parse external QA report JSON: ${err.message}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    return invalidReport(reportPath, 'External QA report must be a JSON object');
  }

  // 1. raea check -o check.json
  if (Array.isArray(parsed.findings) && (typeof parsed.fps === 'number' || Array.isArray(parsed.passed))) {
    const fps = Number(parsed.fps) > 0 ? Number(parsed.fps) : 0;
    const summary = { error: 0, warn: 0, note: 0, passed: Array.isArray(parsed.passed) ? parsed.passed.length : 0 };
    const findings = parsed.findings.map((f) => {
      const code = mapSeverityToCode(f?.level);
      if (code === 'external.error') summary.error++;
      else if (code === 'external.warn') summary.warn++;
      else summary.note++;

      const at = Array.isArray(f?.frames) && f.frames.length > 0 && fps > 0 && Number.isFinite(Number(f.frames[0]))
        ? Number((Number(f.frames[0]) / fps).toFixed(3))
        : null;
      const rule = String(f?.check || 'unknown');
      const says = String(f?.says || rule);
      return {
        code,
        at,
        message: `[raea:${rule}] ${says}`,
        detail: {
          engine: 'raea',
          rule,
          frames: Array.isArray(f?.frames) ? f.frames : null,
          about: Array.isArray(f?.about) ? f.about : [],
          measure: f?.measure ?? null,
          fix: f?.fix ?? null,
          by: f?.by ?? null,
        },
      };
    });

    return {
      ok: summary.error === 0,
      engine: 'raea',
      path: reportPath,
      summary,
      findings,
    };
  }

  // 2. hyperframes check --json
  const hasHfDomain = HYPERFRAMES_DOMAINS.some((d) => d in parsed);
  if (typeof parsed.ok === 'boolean' && hasHfDomain) {
    const summary = { error: 0, warn: 0, note: 0, passed: 0 };
    /** @type {Array<{ code: string, at: number|null, message: string, detail: any }>} */
    const findings = [];

    for (const domain of HYPERFRAMES_DOMAINS) {
      const sec = parsed[domain];
      if (!sec || typeof sec !== 'object') continue;
      if (sec.ok === true && !Array.isArray(sec.findings) && !Array.isArray(sec.issues) && !Array.isArray(sec.errors) && !Array.isArray(sec.warnings)) {
        summary.passed++;
        continue;
      }

      const items = [];
      if (Array.isArray(sec.findings)) items.push(...sec.findings.map((x) => ({ ...x })));
      if (Array.isArray(sec.issues)) items.push(...sec.issues.map((x) => ({ ...x })));
      if (Array.isArray(sec.errors)) items.push(...sec.errors.map((x) => (typeof x === 'string' ? { level: 'error', message: x } : { level: 'error', ...x })));
      if (Array.isArray(sec.warnings)) items.push(...sec.warnings.map((x) => (typeof x === 'string' ? { level: 'warn', message: x } : { level: 'warn', ...x })));

      if (items.length === 0 && sec.ok === false) {
        items.push({ level: 'error', rule: `${domain}.failed`, message: sec.message || `${domain} check failed` });
      } else if (items.length === 0 && sec.ok === true) {
        summary.passed++;
      }

      for (const item of items) {
        const code = mapSeverityToCode(item.level ?? item.severity ?? (sec.ok === false ? 'error' : 'warn'));
        if (code === 'external.error') summary.error++;
        else if (code === 'external.warn') summary.warn++;
        else summary.note++;

        const rule = String(item.rule ?? item.code ?? item.check ?? `${domain}.issue`);
        const msg = String(item.message ?? item.says ?? item.description ?? rule);
        const at = Number.isFinite(Number(item.at ?? item.time)) ? Number(item.at ?? item.time) : null;
        findings.push({
          code,
          at,
          message: `[hyperframes:${domain}/${rule}] ${msg}`,
          detail: {
            engine: 'hyperframes',
            domain,
            rule,
            target: item.target ?? item.selector ?? item.file ?? null,
            fix: item.fix ?? null,
          },
        });
      }
    }

    return {
      ok: summary.error === 0,
      engine: 'hyperframes',
      path: reportPath,
      summary,
      findings,
    };
  }

  return invalidReport(reportPath, `Unrecognized external QA report schema: ${reportPath}`);
}
