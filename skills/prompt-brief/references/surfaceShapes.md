# Rewritten Prompt Shapes by Target Surface

Keep every rewritten prompt **surgical, concrete, and free of roleplay fluff**.
Point directly at where context lives in the codebase, name the gold-standard
reference and load-bearing constraints, mandate real instruments / throwaway
probes, and gate completion on an outside judge.

---

## 1. Engineering Feature / Bugfix Prompt (`--for prompt`)

### Worked Example (Provenance + Gold Standard + Depth)

**Raw user ask**:
> Web 端的消息排队和插队（steer）逻辑老是乱序，帮我修好

**Step 1 — Pre-Rewrite Diagnosis**:
- **Context & Gold Standard**:
  - *Where info lives*: CLI queue implementation (`src/cli/messageQueue.ts`) + Web thread composer/store (`src/web/state/threadQueue.ts`, `src/web/components/Composer.tsx`) + local `AGENTS.md` test/preview commands.
  - *Gold-standard anchor*: CLI message queuing already handles `enqueue / steer / unsteer / dequeue` transitions cleanly — match its state-machine mechanism (not terminal rendering).
  - *Load-bearing invariant*: Message ordering and turn-cancellation semantics under rapid user edits must never drop or duplicate an in-flight turn.
- **Depth 1–4**:
  1. *Unasked expert moves*: Enumerate concurrent race cases (steering while a tool call is mid-stream, rapid double-steer, unsteering back to queue, page reload recovery) in a state-event table before editing UI state.
  2. *Rawest primary materials*: Actual state transitions in `src/cli/messageQueue.ts` vs `src/web/state/threadQueue.ts` and raw websocket frame order — not UI symptoms alone.
  3. *Instruments & methods*: Exhaustive state-event matrix + deterministic state-machine unit tests driving interleaved async events.
  4. *Outside judge*: Automated state-sequence test reproducing the out-of-order race (fails before fix, exits `0` across all interleaved transitions after) + headless UI check per `AGENTS.md`.

**Step 2 — Rewritten Prompt**:
```markdown
修复 Web 端消息排队与插队（steer）的状态乱序问题：

1. 黄金标准对齐（先读第一手代码，不要凭空设计新状态机）：
   - 先完整研读 `src/cli/messageQueue.ts` 中 `enqueue / steer / unsteer / dequeue` 的状态流转与取消机制——以它作为行为黄金标准（关注状态机制而非终端展示）；
   - 对比 `src/web/state/threadQueue.ts` 及 `src/web/components/Composer.tsx`，列出 Web 端偏离 CLI 状态机不变量的具体分支（重点排查工具调用执行中并发 steer、连续两次 steer、unsteer 退回队列、断线重连四类边界）。
2. 承重墙约束（Load-bearing invariants）：
   - 严禁丢失用户草稿、产生重复发送或破坏进行中 turn 的取消语义；修改范围收敛在 Web 队列状态层与关联组件，不改动服务端协议（除非原始报文证实协议层缺失字段）。
3. 外部客观判据（Outside Judge）：
   - 先写一组确定性异步事件交错测试复现当前乱序（确认修复前必败），修复后完整状态矩阵与仓库测试命令（遵循目录内 `AGENTS.md`）退出码为 `0`。
```

*(Fallback — **One-Two Punch**: when a code repo applies but paths cannot be
probed yet, emit a 2-line **Punch 1** discovery prompt to locate the gold
standard & target files into context first, followed by **Punch 2** above.)*

---

## 2. Analytical / Cross-Field Prompt (`--for prompt --axis all`)

When the task is analytical, strategic, or cross-disciplinary:

```markdown
<Outcome-level mission + specific hard target.>

1. Raw Data & Throwaway Code Probes:
   Read `<raw event tables / logs / git history>` directly; write and execute Python / SQL scripts to compute cohort, distribution, or profile metrics — do not eyeball summaries or hand-fill Markdown tables.
2. Adversarial Assumption Check & Cross-Field Actions:
   - List the most common folk explanations (`<assumption A, B>`) and try to falsify them from the raw data first (short-seller due diligence).
   - Apply `<adjacent-field concrete method, e.g., survival lag analysis / conservation-law reconciliation>`.
3. Outside Judge:
   Validate any discovered pattern or fix on a held-out slice / automated benchmark (`<exact check>`) and output the reproducible script + raw metrics.
4. Altitude Deliverable:
   Conclude with the highest-urgency concrete decisions warranted by the evidence (ranked by expected impact, each citing supporting and disconfirming evidence) plus a repeatable script/guard that catches this automatically going forward.
```

---

## 3. Autonomous `/goal` Shape (`--for goal` — Provenance + Altitude + Depth)

Persisted session goals (`/goal` / `create_goal` on hosts with native goal tools such as DSH, or the multi-line contract with `/mitosis:work` elsewhere) run across unattended
continuation rounds. Combine **Context Provenance** (exact entry directories,
gold-standard exemplar, local `AGENTS.md` rules), **Altitude** (closed-loop
verification plumbing), and **Depth** (outside-judge completion gate + bounded
block policy so the agent neither self-grades premature victory nor thrashes
endlessly).

### Multi-line `create_goal` specification

```markdown
Objective: <Outcome-level mission ("goal beyond the point task") on exact repo paths, with specific hard target>

1. Context Provenance & Gold Standard:
   - Entry points: start from `<target directories/files>` and honor any directory-level `AGENTS.md` / `CLAUDE.md` commands.
   - Gold standard: use `<existing working module/test/CLI path>` as the reference mechanism for `<pattern/state transitions>`.
   - Baseline: run `<baseline check / throwaway diagnostic probe>` first to capture raw starting evidence.
2. Depth Discipline & Load-Bearing Invariants:
   - Falsify suspected causes against raw logs/code before patching.
   - Apply `<concrete method + real instruments/scripts>` covering unasked expert moves: `<idempotency / characterization tests / boundary parsing / race & rollback handling>`.
   - Load-bearing fence: protect `<protocol / schema / auth invariants>`; keep edits inside `<allowed paths>`; never weaken existing tests or bypass hooks.
   - Persist milestone status and ruled-out hypotheses in `<disk scratch note or tracker>` so continuation rounds survive compaction without repeating work.
3. Outside Judge (Definition of Done — mark complete ONLY when independent execution proves all items on a fresh run):
   - `<outside judge 1: deterministic reproducer / negative exploit test / held-out backtest / headless UI check / hard benchmark target>`
   - `<outside judge 2: full test + typecheck + lint suite exits 0>`
4. Block Policy (mark goal blocked rather than looping):
   Mark blocked if external credentials, live environments, or product trade-offs cannot be resolved from repository facts, or if 3 distinct root-cause hypotheses fail against the outside judge.
```

### Single-line `/goal <objective>` command form

On hosts with native `/goal` support (such as DSH), accompany `--for goal` with a ready-to-paste single-line slash command:

```text
/goal <Outcome mission + hard target on exact paths>. Align with gold standard `<exemplar path>` and local `AGENTS.md`; start from raw sources (`<files/logs>`, baseline `<cmd>`), adversarially test assumptions via `<method + real instruments/scripts>`, and protect load-bearing invariants within `<scope>`. Mark complete ONLY when outside judge `<verify cmd + repro/invariant/benchmark check>` exits 0 on a fresh run; mark blocked if external inputs are missing or 3 distinct hypotheses fail.
```

---

## 4. Isolated Subagent Delegation Shape (`--for delegation`)

Subagents start cold with **zero parent conversation history**. Give them exact
provenance coordinates and an outside judge:

```markdown
Mission: <single concrete deliverable + hard target; if parallel fan-out, specify the orthogonal interface contract>
Context Provenance:
- Primary files to inspect: `<fileA>` (<symbols/lines>), `<fileB>`, plus local `AGENTS.md`.
- Gold-standard exemplar: follow `<path/to/reference>` for `<mechanism/conventions>`.
- Load-bearing constraints: `<facts already established + invariants that must not break>`.
Method & Write Scope: apply `<concrete method / throwaway probe / cross-field check>`; cover `<unasked edge cases>`; write scope: `<allowed files | READ-ONLY>`.
Outside Judge & Return: run `<exact verification command / independent probe>` and return (1) `file:line` changes or findings, (2) raw outside-judge exit code & key output, (3) any falsified assumptions or out-of-scope risks.
```
