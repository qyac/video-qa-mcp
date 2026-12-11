# `@suan-11/video-qa-mcp` v0.3.0 规划与技术方案

> **定位**：面向 **Remotion、HyperFrames、`raea`、Manim、Motion Canvas、`ai-anim` 及扩散生成视频（Veo / Kling / Runway / Sora / Seedance）** 的**零依赖、跨引擎视频质检、事实核查与两阶段隔离盲审层**。
>
> **核心策略**：不卷渲染器，不做重依赖封装，专注全行业 AI 视频工具普遍缺失的**“导演与反 AI 味门禁”**——贝斯起拍卡点、反 PPT 动效密度、屏幕数字事实核查、零云端密钥两阶段隔离盲审、可审计豁免治理——并可无缝吸收 `raea check` / `hyperframes check` 报告进入同一道 CI 门禁。

---

## 一、2026-12 生态全景与竞品实证调研

### 1.1 五大目标渲染 / 编排生态（实证契约）

| 生态 | 核心形态与规模 | 关键输入 / 输出数据契约（已核实） | 质检盲区（`video-qa-mcp` 切入点） |
|---|---|---|---|
| **HyperFrames** (`heygen-com/hyperframes`, Apache-2.0) | HTML/CSS/GSAP 确定性渲染（~98.5k stars） | `index.html`、`compositions/*.html`、`variables.json`；`data-composition-id` / `data-start` / `data-duration` / `data-track-kind="captions"`；`transcribe --json` 输出 `[{ id, text, start, end }]`；`check --json` 输出 `{ ok, browserSkipped, lint, runtime, layout, motion, contrast, craft, hdr, snapshots }` | 偏重 DOM/布局/WCAG 对比度；缺低频贝斯起拍卡点、`FACTS.md` 数字防幻觉、零云端两阶段隔离盲审、跨轮次豁免留痕 |
| **Remotion** (`remotion-dev/remotion`, `remotion-dev/skills` ~5k stars) | React / TSX 帧驱动视频 | `@remotion/captions` JSON 数组 `[{ text, startMs, endMs, timestampMs, confidence, pageBreakAfter? }]`；`inputProps.json` / `default-props.json`；`.tsx/.jsx` | **官方无内置 `check` 命令**；社区依赖零散 FFmpeg 脚本或提示词，缺一站式门禁 |
| **`raea`** (`shinyobjectz/raea`, FSL-1.1-ALv2, ~6.2k stars) | Rust + Bevy 0.20 + V8 + Blitz/Vello；支持 TSX 与 HyperFrames HTML | 每次渲染自动写 `<name>.render.json`（含 `fps`/`width`/`height`/`frames: [{ frame, text: [{ text, opacity, box, ink, color, size }] }]`）；`words.json` 为词数组（`{ text, start }` 秒或 `{ text, from, to }` 帧）；`raea check -o check.json` 输出 `{ file, fps, findings: [{ check, level: "error"\|"warn"\|"note", about: [{ name, key? }], frames: [from, to] \| null, says, measure?, fix?, by }], passed }` | 对非 `raea` 渲染产物只查声音/响度/静帧；`raea ask`/`raea judge` 依赖 Cloudflare Workers AI (`clef-omni`) 或 Pro/Studio 付费池；不提供贝斯起拍拟合、`FACTS.md` 数字防幻觉、C7 匀速漂移 CV、1/3 面积并发、零云端隔离盲审及防复用的 `guard + reason` 豁免审计 |
| **OpenMontage** (`calesthio/OpenMontage`, AGPL-3.0, ~65.9k stars) & **Vex** (`AKMessi/vex`) | 多引擎 Agent 视频编排器（Remotion + HyperFrames + Blender + Manim） | 产出多引擎混剪 MP4、场景脚本、字幕与音频轨 | 跨引擎产物需要统一的**引擎无关**后置 QA MCP 作为最终验收关口 |
| **Manim / Motion Canvas / `ai-anim` / 扩散视频** | Python 数学动画、TS 节点动画、WebGL2/`film-html`、纯文生视频 | Manim `.py`（`Text` / `Title` / `MarkupText` / `Paragraph` / `Tex` / `MathTex` / `voiceover(text=...)`）+ `.srt`/`.ass`；`ai-anim` `*.narration.json`（`{ source, lines: [{ id, text, start, dur, words?: [{ w, start, end }] }] }`）；Whisper / Faster-Whisper / Deepgram JSON；纯 MP4 | 几乎无内置自动化防 PPT、防幻觉、音画对位与盲审能力 |

### 1.2 同类 QA / Skill 竞品对比

| 工具 / 方案 | 形态与依赖 | 优势 | 局限与 `@suan-11/video-qa-mcp` 差异化 |
|---|---|---|---|
| **`raea check`** | Rust 原生二进制（FSL-1.1） | 像素级文本裁切、人脸遮挡、暗部色块归因、P0–P3 分级 | 强绑定 `raea` 自身 `render.json`；语义评审需云端密钥；无贝斯起拍拟合、无 `FACTS.md`、无反收敛/漂移 CV、无隔离盲审 |
| **`hyperframes check`** | Node + 无头浏览器 | DOM 溢出、遮挡、WCAG 对比度、静态段扫描 | 仅限 HyperFrames HTML 工程；无事实表、无隔离盲审、无统一豁免审计 |
| **`instavar/mcp-server`** | 模板 + QA MCP | 覆盖 Remotion/HyperFrames 模板；`audit_video_qa` 调用视觉模型复核 | 重模板绑定；二审依赖托管 Qwen3.6-Plus API key；非纯本地零密钥 |
| **`agents-video-editing-skills`** | `SKILL.md` + `probe.py` | 实用 FFmpeg 检查剧本 | 非 MCP Server，无分级门禁、无 `FACTS.md` 扫描、无两阶段哈希密封盲审 |
| **`remotion-killer-skill`** | 纯 Markdown 技能 | 动效与排版经验丰富 | 无可执行 MCP 工具与确定性信号测量 |
| **`@suan-11/video-qa-mcp` (v0.3.0)** | **纯 Node >= 20 + FFmpeg，0 npm 依赖，MIT** | **跨引擎通用**、**纯本地零云端密钥**、**贝斯起拍 + C7 漂移 + 1/3 面积并发**、**`render.json`/TSX/HTML/Manim 全家桶数字防幻觉**、**SHA-256 密封两阶段隔离盲审**、**防敷衍豁免治理** | 不与 `raea`/`hyperframes` 抢 DOM/Bevy 排版检测，而是直接导入其 `check.json` 做**“导演与反 AI 味上层门禁”** |

### 1.3 各阵营定位矩阵

| 用户阵营 | `video-qa-mcp` 的角色定位 | 典型工作流 |
|---|---|---|
| **Remotion / Manim / Motion Canvas / 扩散视频** | **填补空白的一站式 QA + 审片门禁** | 渲染 MP4 → `gate`（技术/节奏/字幕/事实）→ `review_blind`（隔离盲审） |
| **`raea` / HyperFrames** | **原生 `check` 之上的“导演 / 节奏 / 事实 / 盲审”互补搭档层** | 引擎原生 `check -o check.json` → `video-qa-mcp gate --external-report check.json` → `review_blind` |

---

## 二、`v0.2.0` 代码级兼容缺口审计

基于 `d:\video-qa-mcp` 现状（`npm run check` 5/5 套件全绿，`tsc --noEmit` 0 错，0 第三方依赖，5 个 MCP 工具）：

1. **`src/lib/captions-probe.mjs` 仅支持 `.srt` / `.vtt`**
   - 无法解析 `@remotion/captions` JSON（毫秒级 `startMs`/`endMs`）、`raea` `words.json`（秒 `start` 或帧 `from/to`）、HyperFrames `transcribe --json`、Whisper/Deepgram JSON、`ai-anim` `*.narration.json` 与 `.ass`。
2. **词级字幕算法陷阱（关键隐患）**
   - 现有 `analyzeCaptionsAlignment`（`captions-probe.mjs:149-212`）预设整句字幕阈值：`minCueSec = 0.4`、`minSilentCueSec = 0.6`。
   - 若直接传入词级时间戳（单词通常 `0.15–0.35s`），会导致几乎每个词都误报 `captions.cps_too_high`（flash threshold），且 `captions.silent_cue` 因 `< 0.6s` 全部跳过而彻底失明。
3. **`src/lib/facts-probe.mjs` 多引擎提取盲区**
   - 传入 `raea` `*.render.json`、Remotion `inputProps.json` 或 HyperFrames `variables.json` 会回退到原始行扫描，将 `width: 1920`、`frame: 57`、`opacity: 1.0` 全数误报为 `facts.unverified_number`；
   - 传入 HyperFrames `.html` 会扫进 CSS 像素/色值与 `data-duration="15"`；
   - 传入 `.ass` 未剥离 `[Script Info]` / `[V4+ Styles]` 及 `Dialogue:` 时间/图层列；
   - 传入 Manim `.py` 被硬编码拒入 `unchecked_files`（`facts-probe.mjs:297`）；
   - 词级 JSON 若把数字与单位拆在相邻词（如 `"98"` + `"%"`），逐词扫描会拆断单位。
4. **`src/lib/tiers.mjs`、`src/lib/waivers.mjs` 与 `src/mcp-server.mjs` 无外部报告融合通道**
   - 无法导入 `raea check -o check.json` 或 `hyperframes check --json`；
   - `validateWaiver` 强校验 `FINDING_CODES[w.judge]`，若外部报告仅映射为粗粒度 code（如 `external.warn`），现有豁免会一次性放行所有外部警告，缺乏规则级精准控制。
5. **`src/lib/rhythm-probe.mjs` 无 `timeline_path` 切点直读**
   - 叠化/缓动转场常逃逸 `scdet` 硬切检测，无法直接读取 `raea` `scenes.json`、HyperFrames `index.html` 或 `ai-anim` `*.timing.json` 的精确切点。
6. **插件市场分发清单待补齐**
   - 仓库已有根目录 `plugin.json`、`mcp_config.json`、`skills/video-qa/SKILL.md`、`agents/video-blind-reviewer.md`，尚缺 `.claude-plugin/plugin.json` 与 `.agents/plugins/marketplace.json`。

---

## 三、v0.3.0 设计红线与架构原则

1. **零第三方 npm 依赖**：仅使用 Node.js >= 20 内置模块与外部 `ffmpeg`/`ffprobe`，npm 包体控制在 `<= 60 kB`（解压前）。
2. **数据契约兼容，运行态零耦合**：绝不引入 `remotion`、`raea`、`hyperframes`、`manim` 或浏览器依赖。
3. **MCP 工具面稳定**：`tools/list` 保持 5 个核心工具不变，全部通过向后兼容的可选字段扩展（注意 `mcp-server.mjs` 中所有 `inputSchema` 均启用 `additionalProperties: false`，必须同步更新 `TOOLS` 与 `src/cli.mjs`）；CLI 新增便捷组合子命令 `gate`。
4. **诚实失败原则**：不支持或损坏的输入显式报错或记入 `unchecked_files` / `floor` finding，严禁静默假绿。

---

## 四、五大工作包（WP1–WP5）技术规格

### WP1：多格式字幕与词点兼容 + 智能词组聚合

- **涉及文件**：新建 `src/lib/captions-formats.mjs`；更新 `src/lib/captions-probe.mjs`、`src/mcp-server.mjs`、`src/cli.mjs`。
- **支持格式（8 种自动识别）**：
  1. `.srt` / `.vtt`（已有）
  2. `.ass` / `.ssa`（解析 `[Events]` 的 `Format:` 字段顺序，抽取 `Dialogue:` 起止时间 `H:MM:SS.cc` 与 `Text` 列，剥离 `{...}` 覆写标签与 `\N`/`\n`/`\h`）
  3. `@remotion/captions` JSON 数组（`startMs` / `endMs` 毫秒转秒，保留 `pageBreakAfter`）
  4. `raea` `words.json` 数组（`{ text, start, end? }` 秒模式，或 `{ text, from, to? }` 帧模式——按 `ffprobe` 实测 `fps` 或显式 `fps` 换算；缺失 `end`/`to` 时用下一词起点或默认 `0.25s` 兜底）
  5. HyperFrames `transcribe --json`（`[{ id, text, start, end }]`）
  6. Whisper / Faster-Whisper / Deepgram JSON（兼容 `segments[]`、`words[]`、`results.channels[0].alternatives[0].words[]`）
  7. `ai-anim` `*.narration.json`（`{ lines: [{ text, start, dur }] }`）
- **词级→句级聚合（`groupWordCues`）**：
  - `qa_captions` 新增可选参数 `granularity?: 'auto' | 'cue' | 'word'`（默认 `'auto'`）与 `fps?: number`。
  - `auto` 判定为词级：输入来自词级格式，且中位单条时长 `< 0.55s` 且中位词数 `<= 1.5`。
  - 断句规则：相邻词间隔 `>= 0.35s`、词尾含 `[.!?。！？]`、`pageBreakAfter === true`、累计时长 `>= 3.5s`、或英文词数 `>= 10` / CJK 字数 `>= 20`。
  - **两段式校验**：先对原始条目执行 `captions.invalid_timing` 与 `captions.past_eof`；再对聚合后的句级 cues 执行 `captions.cps_too_high`、`captions.silent_cue`、`captions.unsubtitled_speech`。
  - **返回新增字段**：`detected_format`、`granularity_applied`、`raw_item_count`。

### WP2：多引擎事实核查提取器（含 `raea` `render.json` 运行时渲染态直查）

- **涉及文件**：新建 `src/lib/facts-extractors.mjs`；更新 `src/lib/facts-probe.mjs`。
- **5 个零依赖提取器**：
  1. **`raea` `*.render.json` 提取器（核心差异化亮点）**：
     - 识别条件：`Array.isArray(parsed?.frames) && typeof parsed?.fps === 'number'`。
     - 过滤 `opacity > 0.05` 且非空 `text`；按连续帧合并 run——若同一文本位置呈现前缀增长（打字机）或仅数字变化（计数器动画 `0% -> 42% -> 98.5%`），折叠为该 run **最终稳定帧**的文本，避免中间过渡帧产生几十条假阳性。
     - 行号/位置标注为 `frame <from>-<to>`，实现**无需 OCR、零依赖的运行时渲染画面数字真值核查**。
  2. **HTML 提取器（`.html` / `.htm`，HyperFrames & `raea` HTML）**：
     - 状态机剥离 `<!-- ... -->`、`<script>`、`<style>` 及标签内部属性，仅保留可见文本节点；可选解析 `<html data-composition-variables='[...]'>` 中 `type === 'string'` 的 `default` 文案。
  3. **Python / Manim 提取器（`.py`）**：
     - 剥离 `#` 注释，识别 Manim 文本构造（`Text` / `Title` / `MarkupText` / `Paragraph` / `Tex` / `MathTex` / `Code` 的首位置字符串或 `text=` 参数）、`voiceover(text=...)` 及文案字典键（`text`/`title`/`caption`/`narration`/`subtitle`）；支持三引号与 `r"..."`/`f"..."`（剔除 `{expr}` 插值），忽略 `font_size`/`buff`/`run_time` 等数值参数。
  4. **ASS / SSA 提取器（`.ass` / `.ssa`）**：
     - 仅抽取 `[Events]` 下 `Dialogue:` 的 `Text` 列并清洗 `{...}` 标签，彻底消除样式头/时间戳列误报。
  5. **结构化 JSON 分流**：
     - 按顺序分流：① `raea` `render.json` → ② WP1 字幕/词点 JSON（先聚合为句再提数，防止 `"98"` + `"%"` 拆断）→ ③ 配置对象（Remotion `inputProps.json` / HyperFrames `variables.json`：递归遍历对象，跳过 `width`/`height`/`fps`/`duration`/`durationInFrames`/`frame`/`seed`/`opacity`/`scale`/`volume`/`bpm`/`color`/`bg`/`src`/`url`/`path`/`id` 等非文案键与纯数字/色值/路径，仅扫字符串文案）。

### WP3：外部引擎报告融合 + 规则级豁免治理 + 平台安全区预设

- **涉及文件**：新建 `src/lib/external-reports.mjs`；更新 `src/lib/tiers.mjs`、`src/lib/waivers.mjs`、`src/lib/motion-probes.mjs`、`src/mcp-server.mjs`、`src/cli.mjs`。
- **外部报告导入**：`qa_video` 新增可选 `external_report_path?: string`：
  - **识别 `raea check -o check.json`**：校验 `Array.isArray(parsed?.findings)` 且元素含 `check` / `level` / `says`；映射 `error -> external.error`（`reflex`）、`warn -> external.warn`（`reflex`）、`note -> external.note`（`finish`）；`at = Array.isArray(frames) && fps > 0 ? Number((frames[0] / fps).toFixed(3)) : null`；`detail` 保留 `{ engine: 'raea', rule: f.check, frames, about, measure, fix, by }`。
  - **识别 `hyperframes check --json`**：抽取 `lint`/`layout`/`contrast`/`craft` 域中的错误与警告，映射为 `external.error` / `external.warn` / `external.note`，`detail` 保留 `{ engine: 'hyperframes', domain, rule, target, fix }`。
  - **损坏或不可识别报告**：发出 `floor` 级 `external.invalid_report`（不可豁免，严禁静默跳过）。
- **新增 Finding Codes（`src/lib/tiers.mjs`）**：
  - `external.invalid_report`（`floor`）
  - `external.error`（`reflex`）
  - `external.warn`（`reflex`）
  - `external.note`（`finish`）
- **规则级豁免增强（`src/lib/waivers.mjs`）**：
  - Waiver 条目新增可选字段 `rule?: string`（例如 `{ judge: "external.warn", rule: "brand", guard: "...", reason: "..." }`）。
  - 匹配逻辑：若 waiver 指定了 `rule`，则仅豁免 `finding.detail?.rule === waiver.rule` 的条目；未指定 `rule` 的旧豁免仍按 `judge` 生效，100% 向后兼容。
- **平台安全区预设**：
  - `qa_video` 新增可选 `platform?: 'none' | 'tiktok' | 'reels' | 'shorts' | 'youtube' | 'bilibili'`（复用既有 `8fps 480x270` 灰度缓冲，0 额外 FFmpeg pass），按平台实际 UI 遮挡区调整安全区掩膜；CLI 新增 `--platform`。

### WP4：时间线切点直读 + CLI `gate` 复合门禁

- **涉及文件**：新建 `src/lib/timeline-cuts.mjs`；更新 `src/lib/rhythm-probe.mjs`、`src/mcp-server.mjs`、`src/cli.mjs`、`src/lib/prompts.mjs`。
- **时间线切点直读**：`qa_rhythm` 新增可选 `timeline_path?: string`：
  - 支持 `raea` `scenes.json`（场景边界 `start`/`from` 秒或帧）、HyperFrames `index.html`（顶层剪辑 `data-start`/`data-duration`，排除 `data-track-kind="captions"` 与 `<audio>`）、`ai-anim` `*.timing.json`（段 `start`）。
  - 优先级：显式 `cuts` > `timeline_path` > `scdet` 自动检测；返回中明确标注 `cutsSource`（如 `'timeline:raea-scenes'`）。
- **CLI `gate` 一体化命令**：
  - `video-qa-mcp gate <video.mp4> [--rhythm] [--timeline <path>] [--captions <file>] [--facts <FACTS.md> --targets <a,b>] [--external-report <file>] [--platform <name>] [--waivers <path>] [--strict] [--json]`
  - 一次调用串行/并行汇总技术、节奏、字幕、事实与外部报告结果，输出统一 `ok` 与退出码（`0` 通过 / `1` 门禁失败 / `2` 参数或运行时错），方便直接插入 GitHub Actions / pre-commit hook。
- **MCP Prompts 更新**：同步更新 `src/lib/prompts.mjs` 中的 `video-qa-gate`，补充多引擎输入提示。

### WP5：生态分发包装、四引擎离线夹具与 GTM 发布清单

- **插件市场标准化**：
  - 新增 `.claude-plugin/plugin.json` 与 `.agents/plugins/marketplace.json`；
  - 更新 `plugin.json`、`package.json`（升级 `0.3.0`，补全 `keywords`: `raea`, `hyperframes`, `manim`, `captions`, `video-eval`）及 `skills/video-qa/SKILL.md`（补充 Remotion / `raea` / HyperFrames / Manim 修复对照与搭配指南）。
- **四引擎离线夹具与示例（`examples/`，零外部依赖）**：
  1. `examples/remotion/`（TSX + `@remotion/captions` JSON + `inputProps.json` + `FACTS.md`）
  2. `examples/raea/`（TSX + 含动态计数器的 `render.json` + 秒/帧两版 `words.json` + `check.json` + `FACTS.md`）
  3. `examples/hyperframes/`（`index.html` + `variables.json` + `transcribe.json` + `check.json`）
  4. `examples/manim/`（`scene.py` + `captions.ass` + `FACTS.md`）
- **文档与首发推广**：
  - 重写 `README.md` / `README.zh-CN.md`，置顶「五大引擎支持与互补矩阵」及 Claude Code / Codex / Cursor / Antigravity / GitHub Actions 10 秒接入配置；
  - 真实样片端到端实测：使用本地已验收的 Remotion 样片 + 1 条 `raea-films` / HyperFrames 公开样片跑通全链路数据写入 README；
  - 发布流程：`npm pack --dry-run` 校验（0 第三方依赖、`<= 60 kB`）→ `npm publish` (`@suan-11/video-qa-mcp@0.3.0`) → GitHub Release → 提交收录至 `clonn/awesome-agent-video-skills`、skills.sh 与 MCP Registry。

---

## 五、分阶段实施里程碑与验收标准

| 阶段 | 包含工作包 | 预计工作量 | 自动化验收标准 |
|---|---|---|---|
| **Phase 1** | WP1 + WP2 | 1.5–2 天 | 新增 `test/unit-captions-formats.test.mjs` 与 `test/unit-facts-extractors.test.mjs`；`npm run check` 全绿；词级字幕 0 误报；`render.json` 动态计数器仅校验终态数值 |
| **Phase 2** | WP3 + WP4 | 1.5–2 天 | 新增 `test/unit-external-reports.test.mjs` 与 `test/unit-timeline-cuts.test.mjs`，扩展 `test/e2e-mcp-cli.test.mjs`；`npm run check` 全绿；`external.invalid_report` 不可豁免且阻断；CLI `gate` 与 MCP 工具退出码一致 |
| **Phase 3** | WP5 | 1 天 | 四引擎离线夹具全跑通；真实 Remotion + `raea`/HyperFrames 样片实测完成；`npm pack --dry-run` 体积 `<= 60 kB` 且 `dependencies: {}`；打 tag 发布 `v0.3.0` |

---

## 六、核心风险与避坑清单

1. **词级字幕假阳性**：若不聚合直接跑 `cps_too_high` / `silent_cue`，词级 JSON 会全线报错或漏检 → 必须按 WP1 先做 `groupWordCues` 句级聚合再检测。
2. **`render.json` 计数器中间帧假阳性**：数字递增动画每一帧都不同，直接扫全帧会报几十条未核实数字 → WP2 必须折叠同位置递增 run，仅校验稳定终值。
3. **`words.json` 帧与秒混用**：`raea` 允许 `{ start }`（秒）或 `{ from }`（帧）→ 必须严格区分字段名，帧模式优先读取 `ffprobe` 实测 `fps`。
4. **`external.error` 豁免过宽**：若只按 `judge: "external.error"` 豁免，会把所有外部错误一起放行 → WP3 必须支持 `waiver.rule` 精准匹配 `detail.rule`。
5. **HTML / JSON 布局数字污染**：`width: 1920`、`data-duration="15"` 等非文案数字混入事实核查 → 严格限定 HTML 可见文本节点与 JSON 非技术键白/黑名单。
6. **MCP `additionalProperties: false` 漂移**：`mcp-server.mjs` 所有 tool schema 均禁止未声明字段，新增 `granularity` / `fps` / `external_report_path` / `platform` / `timeline_path` 时必须同步更新 `TOOLS` 与 `cli.mjs`。
7. **过度设计延误发版**：坚持只做文件与 JSON 数据契约兼容，绝不引入浏览器或渲染器运行时依赖。

---

## 七、已拍板决策（2026-12-11）

1. **`raea` 的 `level: "error"`（P0/P1）映射**：已拍板映射为 `reflex`（`--strict` 阻断，允许带证据豁免，对齐 `raea --despite` 语义）。
   - **安全护栏**：`external.error` 与 `external.warn` 豁免**强制要求**填写非空 `rule` 字段（禁止 `*` 通配符）精准匹配 `finding.detail.rule`。
2. **`platform` 安全区细分预设**（`tiktok` / `reels` / `shorts` / `youtube` / `bilibili`）：已拍板纳入 v0.3.0（复用既有单 pass 灰度缓冲）。
3. **真实样片实测范围**：已拍板在 Phase 3 直接使用 `d:\ai-anim\out\_remotion-migration\acceptance\` 下现成的 Remotion 样片（如 `paperfold.audio.remotion.draft.mp4`、`native-full.remotion.draft.mp4`）+ 1 条 `raea-films` / HyperFrames 公开样片跑全链路实测并写入 README。
4. **测试迁移备注**：`test/unit-facts.test.mjs` 中原以 `scene.py` 作为不支持后缀用例；v0.3.0 支持 `.py` 后须改为 `scene.rs` 验证 `unchecked_files`，并补充断言 `.py` 进入 `scanned_code_files`。
