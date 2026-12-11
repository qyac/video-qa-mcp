// @ts-check
import assert from 'node:assert/strict';
import { analyzeCaptionsAlignment, computeSpeechEnvelope, parseSubtitleCues } from '../src/lib/captions-probe.mjs';

export async function run() {
  // 1. Parse SRT & VTT cues
  const srt = [
    '1',
    '00:00:00,200 --> 00:00:02,000',
    'Hello <b>world</b>.',
    '',
    '2',
    '00:00:02,100 --> 00:00:04,000',
    'Second cue here.',
  ].join('\n');
  const srtCues = parseSubtitleCues(srt, '.srt');
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].text, 'Hello world.');
  assert.equal(srtCues[1].start, 2.1);

  const vtt = 'WEBVTT\n\n00:00.500 --> 00:02.000\nVTT line\n';
  const vttCues = parseSubtitleCues(vtt, '.vtt');
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].start, 0.5);

  // 2. Timing errors: invalid_timing (floor), overlap, past_eof, cps_too_high
  const badCues = [
    { index: 1, start: 2.0, end: 1.0, text: 'Backwards', lineNo: 2 },
    { index: 2, start: 1.0, end: 2.5, text: 'Normal cue', lineNo: 5 },
    { index: 3, start: 2.2, end: 4.5, text: 'Overlaps and past EOF with way too many words to read comfortably in two seconds', lineNo: 8 },
  ];
  const badRes = analyzeCaptionsAlignment(badCues, null, { duration: 4.0 });
  const badCodes = new Set(badRes.findings.map((f) => f.code));
  assert.ok(badCodes.has('captions.invalid_timing'));
  assert.ok(badCodes.has('captions.overlap'));
  assert.ok(badCodes.has('captions.past_eof'));
  assert.ok(badCodes.has('captions.cps_too_high'));

  // 3. Speech-band envelope: 1kHz speech-band burst at 0.2-1.8s, silent at 2.2-3.8s, unsubtitled speech at 4.2-6.6s
  const sr = 8000;
  const pcm = new Float32Array(sr * 7);
  const addTone = (fromSec, toSec) => {
    for (let i = Math.round(fromSec * sr); i < Math.round(toSec * sr); i++) {
      pcm[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }
  };
  addTone(0.2, 1.8);
  addTone(4.2, 6.6);
  const env = computeSpeechEnvelope(pcm, sr, 800);
  const speechCues = [
    { index: 1, start: 0.2, end: 1.8, text: 'Spoken line', lineNo: 2 },
    { index: 2, start: 2.2, end: 3.8, text: 'Silent cue', lineNo: 5 },
  ];
  const speechRes = analyzeCaptionsAlignment(speechCues, env, { duration: 7.0 });
  assert.ok(speechRes.findings.some((f) => f.code === 'captions.silent_cue'));
  assert.ok(speechRes.findings.some((f) => f.code === 'captions.unsubtitled_speech'));

  // 4. Clean aligned voiceover passes with 0 findings
  const cleanPcm = new Float32Array(sr * 4);
  for (let i = Math.round(0.2 * sr); i < Math.round(3.6 * sr); i++) {
    cleanPcm[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  const cleanEnv = computeSpeechEnvelope(cleanPcm, sr, 800);
  const cleanRes = analyzeCaptionsAlignment(
    [{ index: 1, start: 0.2, end: 3.6, text: 'Aligned narration', lineNo: 2 }],
    cleanEnv,
    { duration: 4.0 },
  );
  assert.equal(cleanRes.findings.length, 0);
}
