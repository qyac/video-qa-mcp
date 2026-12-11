# `@suan-11/video-qa-mcp`

> **Engine-agnostic video QA, beat alignment, fact-table verification, and two-stage blind review for AI video agents** (Remotion, HyperFrames, Manim, FFmpeg, or diffusion renders).

[中文文档 (README.zh-CN.md)](./README.zh-CN.md)

## Why This Exists

AI coding agents can now generate videos with Remotion, HyperFrames, or Manim, but they lack an automated quality gate that catches:
- **Dead PPT holds** (`density.static_span` > 3.5s, `density.sparse_windows` > 25%)
- **Mid-video black flashes & silent audio** (`black.mid_film`, `audio.silent`)
- **Uniform drift without visual punctuation** (`motion.uniform_drift`) or **1/3 screen clutter** (`motion.crowded_area`)
- **Off-beat cuts** (`rhythm.off_beat` via low-frequency bass onset least-squares fitting)
- **Hallucinated numbers in subtitles/scripts** (`facts.unverified_number` vs `FACTS.md`)
- **Self-grading bias** (two-stage `review_blind`: anonymous contact-sheet inspection before revealing the brief)

Zero third-party npm dependencies. Requires **Node.js >= 20** and **`ffmpeg` / `ffprobe`** in `PATH` (or `VIDEO_QA_FFMPEG` / `VIDEO_QA_FFPROBE`).

---

## Quick Start (10 Seconds)

### Claude Code
```sh
claude mcp add video-qa -- npx -y @suan-11/video-qa-mcp
```

### Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.video_qa]
command = "npx"
args = ["-y", "@suan-11/video-qa-mcp"]
```

### Cursor / Windsurf / Antigravity (`mcpServers`)
```json
{
  "mcpServers": {
    "video-qa": {
      "command": "npx",
      "args": ["-y", "@suan-11/video-qa-mcp"]
    }
  }
}
```

### Standalone CLI (GitHub Actions / Local)
```sh
npx @suan-11/video-qa-mcp check --strict out.mp4 --expect-size 1920x1080 --expect-fps 60 --expect-audio required
npx @suan-11/video-qa-mcp rhythm --strict out.mp4
npx @suan-11/video-qa-mcp facts FACTS.md captions.srt --waivers .video-qa/waivers.json --strict
npx @suan-11/video-qa-mcp blind prepare out.mp4
npx @suan-11/video-qa-mcp blind verify <requestId> --blind-report @blind.json --checks @checks.json
npx @suan-11/video-qa-mcp waivers .video-qa/waivers.json --add --judge density.static_span --guard "shot_2 holds formula" --reason "Narration explains equation for 4.2s" --target out.mp4
```

---

## 4 MCP Tools

| Tool | Purpose | Key Output |
|---|---|---|
| `qa_video` | Single-pass FFmpeg decode check, black/freeze, event density, 1/3 area concurrency, C7 drift CV, EBU R128 loudness, expectation checks (`NOT_CHECKED` when omitted) | `{ ok, tiers: { floor, reflex, finish }, specs, motion, findings }` |
| `qa_rhythm` | Low-pass bass onset beat grid + least-squares refinement; auto-detects hard cuts if omitted | `{ ok, status, bpm, medianOffsetMs, onBeatRatio, worstCuts }` |
| `qa_facts` | Strips SRT/VTT cue numbers & timestamps, verifies numeric claims against `FACTS.md` (`.tsx`/`.js` reported as `unchecked_files`) | `{ ok, verified_count, unverified_count, unverified, unchecked_files }` |
| `review_blind` | `prepare` -> extracts `opening_0_3s.jpg` + `contact_sheet.jpg` + SHA-256; `verify` -> checks hash, seals `blind.json` & 4 narrative checks (`question`, `causality`, `mapping`, `conclusion`). Pass `include_images: true` on `prepare`/`status` to return base64 JPEG MCP image blocks. | `{ requestId, status, artifacts, blind_instructions }` |

## Agent Skill & MCP Prompts

- **Install Agent Skill**: `npx skills add suan-11/video-qa-mcp` (or print bundled `SKILL.md` with `npx @suan-11/video-qa-mcp skill`).
- **Built-in MCP Prompts** (`prompts/list`): `video-qa-gate` (deterministic QA + remediation SOP) and `blind-review-sop` (isolated subagent blind review).
- **Plugin Bundle**: Repository includes `plugin.json`, `mcp_config.json`, `skills/video-qa/SKILL.md`, and `agents/video-blind-reviewer.md`.

## Three-Tier Verdict Model & Waivers

- **`floor`** (never waivable): `decode.corrupt`, `media.no_video`, `spec.*` mismatches, `waiver.invalid`
- **`reflex`** (warns by default, fails under `--strict`, waivable in `.video-qa/waivers.json` with `judge + guard + reason >= 12 chars`): `black.mid_film`, `freeze.long_hold`, `audio.silent`, `density.static_span`, `density.sparse_windows`, `motion.crowded_area`, `motion.uniform_drift`, `rhythm.off_beat`, `facts.unverified_number`
- **`finish`** (telemetry only): `black.fade_in`, `black.fade_out`, `audio.loudness_offset`, `audio.lra_wide`, `motion.crowded_blocks`, `loop.seam_gap`, `waiver.house_style`

## Run Tests, Typecheck & Before/After Demo

```sh
npm run check
npm run demo
```

## License

MIT
