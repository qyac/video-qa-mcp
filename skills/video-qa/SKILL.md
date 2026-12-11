---
name: video-qa
description: Automated post-render video QA, beat alignment, fact-table verification, and two-stage isolated blind review for Remotion, HyperFrames, Manim, FFmpeg, or AI-generated videos. Use after rendering any video draft or before delivering final media.
---

# Video QA & Two-Stage Blind Review

Run deterministic signal checks and isolated blind review before delivering any rendered video.

## Step 1: Lock Explicit Specs & Run Deterministic Gate

Never leave `expect_size`, `expect_fps`, or `expect_audio` as `NOT_CHECKED` when known from the brief:
- **Landscape 16:9**: `1920x1080` | **Portrait 9:16**: `1080x1920`
- Call `qa_video({ video_path, expect_size, expect_fps, expect_audio, safe_zone: "auto", strict: true })`.
- If the cut has music/beats, call `qa_rhythm({ media_path, strict: true })` (auto-detects native-FPS hard cuts via `scdet` and fits bass onsets).
- If subtitles/captions exist, call `qa_captions({ media_path, captions_path, strict: true })` to verify timing, CPS, and voiceover speech alignment.
- If a `FACTS.md` exists, call `qa_facts({ facts_path, target_paths, strict: true })` against `.srt`/`.vtt`/`.md`/`.txt` or `.tsx`/`.jsx`/`.ts`/`.js` (visible JSX text & copy keys are scanned; layout/CSS props are ignored).

## Step 2: Remediate Findings (or Justify Waivers)

| Finding Code | Tier | Remediation in Remotion / Manim / FFmpeg |
|---|---|---|
| `decode.corrupt`, `media.no_video`, `spec.*`, `waiver.invalid` | `floor` | **Never waivable.** Fix render settings, codec, or resolution and re-render. |
| `black.mid_film` | `reflex` | Remove unintended blank gap or extended (>1.5s) black hold; keep fade-in/out <= 1.5s. |
| `freeze.long_hold`, `density.static_span` | `reflex` | Break holds > 3.5s with progressive visual reveals, callouts, or B-roll. **Do NOT** add global constant pan/zoom (triggers `motion.uniform_drift`). |
| `density.sparse_windows` | `reflex` | Tighten dead 2s windows so pacing stays active relative to the video mean. |
| `motion.crowded_area` | `reflex` | Keep simultaneous pixel changes <= 33% of frame area (avoid full-screen background animations behind foreground text). |
| `motion.uniform_drift` | `reflex` | Replace constant linear camera drift (CV < 0.30) with eased beats, holds, and punctuated transitions. |
| `layout.safe_zone_intrusion` | `reflex` | Move text/HUD elements out of portrait top 10% / bottom 20% / right 15% (or landscape 5–10% margins). |
| `audio.silent` | `reflex` | Fix missing mix or muted track (`peak <= -60 dB`). |
| `rhythm.off_beat` | `reflex` | Shift cut timestamps in `worstCuts` by `-offsetMs` onto `nearestBeatSec` (rounded to nearest frame). |
| `captions.invalid_timing` | `floor` | **Never waivable.** Fix `end <= start` or out-of-order subtitle timestamps. |
| `captions.silent_cue`, `captions.unsubtitled_speech`, `captions.overlap`, `captions.past_eof` | `reflex` | Re-align subtitle cue timestamps to voiceover speech bursts or add missing cues. |
| `facts.unverified_number` | `reflex` | Fix hallucinated number in captions/script/JSX OR add the verified source figure to `FACTS.md`. |

- **Waiver discipline**: Only waive `reflex` findings for intentional editorial choices (e.g., holding a complex equation). Every waiver in `.video-qa/waivers.json` must include `judge`, `guard` (verifiable evidence), `reason` (>= 12 unique chars—never reuse boilerplate), and optional `target`.

## Step 3: Two-Stage Isolated Blind Review (Anti-Bias)

**Never** generate `blind_report` in the same creator context that wrote the script or code.

1. **Prepare**: Call `review_blind({ action: "prepare", video_path, audience, mode: "pack" })` with `include_images: false`.
2. **Delegate Stage 1**: Spawn a fresh, isolated subagent (or `video-blind-reviewer`) with ONLY `requestId`, `work_dir`, and the anonymous `opening_0_3s.jpg` + `contact_sheet.jpg` paths (or instruct it to call `review_blind({ action: "status", requestId, work_dir, include_images: true })`). Do **not** pass scripts, briefs, `FACTS.md`, or source files.
3. **Unblind & Seal (Stage 2)**: Once the subagent returns `blind_report` (`{ impression, hook_clarity, observations: [{ second, observation }] }`), compare it against the brief/`FACTS.md` and call `review_blind({ action: "verify", requestId, work_dir, blind_report, script_or_brief_path, facts_path, checks })` covering `question`, `causality`, `mapping`, and `conclusion`.
