// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  extractAssTextLines,
  extractHtmlVisibleLines,
  extractPythonManimLines,
  extractStructuredJsonLines,
} from './facts-extractors.mjs';

const JS_CODE_EXTS = new Set(['.tsx', '.jsx', '.ts', '.js', '.mjs', '.cjs']);
const HTML_CODE_EXTS = new Set(['.html', '.htm']);
const PY_CODE_EXTS = new Set(['.py']);
const UNSUPPORTED_CODE_EXTS = new Set(['.rs', '.go', '.java', '.cpp', '.c', '.rb', '.php']);
const COPY_PROP_RE = /(?:text|caption|subtitle|title|headline|narration|voiceover|copy|body|stat|metric|claim)\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
const SRT_TIME_RE = /^\s*\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/;
const VTT_TIME_RE = /^\s*(?:\d{2}:)?\d{2}:\d{2}\.\d{3}\s*-->\s*(?:\d{2}:)?\d{2}:\d{2}\.\d{3}/;
const NUMBER_TOKEN_RE = /(?:(?<![A-Za-z0-9_.])-)?(?<![A-Za-z0-9_.]|[A-Za-z]-)\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[%×倍亿万千百]|[xXkKmMbB](?![A-Za-z_]))?/g;

/**
 * Strip SRT/VTT/ASS cue indices, timestamp lines, and inline tags while preserving 1-based line numbers.
 * @param {string} text
 * @param {string} ext
 * @returns {{ lineNo: number, location?: string, text: string }[]}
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

  if (lowerExt === '.ass' || lowerExt === '.ssa') {
    return extractAssTextLines(text);
  }

  if (lowerExt === '.json') {
    return extractStructuredJsonLines(text);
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
 * Strip JS/TS block and line comments while preserving line count.
 * @param {string} src
 */
function stripCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Extract visible JSX text children and copy-key string literals from `.tsx`/`.jsx`/`.ts`/`.js`,
 * ignoring CSS/layout numeric props (e.g. `style={{ width: 1920 }}`, `durationInFrames={150}`).
 * @param {string} source
 * @returns {{ lineNo: number, text: string }[]}
 */
export function extractJsxVisibleLines(source) {
  const clean = stripCommentsPreserveLines(String(source ?? ''));
  /** @type {Map<number, string[]>} */
  const byLine = new Map();
  const pushText = (lineNo, txt) => {
    const t = String(txt).replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (!byLine.has(lineNo)) byLine.set(lineNo, []);
    byLine.get(lineNo).push(t);
  };

  // Channel A: JSX text children between `>` and `<` (plus pure string literals in `{ "..." }`)
  let lineNo = 1;
  let inTag = false;
  let inBraceDepth = 0;
  let skipRawTag = false;
  let textBuf = '';
  let textStartLine = 1;

  const flushTextBuf = () => {
    if (textBuf.trim() && !skipRawTag) {
      const parts = textBuf.split(/\n/);
      for (let k = 0; k < parts.length; k++) {
        pushText(textStartLine + k, parts[k]);
      }
    }
    textBuf = '';
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '\n') lineNo++;

    if (inTag) {
      if (ch === '\'' || ch === '"' || ch === '`') {
        const q = ch;
        i++;
        while (i < clean.length) {
          if (clean[i] === '\n') lineNo++;
          if (clean[i] === '\\') { i += 2; continue; }
          if (clean[i] === q) break;
          i++;
        }
        continue;
      }
      if (ch === '{') { inBraceDepth++; continue; }
      if (ch === '}') { if (inBraceDepth > 0) inBraceDepth--; continue; }
      if (ch === '>' && inBraceDepth === 0) {
        inTag = false;
        textStartLine = lineNo;
      }
      continue;
    }

    if (ch === '<') {
      const rest = clean.slice(i + 1, i + 24);
      if (/^\/?(?:[A-Za-z][A-Za-z0-9_.-]*|>)/.test(rest)) {
        flushTextBuf();
        const lower = rest.toLowerCase();
        if (lower.startsWith('script') || lower.startsWith('style')) skipRawTag = true;
        else if (lower.startsWith('/script') || lower.startsWith('/style')) skipRawTag = false;
        inTag = true;
        inBraceDepth = 0;
        continue;
      }
    }

    if (ch === '{') {
      flushTextBuf();
      let depth = 1;
      let expr = '';
      const exprLine = lineNo;
      i++;
      while (i < clean.length && depth > 0) {
        const c = clean[i];
        if (c === '\n') lineNo++;
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) break; }
        expr += c;
        i++;
      }
      const strMatch = expr.trim().match(/^(['"`])((?:\\.|(?!\1)[^\\])*)\1$/);
      if (strMatch && !skipRawTag) {
        pushText(exprLine, strMatch[2].replace(/\$\{[^}]*\}/g, ' '));
      }
      textStartLine = lineNo;
      continue;
    }

    if (!textBuf) textStartLine = lineNo;
    textBuf += ch;
  }
  flushTextBuf();

  // Channel B: copy property literals (`caption: "..."`, `text: "..."`, etc.)
  const lines = clean.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    for (const m of lines[idx].matchAll(COPY_PROP_RE)) {
      const val = m[2].replace(/\$\{[^}]*\}/g, ' ');
      pushText(idx + 1, val);
    }
  }

  return [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ln, parts]) => ({ lineNo: ln, text: parts.join(' ') }));
}

/**
 * Verify numeric claims in subtitle/transcript/script/JSX files against a facts file.
 * JS/TS/JSX/TSX files are scanned for visible text & copy properties; other source languages remain in unchecked_files.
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
  /** @type {string[]} */
  const scannedCodeFiles = [];
  const findings = [];

  for (const filePath of targetPaths) {
    if (!existsSync(filePath)) {
      uncheckedFiles.push({ path: filePath, reason: 'File not found' });
      continue;
    }
    const ext = path.extname(filePath).toLowerCase();
    const content = readFileSync(filePath, 'utf8');
    /** @type {Array<{ lineNo: number, location?: string, text: string }>} */
    let lines;
    if (JS_CODE_EXTS.has(ext)) {
      scannedCodeFiles.push(filePath);
      lines = extractJsxVisibleLines(content);
    } else if (HTML_CODE_EXTS.has(ext)) {
      scannedCodeFiles.push(filePath);
      lines = extractHtmlVisibleLines(content);
    } else if (PY_CODE_EXTS.has(ext)) {
      scannedCodeFiles.push(filePath);
      lines = extractPythonManimLines(content);
    } else if (UNSUPPORTED_CODE_EXTS.has(ext)) {
      uncheckedFiles.push({
        path: filePath,
        reason: `Unsupported source code extension "${ext}" (only .tsx/.jsx/.ts/.js/.mjs/.cjs/.html/.htm/.py are scanned)`,
      });
      continue;
    } else {
      lines = extractTextLines(content, ext);
    }
    for (const entry of lines) {
      const { lineNo, text, location } = entry;
      for (const token of tokenizeNumbers(text)) {
        const { norm, numPart, canonicalNum, suffix } = parseNumToken(token);
        const matched = suffix !== ''
          ? factNums.exact.has(norm) || factNums.canonicalWithSuffix.has(`${canonicalNum}:${suffix}`)
          : factNums.exact.has(norm) || factNums.unitless.has(numPart) || factNums.unitless.has(canonicalNum);
        if (matched) {
          verified.push({ file: filePath, line: lineNo, token });
        } else {
          const item = { file: filePath, line: lineNo, ...(location ? { location } : {}), token, context: text.slice(0, 120) };
          unverified.push(item);
          findings.push({
            code: 'facts.unverified_number',
            at: null,
            message: `Unverified number "${token}" at ${path.basename(filePath)}:${location || lineNo}`,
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
    scanned_code_files: scannedCodeFiles,
    unchecked_files: uncheckedFiles,
    findings,
  };
}
