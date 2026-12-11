// @ts-check

const TIME_RANGE_RE = /^\s*((?:\d{2}:)?\d{2}:\d{2}[,.]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[,.]\d{3})/;
const NO_LEADING_SPACE_RE = /^[,.;:!?%)\]}，。！？；：、）】》」』]/;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const SENTENCE_END_RE = /[.!?。！？]$/;

/**
 * Parse SRT or VTT timestamp string to seconds.
 * @param {string} ts
 * @returns {number}
 */
function parseTimestampSec(ts) {
  const clean = String(ts).trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 2) {
    const [m, s] = parts.map(Number);
    return Number.isFinite(m) && Number.isFinite(s) ? m * 60 + s : NaN;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts.map(Number);
    return Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) ? h * 3600 + m * 60 + s : NaN;
  }
  return NaN;
}

/**
 * Parse ASS/SSA timestamp (H:MM:SS.cc) to seconds.
 * @param {string} ts
 * @returns {number}
 */
function parseAssTimestampSec(ts) {
  const m = String(ts).trim().match(/^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return NaN;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const fracStr = m[4] ?? '0';
  const frac = Number(fracStr) / (fracStr.length === 3 ? 1000 : fracStr.length === 2 ? 100 : 10);
  return h * 3600 + min * 60 + sec + frac;
}

/**
 * Parse `.srt` or `.vtt` subtitle cues preserving 1-based line numbers.
 * @param {string} text
 * @param {string} [ext]
 * @returns {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>}
 */
export function parseSrtOrVttCues(text, ext = '.srt') {
  const lines = String(text ?? '').split(/\r?\n/);
  const isVtt = ext.toLowerCase() === '.vtt';
  /** @type {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>} */
  const cues = [];

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (isVtt && (trimmed === 'WEBVTT' || trimmed.startsWith('NOTE') || trimmed.startsWith('STYLE'))) {
      i++;
      while (i < lines.length && lines[i].trim() !== '') i++;
      continue;
    }

    let match = trimmed.match(TIME_RANGE_RE);
    let timeLineIdx = i;
    if (!match && i + 1 < lines.length && TIME_RANGE_RE.test(lines[i + 1])) {
      match = lines[i + 1].trim().match(TIME_RANGE_RE);
      timeLineIdx = i + 1;
    }

    if (!match) {
      i++;
      continue;
    }

    const start = parseTimestampSec(match[1]);
    const end = parseTimestampSec(match[2]);
    const textParts = [];
    let j = timeLineIdx + 1;
    while (j < lines.length && lines[j].trim() !== '') {
      const cleaned = lines[j].trim().replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').replace(/\s+/g, ' ').trim();
      if (cleaned) textParts.push(cleaned);
      j++;
    }

    cues.push({
      index: cues.length + 1,
      start,
      end,
      text: textParts.join(' '),
      lineNo: timeLineIdx + 1,
    });
    i = j + 1;
  }

  return cues;
}

/**
 * Parse `.ass` / `.ssa` `[Events]` `Dialogue:` rows.
 * @param {string} text
 * @returns {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>}
 */
export function parseAssCues(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  /** @type {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>} */
  const cues = [];
  let inEvents = false;
  let formatCols = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith(';')) continue;
    if (trimmed.startsWith('[')) {
      inEvents = /^\[events\]$/i.test(trimmed);
      continue;
    }
    if (!inEvents) continue;

    if (/^Format:/i.test(trimmed)) {
      formatCols = trimmed.slice(7).split(',').map((c) => c.trim());
      continue;
    }
    if (!/^Dialogue:/i.test(trimmed)) continue;

    const payload = trimmed.slice(9).trim();
    const textColIdx = formatCols.findIndex((c) => c.toLowerCase() === 'text');
    const startColIdx = formatCols.findIndex((c) => c.toLowerCase() === 'start');
    const endColIdx = formatCols.findIndex((c) => c.toLowerCase() === 'end');
    if (textColIdx < 0 || startColIdx < 0 || endColIdx < 0) continue;

    const parts = [];
    let rest = payload;
    for (let c = 0; c < formatCols.length - 1; c++) {
      const comma = rest.indexOf(',');
      if (comma < 0) break;
      parts.push(rest.slice(0, comma).trim());
      rest = rest.slice(comma + 1);
    }
    parts.push(rest.trim());

    const start = parseAssTimestampSec(parts[startColIdx] ?? '');
    const end = parseAssTimestampSec(parts[endColIdx] ?? '');
    const rawDialogue = parts[textColIdx] ?? '';
    const cleaned = rawDialogue
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nnh]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    cues.push({
      index: cues.length + 1,
      start,
      end,
      text: cleaned,
      lineNo: i + 1,
    });
  }

  return cues;
}

/**
 * Compute median of numeric array.
 * @param {number[]} arr
 * @returns {number}
 */
function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Count Latin words and CJK characters in a string.
 * @param {string} text
 */
function countTokensAndCjk(text) {
  const s = String(text ?? '').trim();
  if (!s) return { words: 0, cjk: 0 };
  let cjk = 0;
  for (const ch of s) {
    if (CJK_CHAR_RE.test(ch)) cjk++;
  }
  const nonCjk = s.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').trim();
  const words = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return { words, cjk };
}

/**
 * Append a token onto an existing phrase buffer without ugly spaces before punctuation or between CJK chars.
 * @param {string} current
 * @param {string} nextToken
 * @returns {string}
 */
function joinToken(current, nextToken) {
  const tok = String(nextToken ?? '').trim();
  if (!tok) return current;
  if (!current) return tok;
  if (NO_LEADING_SPACE_RE.test(tok)) return current + tok;
  const lastChar = current[current.length - 1];
  const firstChar = tok[0];
  if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar)) {
    return current + tok;
  }
  return `${current} ${tok}`;
}

/**
 * Group word-level caption items into natural phrase cues.
 * @param {Array<{ index: number, start: number, end: number, text: string, lineNo: number, pageBreakAfter?: boolean }>} words
 * @param {{ gapSec?: number, maxSpanSec?: number, maxWords?: number, maxCjk?: number }} [opts]
 * @returns {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>}
 */
export function groupWordCues(words, opts = {}) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const gapSec = opts.gapSec ?? 0.35;
  const maxSpanSec = opts.maxSpanSec ?? 3.5;
  const maxWords = opts.maxWords ?? 10;
  const maxCjk = opts.maxCjk ?? 20;

  /** @type {Array<{ index: number, start: number, end: number, text: string, lineNo: number }>} */
  const groups = [];
  let cur = null;

  const flush = () => {
    if (!cur) return;
    groups.push({
      index: groups.length + 1,
      start: cur.start,
      end: cur.end,
      text: cur.text.trim(),
      lineNo: cur.lineNo,
    });
    cur = null;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const token = String(w.text ?? '').trim();
    if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || w.end <= w.start) {
      flush();
      groups.push({
        index: groups.length + 1,
        start: w.start,
        end: w.end,
        text: token,
        lineNo: w.lineNo ?? i + 1,
      });
      continue;
    }

    if (!cur) {
      cur = {
        start: w.start,
        end: w.end,
        text: token,
        lineNo: w.lineNo ?? i + 1,
      };
    } else {
      const gap = w.start - cur.end;
      const nextText = joinToken(cur.text, token);
      const span = w.end - cur.start;
      const counts = countTokensAndCjk(nextText);
      const shouldBreakBefore =
        gap >= gapSec ||
        span > maxSpanSec ||
        counts.words > maxWords ||
        counts.cjk > maxCjk;

      if (shouldBreakBefore) {
        flush();
        cur = {
          start: w.start,
          end: w.end,
          text: token,
          lineNo: w.lineNo ?? i + 1,
        };
      } else {
        cur.end = Math.max(cur.end, w.end);
        cur.text = nextText;
      }
    }

    if (w.pageBreakAfter === true || SENTENCE_END_RE.test(token)) {
      flush();
    }
  }
  flush();
  return groups;
}

/**
 * Parse JSON caption/word formats into canonical cue items.
 * @param {string} rawText
 * @param {{ fps?: number }} [opts]
 */
function parseJsonCaptions(rawText, opts = {}) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid captions JSON: ${err.message}`);
  }
  const fps = Number(opts.fps) > 0 ? Number(opts.fps) : 30;

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { format: 'json-empty', rawGranularity: 'cue', rawItems: [] };
    }
    const first = parsed[0];
    if (first && typeof first === 'object' && 'startMs' in first && 'endMs' in first) {
      const rawItems = parsed.map((item, idx) => ({
        index: idx + 1,
        start: Number(item.startMs) / 1000,
        end: Number(item.endMs) / 1000,
        text: String(item.text ?? '').trim(),
        lineNo: idx + 1,
        pageBreakAfter: Boolean(item.pageBreakAfter),
      }));
      return { format: 'remotion-captions-json', rawGranularity: 'word', rawItems };
    }
    if (first && typeof first === 'object' && 'from' in first && 'text' in first) {
      const rawItems = parsed.map((item, idx) => {
        const start = Number(item.from) / fps;
        let end;
        if (item.to !== undefined && item.to !== null) {
          end = Number(item.to) / fps;
        } else {
          const next = parsed[idx + 1];
          end = next && Number.isFinite(Number(next.from)) ? Math.max(start + 0.05, Number(next.from) / fps) : start + 0.25;
        }
        return {
          index: idx + 1,
          start,
          end,
          text: String(item.text ?? '').trim(),
          lineNo: idx + 1,
        };
      });
      return { format: 'raea-words-frames', rawGranularity: 'word', rawItems };
    }
    if (first && typeof first === 'object' && 'id' in first && 'start' in first && 'end' in first && 'text' in first) {
      const rawItems = parsed.map((item, idx) => ({
        index: idx + 1,
        start: Number(item.start),
        end: Number(item.end),
        text: String(item.text ?? '').trim(),
        lineNo: idx + 1,
      }));
      return { format: 'hyperframes-words-json', rawGranularity: 'word', rawItems };
    }
    if (first && typeof first === 'object' && 'start' in first && ('text' in first || 'word' in first)) {
      const rawItems = parsed.map((item, idx) => {
        const start = Number(item.start);
        let end;
        if (item.end !== undefined && item.end !== null) {
          end = Number(item.end);
        } else {
          const next = parsed[idx + 1];
          end = next && Number.isFinite(Number(next.start)) ? Math.max(start + 0.05, Number(next.start)) : start + 0.25;
        }
        return {
          index: idx + 1,
          start,
          end,
          text: String(item.text ?? item.word ?? '').trim(),
          lineNo: idx + 1,
        };
      });
      return { format: 'raea-words-sec', rawGranularity: 'word', rawItems };
    }
    throw new Error('Unrecognized captions JSON array schema');
  }

  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.lines)) {
      const rawItems = parsed.lines.map((item, idx) => {
        const start = Number(item.start);
        const end = item.end !== undefined && item.end !== null
          ? Number(item.end)
          : (item.dur !== undefined ? start + Number(item.dur) : NaN);
        return {
          index: idx + 1,
          start,
          end,
          text: String(item.text ?? '').trim(),
          lineNo: idx + 1,
        };
      });
      return { format: 'ai-anim-narration-json', rawGranularity: 'cue', rawItems };
    }

    const dgWords = parsed?.results?.channels?.[0]?.alternatives?.[0]?.words;
    if (Array.isArray(dgWords)) {
      const rawItems = dgWords.map((item, idx) => ({
        index: idx + 1,
        start: Number(item.start),
        end: Number(item.end),
        text: String(item.punctuated_word ?? item.word ?? '').trim(),
        lineNo: idx + 1,
      }));
      return { format: 'deepgram-json', rawGranularity: 'word', rawItems };
    }

    if (Array.isArray(parsed.segments)) {
      const rawItems = parsed.segments.map((item, idx) => ({
        index: idx + 1,
        start: Number(item.start),
        end: Number(item.end),
        text: String(item.text ?? '').trim(),
        lineNo: idx + 1,
      }));
      return { format: 'whisper-segments-json', rawGranularity: 'cue', rawItems };
    }

    if (Array.isArray(parsed.words)) {
      const rawItems = parsed.words.map((item, idx) => {
        const start = Number(item.start);
        const next = parsed.words[idx + 1];
        const end = item.end !== undefined && item.end !== null
          ? Number(item.end)
          : (next && Number.isFinite(Number(next.start)) ? Math.max(start + 0.05, Number(next.start)) : start + 0.25);
        return {
          index: idx + 1,
          start,
          end,
          text: String(item.text ?? item.word ?? '').trim(),
          lineNo: idx + 1,
        };
      });
      return { format: 'whisper-words-json', rawGranularity: 'word', rawItems };
    }
  }

  throw new Error('Unrecognized captions JSON schema');
}

/**
 * Parse subtitle/word-timestamp input across 8 supported formats and apply optional word grouping.
 * @param {string} rawText
 * @param {string} [ext]
 * @param {{ granularity?: 'auto'|'cue'|'word', fps?: number }} [opts]
 */
export function parseCaptionsInput(rawText, ext = '.srt', opts = {}) {
  const lowerExt = String(ext || '.srt').toLowerCase();
  const granularity = opts.granularity ?? 'auto';

  let format = 'srt';
  /** @type {'cue'|'word'} */
  let rawGranularity = 'cue';
  /** @type {Array<{ index: number, start: number, end: number, text: string, lineNo: number, pageBreakAfter?: boolean }>} */
  let rawItems = [];

  if (lowerExt === '.ass' || lowerExt === '.ssa') {
    format = 'ass';
    rawGranularity = 'cue';
    rawItems = parseAssCues(rawText);
  } else if (lowerExt === '.json') {
    const res = parseJsonCaptions(rawText, opts);
    format = res.format;
    rawGranularity = /** @type {'cue'|'word'} */ (res.rawGranularity);
    rawItems = res.rawItems;
  } else if (lowerExt === '.vtt') {
    format = 'vtt';
    rawGranularity = 'cue';
    rawItems = parseSrtOrVttCues(rawText, '.vtt');
  } else {
    format = 'srt';
    rawGranularity = 'cue';
    rawItems = parseSrtOrVttCues(rawText, '.srt');
  }

  let shouldGroup = false;
  if (rawGranularity === 'word' && rawItems.length > 0) {
    if (granularity === 'cue') {
      shouldGroup = true;
    } else if (granularity === 'auto') {
      const validDurs = rawItems
        .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
        .map((item) => item.end - item.start);
      const wordCounts = rawItems.map((item) => {
        const c = countTokensAndCjk(item.text);
        return c.words + c.cjk;
      });
      if (validDurs.length > 0 && median(validDurs) < 0.55 && median(wordCounts) <= 1.5) {
        shouldGroup = true;
      }
    }
  }

  const cues = shouldGroup ? groupWordCues(rawItems) : rawItems;
  /** @type {'cue'|'word'} */
  const granularityApplied = shouldGroup ? 'cue' : rawGranularity;

  return {
    format,
    rawGranularity,
    rawItems,
    cues,
    granularityApplied,
  };
}
