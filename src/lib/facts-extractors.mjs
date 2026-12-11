// @ts-check
import { parseAssCues, parseCaptionsInput } from './captions-formats.mjs';

const TECHNICAL_JSON_KEYS = new Set([
  'width', 'height', 'fps', 'duration', 'durationinframes', 'frame', 'frames',
  'seed', 'opacity', 'scale', 'volume', 'bpm', 'color', 'background',
  'backgroundcolor', 'bg', 'src', 'url', 'href', 'path', 'file', 'id', 'key',
  'layoutmode', 'fontsize', 'fontfamily', 'x', 'y', 'z', 'padding', 'margin',
  'borderradius', 'delay', 'start', 'end', 'from', 'to', 'index', 'type',
  'kind', 'format', 'codec', 'version', 'schema',
]);

const MANIM_TEXT_CALL_RE = /\b(?:Text|Title|MarkupText|Paragraph|Tex|MathTex|Code|BulletedList)\s*\(/;
const COPY_DICT_KEY_RE = /['"]?(?:text|caption|subtitle|title|headline|narration|voiceover|copy|body|stat|metric|claim)['"]?\s*:\s*$/i;
const PYTHON_SKIP_ARG_RE = /\b(?:font_size|buff|run_time|scale|stroke_width|line_spacing|opacity|weight|font)\s*=\s*$/;

/**
 * Normalize a rendered text string for run folding by stripping ASCII digits.
 * @param {string} text
 * @returns {string}
 */
function normalizeRenderKey(text) {
  return String(text).replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Extract settled rendered text from `raea` `*.render.json`, folding consecutive-frame
 * counters (`0% -> 42% -> 98.5%`) and typewriter prefix growth (`"Re" -> "Ren" -> "Render 98.5%"`)
 * so intermediate animation frames do not trigger false positives.
 *
 * @param {any} parsed
 * @returns {Array<{ lineNo: number, location: string, text: string }>}
 */
export function extractRaeaRenderText(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.frames) || typeof parsed.fps !== 'number') {
    return [];
  }

  /** @type {Map<string, { fromFrame: number, toFrame: number, text: string }>} */
  let activeRuns = new Map();
  /** @type {Array<{ lineNo: number, location: string, text: string }>} */
  const out = [];

  const flushRun = (run) => {
    out.push({
      lineNo: run.fromFrame,
      location: `frame ${run.fromFrame}-${run.toFrame}`,
      text: run.text,
    });
  };

  for (let i = 0; i < parsed.frames.length; i++) {
    const frameObj = parsed.frames[i];
    const frameNo = Number.isFinite(Number(frameObj?.frame)) ? Number(frameObj.frame) : i;
    const entries = Array.isArray(frameObj?.text) ? frameObj.text : [];
    const visible = entries
      .filter((e) => e && (e.opacity === undefined || Number(e.opacity) > 0.05) && String(e.text ?? '').trim().length > 0)
      .map((e) => String(e.text).replace(/\s+/g, ' ').trim());

    /** @type {Map<string, { fromFrame: number, toFrame: number, text: string }>} */
    const nextRuns = new Map();
    const matchedPrevKeys = new Set();

    for (const text of visible) {
      const norm = normalizeRenderKey(text);
      let matchedKey = null;
      if (activeRuns.has(norm)) {
        matchedKey = norm;
      } else {
        for (const [prevKey, prevRun] of activeRuns.entries()) {
          if (matchedPrevKeys.has(prevKey)) continue;
          if (text.startsWith(prevRun.text) || prevRun.text.startsWith(text)) {
            matchedKey = prevKey;
            break;
          }
        }
      }

      if (matchedKey !== null) {
        const prevRun = activeRuns.get(matchedKey);
        matchedPrevKeys.add(matchedKey);
        nextRuns.set(norm, {
          fromFrame: prevRun.fromFrame,
          toFrame: frameNo,
          text: text.length >= prevRun.text.length ? text : prevRun.text,
        });
      } else {
        nextRuns.set(norm, { fromFrame: frameNo, toFrame: frameNo, text });
      }
    }

    for (const [prevKey, prevRun] of activeRuns.entries()) {
      if (!matchedPrevKeys.has(prevKey)) {
        flushRun(prevRun);
      }
    }
    activeRuns = nextRuns;
  }

  for (const run of activeRuns.values()) {
    flushRun(run);
  }

  return out.sort((a, b) => a.lineNo - b.lineNo);
}

/**
 * Extract visible text nodes and `data-composition-variables` string defaults from `.html`/`.htm`.
 * @param {string} source
 * @returns {Array<{ lineNo: number, text: string }>}
 */
export function extractHtmlVisibleLines(source) {
  const src = String(source ?? '');
  /** @type {Map<number, string[]>} */
  const byLine = new Map();
  const pushText = (lineNo, txt) => {
    const t = String(txt)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t) return;
    if (!byLine.has(lineNo)) byLine.set(lineNo, []);
    byLine.get(lineNo).push(t);
  };

  // Extract string defaults from HyperFrames data-composition-variables='[...]'
  const varsMatch = src.match(/data-composition-variables\s*=\s*(['"])([\s\S]*?)\1/i);
  if (varsMatch) {
    try {
      const decoded = varsMatch[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      const vars = JSON.parse(decoded);
      if (Array.isArray(vars)) {
        const lineOffset = src.slice(0, varsMatch.index ?? 0).split(/\r?\n/).length;
        for (const v of vars) {
          if (v && v.type === 'string' && typeof v.default === 'string' && v.default.trim()) {
            pushText(lineOffset, v.default);
          }
        }
      }
    } catch { /* ignore malformed attribute JSON */ }
  }

  let lineNo = 1;
  let i = 0;
  let inComment = false;
  let inTag = false;
  let rawTagEnd = null;
  let quote = null;
  let buf = '';
  let bufStartLine = 1;

  const flushBuf = () => {
    if (buf.trim()) {
      const parts = buf.split(/\r?\n/);
      for (let k = 0; k < parts.length; k++) {
        pushText(bufStartLine + k, parts[k]);
      }
    }
    buf = '';
  };

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') lineNo++;

    if (inComment) {
      if (src.startsWith('-->', i)) {
        inComment = false;
        i += 3;
        bufStartLine = lineNo;
        continue;
      }
      i++;
      continue;
    }

    if (rawTagEnd) {
      if (src.slice(i, i + rawTagEnd.length).toLowerCase() === rawTagEnd) {
        i += rawTagEnd.length;
        rawTagEnd = null;
        bufStartLine = lineNo;
        continue;
      }
      i++;
      continue;
    }

    if (inTag) {
      if (quote) {
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '\'' || ch === '"') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '>') {
        inTag = false;
        bufStartLine = lineNo;
      }
      i++;
      continue;
    }

    if (src.startsWith('<!--', i)) {
      flushBuf();
      inComment = true;
      i += 4;
      continue;
    }

    if (ch === '<') {
      const rest = src.slice(i + 1, i + 20).toLowerCase();
      if (/^\/?(?:[a-z][a-z0-9_:-]*|!doctype)/.test(rest)) {
        flushBuf();
        if (rest.startsWith('script')) {
          const closeBracket = src.indexOf('>', i);
          if (closeBracket >= 0) {
            for (let k = i + 1; k <= closeBracket; k++) {
              if (src[k] === '\n') lineNo++;
            }
            i = closeBracket + 1;
            rawTagEnd = '</script>';
            continue;
          }
        }
        if (rest.startsWith('style')) {
          const closeBracket = src.indexOf('>', i);
          if (closeBracket >= 0) {
            for (let k = i + 1; k <= closeBracket; k++) {
              if (src[k] === '\n') lineNo++;
            }
            i = closeBracket + 1;
            rawTagEnd = '</style>';
            continue;
          }
        }
        inTag = true;
        i++;
        continue;
      }
    }

    if (!buf) bufStartLine = lineNo;
    buf += ch;
    i++;
  }
  flushBuf();

  return [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ln, parts]) => ({ lineNo: ln, text: parts.join(' ') }));
}

/**
 * Extract string literals from Python Manim calls, voiceover scripts, and copy dicts.
 * @param {string} source
 * @returns {Array<{ lineNo: number, text: string }>}
 */
export function extractPythonManimLines(source) {
  const src = String(source ?? '');
  /** @type {Array<{ lineNo: number, text: string, prefixBefore: string }>} */
  const literals = [];

  let lineNo = 1;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { lineNo++; i++; continue; }

    // Comment outside strings
    if (ch === '#') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }

    // String prefix (r, f, u, b, rf, fr) + quote
    let prefix = '';
    let qStart = i;
    if ((ch === 'r' || ch === 'R' || ch === 'f' || ch === 'F' || ch === 'u' || ch === 'U' || ch === 'b' || ch === 'B')) {
      const c2 = src[i + 1];
      if (c2 === '\'' || c2 === '"') {
        prefix = ch.toLowerCase();
        qStart = i + 1;
      } else if ((c2 === 'r' || c2 === 'R' || c2 === 'f' || c2 === 'F') && (src[i + 2] === '\'' || src[i + 2] === '"')) {
        prefix = (ch + c2).toLowerCase();
        qStart = i + 2;
      }
    }

    const qChar = src[qStart];
    if (qChar === '\'' || qChar === '"') {
      const isTriple = src[qStart + 1] === qChar && src[qStart + 2] === qChar;
      const delim = isTriple ? qChar.repeat(3) : qChar;
      const startLine = lineNo;
      const lineStartIdx = src.lastIndexOf('\n', i - 1) + 1;
      const prefixBefore = src.slice(lineStartIdx, i);

      let j = qStart + delim.length;
      let content = '';
      while (j < src.length) {
        if (src[j] === '\n') lineNo++;
        if (!prefix.includes('r') && src[j] === '\\' && j + 1 < src.length) {
          content += src[j] + src[j + 1];
          j += 2;
          continue;
        }
        if (src.startsWith(delim, j)) {
          j += delim.length;
          break;
        }
        content += src[j];
        j++;
      }

      const cleaned = prefix.includes('f')
        ? content.replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim()
        : content.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        literals.push({ lineNo: startLine, text: cleaned, prefixBefore });
      }
      i = j;
      continue;
    }

    i++;
  }

  /** @type {Map<number, string[]>} */
  const byLine = new Map();
  const rawLines = src.split(/\r?\n/);
  for (const lit of literals) {
    if (PYTHON_SKIP_ARG_RE.test(lit.prefixBefore)) continue;
    const fullLine = rawLines[lit.lineNo - 1] ?? '';
    const isManimText =
      MANIM_TEXT_CALL_RE.test(lit.prefixBefore) ||
      MANIM_TEXT_CALL_RE.test(fullLine) ||
      /\bvoiceover\s*\(\s*text\s*=\s*$/i.test(lit.prefixBefore) ||
      /\b(?:text|caption|subtitle|title|headline|narration)\s*=\s*$/i.test(lit.prefixBefore) ||
      COPY_DICT_KEY_RE.test(lit.prefixBefore);

    if (isManimText) {
      if (!byLine.has(lit.lineNo)) byLine.set(lit.lineNo, []);
      byLine.get(lit.lineNo).push(lit.text);
    }
  }

  return [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ln, parts]) => ({ lineNo: ln, text: parts.join(' ') }));
}

/**
 * Extract visible dialogue text lines from `.ass` / `.ssa` subtitles.
 * @param {string} source
 * @returns {Array<{ lineNo: number, text: string }>}
 */
export function extractAssTextLines(source) {
  return parseAssCues(source)
    .filter((c) => c.text.trim().length > 0)
    .map((c) => ({ lineNo: c.lineNo, text: c.text }));
}

function isTechnicalStringValue(val) {
  const s = val.trim();
  if (!s) return true;
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return true;
  if (/^(?:https?:\/\/|file:\/\/|\/|\.\/|\.\.\/)/i.test(s)) return true;
  if (/^[a-z0-9_-]+\.(?:png|jpe?g|webp|svg|mp4|mov|webm|mp3|wav|woff2?|ttf|css|json|mjs|js|tsx?)$/i.test(s)) return true;
  return false;
}

/**
 * Extract human-readable text lines from structured JSON (`render.json`, captions/words JSON, or config JSON).
 * @param {string} rawText
 * @returns {Array<{ lineNo: number, location?: string, text: string }>}
 */
export function extractStructuredJsonLines(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return String(rawText ?? '')
      .split(/\r?\n/)
      .map((l, idx) => ({ lineNo: idx + 1, text: l }))
      .filter((item) => item.text.trim().length > 0);
  }

  // 1. raea render.json
  const renderLines = extractRaeaRenderText(parsed);
  if (renderLines.length > 0 || (parsed && typeof parsed === 'object' && Array.isArray(parsed.frames) && typeof parsed.fps === 'number')) {
    return renderLines;
  }

  // 2. Captions / word-timestamp JSON (grouped into sentences so "98" + "%" stay joined)
  try {
    const cap = parseCaptionsInput(rawText, '.json', { granularity: 'auto' });
    if (cap && cap.cues.length > 0) {
      return cap.cues
        .filter((c) => c.text.trim().length > 0)
        .map((c) => ({ lineNo: c.lineNo, text: c.text }));
    }
    if (cap && cap.format === 'json-empty') return [];
  } catch { /* fall through to config JSON traversal */ }

  // 3. Config JSON (Remotion inputProps.json / HyperFrames variables.json)
  /** @type {Array<{ lineNo: number, text: string }>} */
  const out = [];
  let seq = 0;
  const walk = (node, keyName = '') => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (TECHNICAL_JSON_KEYS.has(keyName.toLowerCase())) return;
      if (isTechnicalStringValue(node)) return;
      seq++;
      out.push({ lineNo: seq, text: node.trim() });
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyName);
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (TECHNICAL_JSON_KEYS.has(k.toLowerCase())) continue;
        walk(v, k);
      }
    }
  };
  walk(parsed);
  return out;
}
