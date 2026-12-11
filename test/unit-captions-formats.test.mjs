// @ts-check
import assert from 'node:assert/strict';
import { groupWordCues, parseCaptionsInput } from '../src/lib/captions-formats.mjs';
import { analyzeCaptionsAlignment } from '../src/lib/captions-probe.mjs';

export async function run() {
  // 1. ASS format with override tags and \N newlines
  const ass = [
    '[Script Info]',
    'Title: Test',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:00.50,0:00:02.50,Default,,0,0,0,,{\\an8}Hello\\Nworld, 98.5%!',
    'Dialogue: 0,0:00:03.00,0:00:05.00,Default,,0,0,0,,Second line',
  ].join('\n');
  const assRes = parseCaptionsInput(ass, '.ass');
  assert.equal(assRes.format, 'ass');
  assert.equal(assRes.cues.length, 2);
  assert.equal(assRes.cues[0].start, 0.5);
  assert.equal(assRes.cues[0].end, 2.5);
  assert.equal(assRes.cues[0].text, 'Hello world, 98.5%!');

  // 2. @remotion/captions JSON (word-level, auto-grouped into phrase cues)
  const remotionJson = JSON.stringify([
    { text: 'Speedup', startMs: 0, endMs: 220, timestampMs: 110, confidence: 0.99 },
    { text: 'is', startMs: 220, endMs: 360, timestampMs: 290, confidence: 0.99 },
    { text: '3.2x.', startMs: 360, endMs: 650, timestampMs: 500, confidence: 0.99 },
    { text: 'Zero', startMs: 1200, endMs: 1450, timestampMs: 1320, confidence: 0.99 },
    { text: 'compromise', startMs: 1450, endMs: 1850, timestampMs: 1650, confidence: 0.99 },
  ]);
  const remRes = parseCaptionsInput(remotionJson, '.json');
  assert.equal(remRes.format, 'remotion-captions-json');
  assert.equal(remRes.rawGranularity, 'word');
  assert.equal(remRes.granularityApplied, 'cue');
  assert.equal(remRes.rawItems.length, 5);
  assert.equal(remRes.cues.length, 2);
  assert.equal(remRes.cues[0].text, 'Speedup is 3.2x.');
  assert.equal(remRes.cues[1].text, 'Zero compromise');

  // Granularity 'word' override keeps individual tokens
  const remWord = parseCaptionsInput(remotionJson, '.json', { granularity: 'word' });
  assert.equal(remWord.granularityApplied, 'word');
  assert.equal(remWord.cues.length, 5);

  // Two-stage validation: grouped cues pass CPS check (no false positive on 0.22s word), while rawItem EOF still triggers past_eof
  const alignOk = analyzeCaptionsAlignment(remRes.cues, null, { duration: 2.5, rawItems: remRes.rawItems });
  assert.equal(alignOk.findings.some((f) => f.code === 'captions.cps_too_high'), false);

  // 3. raea words.json (frame-based with missing `to`)
  const raeaFrames = JSON.stringify([
    { text: 'Frame', from: 0 },
    { text: 'accurate', from: 15 },
    { text: '98%', from: 30, to: 45 },
  ]);
  const raeaRes = parseCaptionsInput(raeaFrames, '.json', { fps: 30 });
  assert.equal(raeaRes.format, 'raea-words-frames');
  assert.equal(raeaRes.rawItems[0].start, 0);
  assert.equal(raeaRes.rawItems[0].end, 0.5);
  assert.equal(raeaRes.cues.length, 1);
  assert.equal(raeaRes.cues[0].text, 'Frame accurate 98%');

  // 4. HyperFrames transcribe --json
  const hfJson = JSON.stringify([
    { id: 'w1', text: 'HyperFrames', start: 0.1, end: 0.45 },
    { id: 'w2', text: 'renders', start: 0.46, end: 0.8 },
    { id: 'w3', text: 'HTML.', start: 0.81, end: 1.2 },
  ]);
  const hfRes = parseCaptionsInput(hfJson, '.json');
  assert.equal(hfRes.format, 'hyperframes-words-json');
  assert.equal(hfRes.cues.length, 1);
  assert.equal(hfRes.cues[0].text, 'HyperFrames renders HTML.');

  // 5. ai-anim *.narration.json
  const aiAnimJson = JSON.stringify({
    source: 'brief.md',
    lines: [
      { id: 'hook', text: 'Why do renders drift?', start: 0, dur: 2.2 },
      { id: 'body', text: 'Because frames mutate state.', start: 2.4, dur: 2.5 },
    ],
  });
  const aiRes = parseCaptionsInput(aiAnimJson, '.json');
  assert.equal(aiRes.format, 'ai-anim-narration-json');
  assert.equal(aiRes.granularityApplied, 'cue');
  assert.equal(aiRes.cues.length, 2);
  assert.equal(aiRes.cues[0].end, 2.2);

  // 6. Deepgram JSON + Whisper segments/words JSON
  const deepgram = JSON.stringify({
    results: {
      channels: [{
        alternatives: [{
          words: [
            { word: 'hello', punctuated_word: 'Hello', start: 0.0, end: 0.25 },
            { word: 'world', punctuated_word: 'world!', start: 0.26, end: 0.6 },
          ],
        }],
      }],
    },
  });
  const dgRes = parseCaptionsInput(deepgram, '.json');
  assert.equal(dgRes.format, 'deepgram-json');
  assert.equal(dgRes.cues.length, 1);
  assert.equal(dgRes.cues[0].text, 'Hello world!');

  const whisperSeg = JSON.stringify({
    segments: [{ start: 0, end: 2.4, text: 'Whisper segment one.' }],
  });
  assert.equal(parseCaptionsInput(whisperSeg, '.json').format, 'whisper-segments-json');

  const whisperWords = JSON.stringify({
    words: [
      { word: 'Word', start: 0.0, end: 0.25 },
      { word: 'one', start: 0.26, end: 0.55 },
    ],
  });
  assert.equal(parseCaptionsInput(whisperWords, '.json').format, 'whisper-words-json');

  // 7. groupWordCues CJK joining without spurious spaces
  const cjkGrouped = groupWordCues([
    { index: 1, start: 0, end: 0.2, text: '性', lineNo: 1 },
    { index: 2, start: 0.2, end: 0.4, text: '能', lineNo: 2 },
    { index: 3, start: 0.4, end: 0.6, text: '98', lineNo: 3 },
    { index: 4, start: 0.6, end: 0.8, text: '%', lineNo: 4 },
  ]);
  assert.equal(cjkGrouped[0].text, '性能 98%');

  // 8. Unrecognized JSON must throw
  assert.throws(() => parseCaptionsInput(JSON.stringify({ foo: 'bar' }), '.json'), /Unrecognized captions JSON/);
}
