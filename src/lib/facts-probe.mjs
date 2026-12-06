// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SOURCE_CODE_EXTS = new Set(['.tsx', '.jsx', '.ts', '.js', '.mjs', '.cjs']);
const SRT_TIME_RE = /^\s*\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/;
const VTT_TIME_RE = /^\s*(?:\d{2}:)?\d{2}:\d{2}\.\d{3}\s*-->\s*(?:\d{2}:)?\d{2}:\d{2}\.\d{3}/;
const NUMBER_TOKEN_RE = /(?:(?<![A-Za-z0-9_.])-)?(?<![A-Za-z0-9_.]|[A-Za-z]-)\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[%×倍亿万千百]|[xXkKmMbB](?![A-Za-z_]))?/g;

/**
 * Strip SRT/VTT cue indices, timestamp lines, and inline tags while preserving 1-based line numbers.
 * @param {string} text
 * @param {string} ext
 * @returns {{ lineNo: number, text: string }[]}
 */
export function extractTextLines(text, ext) {
  const lines = String(text).split(/\r?\n/);
  const lowerExt = ext.toLowerCase();

  if (lowerExt === '.srt' || lowerExt === '.vtt') {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (lowerExt === '.vtt' && (trimmed === 'WEBVTT' || trimmed.startsWith('NOTE') || trimmed.startsWith('STYLE'))) {
        continue;
      }
      if (SRT_TIME_RE.test(trimmed) || VTT_TIME_RE.test(trimmed)) continue;
      // Pure cue sequence number right before a timestamp line
      if (/^\d+$/.test(trimmed) && i + 1 < lines.length && (SRT_TIME_RE.test(lines[i + 1]) || VTT_TIME_RE.test(lines[i + 1]))) {
        continue;
      }
      const cleaned = trimmed.replace(/<[^>]+>/g, ' ').replace(/\{\\[^}]+\}/g, ' ').trim();
      if (cleaned) out.push({ lineNo: i + 1, text: cleaned });
    }
    return out;
  }

  if (lowerExt === '.json') {
    try {
      const parsed = JSON.parse(text);
      const segments = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.segments) ? parsed.segments : (Array.isArray(parsed?.lines) ? parsed.lines : null));
      if (segments) {
        return segments
          .map((seg, idx) => ({
            lineNo: idx + 1,
            text: typeof seg === 'string' ? seg : String(seg?.text ?? seg?.caption ?? seg?.content ?? ''),
          }))
          .filter((item) => item.text.trim().length > 0);
      }
    } catch { /* fall through to line scan */ }
  }

  return lines.map((l, idx) => ({ lineNo: idx + 1, text: l })).filter((item) => item.text.trim().length > 0);
}

/**
 * Normalize a numeric token and split into canonical number + unit suffix.
 * @param {string} raw
 */
function parseNumToken(raw) {
  const norm = raw.replace(/,/g, '').replace(/\s+/g, '').toLowerCase();
  const m = norm.match(/^(-?\d+(?:\.\d+)?)(.*)$/);
  const numPart = m ? m[1] : norm.replace(/[^0-9.-]/g, '');
  let suffix = m ? m[2] : '';
  if (suffix === '×') suffix = 'x';
  const asNum = Number(numPart);
  const canonicalNum = Number.isFinite(asNum) ? String(asNum === 0 ? 0 : asNum) : numPart;
  return { norm, numPart, canonicalNum, suffix };
}

/**
 * Extract numeric tokens from text.
 * @param {string} text
 */
export function tokenizeNumbers(text) {
  return [...String(text).matchAll(NUMBER_TOKEN_RE)].map((m) => m[0].trim());
}

/**
 * Build a lookup set of numeric strings present in facts text, preserving unit suffixes.
 * @param {string} factsText
 */
export function buildFactsNumberSet(factsText) {
  const exact = new Set();
  const canonicalWithSuffix = new Set();
  const unitless = new Set();
  for (const token of tokenizeNumbers(factsText)) {
    const { norm, numPart, canonicalNum, suffix } = parseNumToken(token);
    exact.add(norm);
    canonicalWithSuffix.add(`${canonicalNum}:${suffix}`);
    if (suffix === '') {
      if (numPart) unitless.add(numPart);
      if (canonicalNum) unitless.add(canonicalNum);
    }
  }
  return { exact, canonicalWithSuffix, unitless };
}

/**
 * Verify numeric claims in subtitle/transcript/script files against a facts file.
 * Code files (.tsx/.jsx/.ts/.js) are intentionally skipped and listed in unchecked_files.
 *
 * @param {string} factsPath
 * @param {string[]} targetPaths
 */
export function verifyFactsAgainstFiles(factsPath, targetPaths) {
  if (!factsPath || !existsSync(factsPath)) {
    throw new Error(`Facts file not found: ${factsPath}`);
  }
  const factsText = readFileSync(factsPath, 'utf8');
  const factNums = buildFactsNumberSet(factsText);

  const verified = [];
  const unverified = [];
  const uncheckedFiles = [];
  const findings = [];

  for (const filePath of targetPaths) {
    if (!existsSync(filePath)) {
      uncheckedFiles.push({ path: filePath, reason: 'File not found' });
      continue;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (SOURCE_CODE_EXTS.has(ext)) {
      uncheckedFiles.push({
        path: filePath,
        reason: 'Source code AST scanning is disabled in v0.1 to avoid layout/CSS numeric false positives',
      });
      continue;
    }

    const content = readFileSync(filePath, 'utf8');
    const lines = extractTextLines(content, ext);
    for (const { lineNo, text } of lines) {
      for (const token of tokenizeNumbers(text)) {
        const { norm, numPart, canonicalNum, suffix } = parseNumToken(token);
        const matched = suffix !== ''
          ? factNums.exact.has(norm) || factNums.canonicalWithSuffix.has(`${canonicalNum}:${suffix}`)
          : factNums.exact.has(norm) || factNums.unitless.has(numPart) || factNums.unitless.has(canonicalNum);
        if (matched) {
          verified.push({ file: filePath, line: lineNo, token });
        } else {
          const item = { file: filePath, line: lineNo, token, context: text.slice(0, 120) };
          unverified.push(item);
          findings.push({
            code: 'facts.unverified_number',
            at: null,
            message: `Unverified number "${token}" at ${path.basename(filePath)}:${lineNo}`,
            detail: item,
          });
        }
      }
    }
  }

  return {
    facts_path: factsPath,
    checked_count: verified.length + unverified.length,
    verified_count: verified.length,
    unverified_count: unverified.length,
    unverified,
    unchecked_files: uncheckedFiles,
    findings,
  };
}
