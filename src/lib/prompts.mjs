// @ts-check

/**
 * MCP Prompt definitions for video-qa-mcp (loaded on-demand via prompts/list & prompts/get).
 */
export const PROMPTS = [
  {
    name: 'video-qa-gate',
    description: 'Run deterministic post-render QA gate (specs, motion/density, rhythm, facts) and remediate or justify waivers.',
    arguments: [
      { name: 'video_path', description: 'Path to the rendered video file', required: true },
      { name: 'expect_size', description: 'Expected WxH (e.g. 1920x1080 or 1080x1920)', required: false },
      { name: 'expect_fps', description: 'Expected frame rate (e.g. 30 or 60)', required: false },
      { name: 'expect_audio', description: 'required | none', required: false },
      { name: 'facts_path', description: 'Path to FACTS.md for numeric verification', required: false },
      { name: 'captions_path', description: 'Path to SRT/VTT/ASS/JSON captions or word timestamps', required: false },
      { name: 'platform', description: 'Safe-zone preset (none|tiktok|reels|shorts|youtube|bilibili)', required: false },
      { name: 'external_report_path', description: 'Path to raea check.json or hyperframes check --json', required: false },
      { name: 'timeline_path', description: 'Path to scenes.json, timing.json, or HyperFrames HTML', required: false },
    ],
  },
  {
    name: 'blind-review-sop',
    description: 'Execute two-stage isolated blind review without creator self-grading bias.',
    arguments: [
      { name: 'video_path', description: 'Path to candidate video', required: true },
      { name: 'audience', description: 'Target viewer persona', required: false },
      { name: 'script_path', description: 'Path to script/brief (revealed ONLY in stage 2)', required: false },
      { name: 'facts_path', description: 'Path to FACTS.md (revealed ONLY in stage 2)', required: false },
    ],
  },
];

/**
 * Build a structured MCP prompts/get response.
 * @param {string} name
 * @param {Record<string, string | undefined>} [args]
 */
export function getPromptResult(name, args = {}) {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt) {
    throw new Error(`Unknown prompt: ${name}`);
  }
  const videoPath = String(args.video_path ?? '').trim();
  if (!videoPath) {
    throw new Error(`Missing required prompt argument: video_path`);
  }

  if (name === 'video-qa-gate') {
    const qaArgs = {
      video_path: videoPath,
      ...(args.expect_size ? { expect_size: args.expect_size } : {}),
      ...(args.expect_fps ? { expect_fps: Number(args.expect_fps) } : {}),
      ...(args.expect_audio ? { expect_audio: args.expect_audio } : {}),
      safe_zone: 'auto',
      ...(args.platform ? { platform: args.platform } : {}),
      ...(args.external_report_path ? { external_report_path: args.external_report_path } : {}),
      strict: true,
    };
    const steps = [
      `Run deterministic video QA on "${videoPath}":`,
      `1. Call \`qa_video\` with ${JSON.stringify(qaArgs)}. Never leave \`expect_size\`, \`expect_fps\`, or \`expect_audio\` as \`NOT_CHECKED\` if known from the brief.`,
      args.timeline_path
        ? `2. Call \`qa_rhythm\` with \`{ media_path: "${videoPath}", timeline_path: "${args.timeline_path}", strict: true }\`.`
        : `2. If the video has audio cuts or music, call \`qa_rhythm\` with \`{ media_path: "${videoPath}", strict: true }\`.`,
      args.captions_path
        ? `3. Call \`qa_captions\` with \`{ media_path: "${videoPath}", captions_path: "${args.captions_path}", strict: true }\` to verify subtitle/word timing & voiceover speech alignment.`
        : `3. If subtitles/captions exist, call \`qa_captions\` to catch silent cues or unsubtitled speech.`,
      args.facts_path && args.captions_path
        ? `4. Call \`qa_facts\` with \`{ facts_path: "${args.facts_path}", target_paths: ["${args.captions_path}"], strict: true }\` (also supports JSX/TSX, HTML, Manim .py, ASS, and render.json).`
        : `4. If \`FACTS.md\` exists, call \`qa_facts\` against subtitles, transcripts, HTML, Manim \`.py\`, \`render.json\`, or \`.tsx\`/\`.jsx\` source files.`,
      `5. Fix any \`floor\` failures immediately (never waivable). Fix \`reflex\` failures in the render source—only waive intentional editorial choices with specific \`guard\` + \`reason\` (>= 12 chars; \`external.error\`/\`external.warn\` also require \`rule\`).`,
    ];
    return {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text: steps.join('\n') } }],
    };
  }

  // blind-review-sop
  const audience = args.audience || 'First-time viewer unfamiliar with the topic';
  const lines = [
    `Execute a strict TWO-STAGE isolated blind review for "${videoPath}":`,
    `Stage 1 (Anonymous Inspection):`,
    `- Call \`review_blind\` with \`{ action: "prepare", video_path: "${videoPath}", audience: "${audience}", mode: "pack" }\` (keep \`include_images: false\` in your creator context).`,
    `- Spawn a FRESH, isolated subagent (or \`video-blind-reviewer\`). Give it ONLY \`requestId\`, \`work_dir\`, and the anonymous \`opening_0_3s.jpg\` / \`contact_sheet.jpg\` paths (or instruct it to call \`review_blind({ action: "status", requestId, work_dir, include_images: true })\`). Do NOT share scripts, briefs, \`FACTS.md\`, or source code.`,
    `- Wait for its \`blind_report\`: \`{ impression, hook_clarity, observations: [{ second, observation }] }\`.`,
    `Stage 2 (Unblind & Seal):`,
    `- Compare \`blind_report\` against the brief/script (${args.script_path || 'project brief'}) and facts (${args.facts_path || 'FACTS.md'}).`,
    `- Call \`review_blind\` with \`action: "verify"\`, \`requestId\`, \`blind_report\`, and all 4 narrative \`checks\` (\`question\`, \`causality\`, \`mapping\`, \`conclusion\`, each with \`status: "pass"|"revise"|"pending"\` and \`evidence\`).`,
  ];
  return {
    description: prompt.description,
    messages: [{ role: 'user', content: { type: 'text', text: lines.join('\n') } }],
  };
}
