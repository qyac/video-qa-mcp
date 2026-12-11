// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  extractAssTextLines,
  extractHtmlVisibleLines,
  extractPythonManimLines,
  extractRaeaRenderText,
  extractStructuredJsonLines,
} from '../src/lib/facts-extractors.mjs';
import { verifyFactsAgainstFiles } from '../src/lib/facts-probe.mjs';

export async function run() {
  // 1. raea render.json: counter & typewriter run folding + opacity=0 skip
  const renderJson = {
    fps: 30,
    width: 1920,
    height: 1080,
    frames: [
      { frame: 0, text: [{ text: '0%', opacity: 1 }, { text: 'Hidden 999%', opacity: 0 }] },
      { frame: 1, text: [{ text: '42%', opacity: 1 }] },
      { frame: 2, text: [{ text: '98.5%', opacity: 1 }, { text: 'Re', opacity: 1 }] },
      { frame: 3, text: [{ text: '98.5%', opacity: 1 }, { text: 'Ren', opacity: 1 }] },
      { frame: 4, text: [{ text: 'Render 77%', opacity: 1 }] },
    ],
  };
  const renderLines = extractRaeaRenderText(renderJson);
  assert.equal(renderLines.some((l) => l.text.includes('999%')), false, 'opacity 0 text must be skipped');
  assert.equal(renderLines.some((l) => l.text === '0%'), false, 'intermediate counter value 0% must fold');
  assert.equal(renderLines.some((l) => l.text === '42%'), false, 'intermediate counter value 42% must fold');
  assert.ok(renderLines.some((l) => l.text === '98.5%' && l.location === 'frame 0-3'), `Expected folded 98.5%, got ${JSON.stringify(renderLines)}`);

  // 2. HyperFrames HTML: strips <style>/<script>/comments/attrs, keeps visible text & data-composition-variables string defaults
  const html = `<!doctype html>
<html data-composition-variables='[{"name":"headline","type":"string","default":"120ms latency"},{"name":"width","type":"number","default":1920}]'>
<head>
  <style>.box { width: 1920px; z-index: 999; }</style>
  <script>const secret = 888;</script>
</head>
<body>
  <!-- 777% ignored comment -->
  <div data-start="0" data-duration="3.5" style="opacity: 0.9">
    <h1>3.2x faster builds</h1>
  </div>
</body>
</html>`;
  const htmlLines = extractHtmlVisibleLines(html);
  const htmlJoined = htmlLines.map((l) => l.text).join(' | ');
  assert.ok(htmlJoined.includes('120ms latency'));
  assert.ok(htmlJoined.includes('3.2x faster builds'));
  assert.equal(htmlJoined.includes('1920'), false);
  assert.equal(htmlJoined.includes('888'), false);
  assert.equal(htmlJoined.includes('777%'), false);

  // 3. Manim Python: skips comments and font_size/buff, catches Text/Tex/voiceover
  const py = `
# 999% comment should be ignored
class Demo(Scene):
    def construct(self):
        t = Text("3.2x speedup", font_size=48, buff=0.5)
        m = MathTex(r"99.9% accuracy")
        self.voiceover(text=f"Measured across {n} 10,000 runs")
        meta = {"caption": "45ms p99"}
`;
  const pyLines = extractPythonManimLines(py);
  const pyJoined = pyLines.map((l) => l.text).join(' | ');
  assert.ok(pyJoined.includes('3.2x speedup'));
  assert.ok(pyJoined.includes('99.9% accuracy'));
  assert.ok(pyJoined.includes('10,000 runs'));
  assert.ok(pyJoined.includes('45ms p99'));
  assert.equal(pyJoined.includes('999%'), false);
  assert.equal(pyJoined.includes('48'), false);
  assert.equal(pyJoined.includes('0.5'), false);

  // 4. ASS & inputProps.json & split word JSON ("98" + "%")
  const assLines = extractAssTextLines('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\\b1}14% growth');
  assert.equal(assLines[0].text, '14% growth');

  const inputProps = JSON.stringify({
    width: 1920,
    fps: 60,
    backgroundColor: '#001122',
    headline: 'Achieved 98% pass rate',
    logoSrc: './assets/logo-2x.png',
  });
  const propLines = extractStructuredJsonLines(inputProps);
  assert.equal(propLines.length, 1);
  assert.equal(propLines[0].text, 'Achieved 98% pass rate');

  const splitWords = JSON.stringify([
    { text: 'Achieved', startMs: 0, endMs: 200 },
    { text: '98', startMs: 200, endMs: 350 },
    { text: '%', startMs: 350, endMs: 450 },
  ]);
  const splitLines = extractStructuredJsonLines(splitWords);
  assert.equal(splitLines[0].text, 'Achieved 98%');

  // 5. End-to-end verifyFactsAgainstFiles with HTML + PY + render.json
  const tmp = mkdtempSync(path.join(tmpdir(), 'vqa-extractors-'));
  try {
    const facts = path.join(tmp, 'FACTS.md');
    writeFileSync(facts, '- Speedup: 3.2x\n- Accuracy: 98.5%\n', 'utf8');
    const htmlFile = path.join(tmp, 'index.html');
    writeFileSync(htmlFile, '<h1>3.2x</h1><p>77% bogus</p>', 'utf8');
    const renderFile = path.join(tmp, 'out.render.json');
    writeFileSync(renderFile, JSON.stringify({
      fps: 30,
      frames: [
        { frame: 0, text: [{ text: '0%', opacity: 1 }] },
        { frame: 1, text: [{ text: '98.5%', opacity: 1 }] },
      ],
    }), 'utf8');

    const res = verifyFactsAgainstFiles(facts, [htmlFile, renderFile]);
    assert.equal(res.verified_count, 2, '3.2x and folded 98.5% should verify');
    assert.equal(res.unverified_count, 1, '77% bogus should fail');
    assert.equal(res.unverified[0].token, '77%');
    assert.equal(res.scanned_code_files.includes(htmlFile), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
