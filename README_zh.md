# Mitosis

[English](README.md) · 简体中文

面向 Claude Code 的软件工程插件，内置 33 项技能与 12 个专职子代理，并配有 4 条确定性动态工作流。项目在洁净室自研组件之外，吸收并重构了 [Superpowers](https://github.com/obra/superpowers) 与 [Trail of Bits Skills](https://github.com/trailofbits/skills) 等上游项目的工程方法（完整归属见 [`NOTICE`](NOTICE)），统一收敛在 `mitosis:` 命名空间下。

## 设计动机

Superpowers 与 Trail of Bits Skills 证明了一件事：给编码代理提供明确的测试驱动与系统化审计规程，能够显著降低生成代码的返工率。但在日常开发里，现有方案往往容易走向两个极端：一边是纯自然语言对话，跑过几次 `/compact` 就丢失前置约束，且由写出缺陷的同一上下文顺手自审；另一边则是强接管式框架，哪怕只改几行明确的逻辑，也必须先走完一整套建档与审批流程。

Mitosis 围绕三个具体的工程取舍构建：

1. **日常小改动保持零仪式开销。** 安装插件不会往每轮对话注入强制路由，也不会改写你的全局 `CLAUDE.md`。边界清晰的小修改可以直接动手，技能与子代理仅在问题复杂度确实需要时按需介入。
2. **复杂任务依赖磁盘状态与隔离上下文推进。** 跨会话任务的进度与架构裁决记录在 `.scratch/<effort>/map.md` 与独立工单文件中，脱离聊天历史存活。`/mitosis:work` 为每张实施工单派发全新上下文的 `mitosis:implementer`，并经由独立的规格与代码规范审查门（涉及信任边界时加跑安全审计）把关后再合入进度。
3. **用确定性脚本替代纯提示词自评。** 多变量决策表的分支完备性检查（`case-check` 的零依赖 Python 区间编译器与 `z3`）、TLA+ `TLC` 状态空间与 Lean 4 证明树编译（`statechart`）、隔离 Git worktree 下的补丁前后差分实测（`patch-validation`），以及带跨轮台账的收敛修复循环（`code-improver`），均把机械核验交给可执行脚本完成。

## 安装

运行环境需 Claude Code 与 Node.js `22.18+`（不含 `23.0–23.5`）。

```sh
claude plugin marketplace add l1n80x/mitosis
claude plugin install mitosis@mitosis --scope user
```

安装完成后重启 Claude Code，使生命周期钩子生效。

若基于本地克隆目录开发调试，可直接注册本地路径：

```sh
claude plugin marketplace add /absolute/path/to/mitosis
claude plugin install mitosis@mitosis --scope user
```

### DeepSeek Harness（`dsh`）部署适配

若需将原生 `@local/dsh-mitosis` Cordis 套件部署到本机 DeepSeek Harness（`dsh`）profile——包含增量 `mitosis-skills` 技能提供器（零 `$DSH_HOME/skills` 软链污染地挂载全部 33 项技能）、进程内 `ctx.tools.guard` 命令守卫、原生 `/mitosis` 斜杠调档命令、生命周期与编辑后检查钩子（`MITOSIS_HOST=dsh`）、12 个工具级读写隔离的专业子代理预设（`mitosis-architect` 至 `mitosis-task-validator`），以及直通专家预设的 `mitosis_workflow` PTC 确定性工作流工具：

```sh
npm run deploy:dsh -- --profile web --register --verify
```

更新 Mitosis 仓库后重跑 `npm run deploy:dsh` 即可刷新子代理预设与编译后的 PTC 工作流（技能目录通过独立 `@deepseek-ai/dsh-skill-filesystem` 实例直读当前仓库，并自动清理旧版遗留软链）。可通过 `node scripts/deployDsh.js --help` 查看 `--dsh-home`、`--bundle-dir`、`--profile` 或离线 `--copy-skills` 等参数。

### 宿主规则边界

Mitosis 将宿主的全局行为准则与插件能力分层维护。安装插件不会修改你的全局 `CLAUDE.md`；`SessionStart` 钩子仅负责记录可选的会话工程强度档位（`/mitosis:mitosis lite|full|ultra`），以及只读扫描当前工作区 `.scratch/*/map.md` 下尚未收尾的任务。

## 常用示例

```text
# 动工前针对模糊需求分轮澄清隐含前提与边界条件
/mitosis:grilling 为网关增加按租户隔离的限流策略

# 用区间求解器检查复杂条件分支或决策表是否存在漏判与死分支
/mitosis:case-check internal/billing/tierRules.go

# 基于磁盘单地图规划、推进并验收跨会话工程任务
/mitosis:chart .scratch/rate-limit/spec.md   # 生成 .scratch/rate-limit/map.md 与依赖工单
/mitosis:work .scratch/rate-limit/map.md     # 逐票派发干净 implementer 并执行独立审查门
/mitosis:ship .scratch/rate-limit/map.md     # 整条分支端到端验收与跨工单接缝审查

# 梳理陌生模块不变量，或对代码变更做独立审查与收敛修复
/mitosis:audit-map internal/auth             # 逐函数提取前置条件并生成 DOSSIER.md
/mitosis:code-review main...HEAD             # 分路核查规格契约与代码质量（涉信任边界加跑安全审计）
/mitosis:code-improver --pr                  # 对当前 PR 差分执行受控的审查与修复循环

# 按需调节当前会话的工程强度档位（默认关闭）
/mitosis:mitosis full                        # 切换会话强度：lite | full | ultra
stop mitosis                                 # 关闭当前强度档位
```

## 核心模块

### 需求建模

- **[`prompt-brief`](skills/prompt-brief/SKILL.md)**、**[`grilling`](skills/grilling/SKILL.md)** 与 **[`domain-modeling`](skills/domain-modeling/SKILL.md)**：结合信息溯源（Context Provenance：代码库入口、黄金标准参照物与承重墙不变量）及 Altitude / Depth / Range 三维野心框架升级提示词与 `/goal` 自治目标（`prompt-brief`），配合多轮歧义质询（`grilling`）及限界上下文统一术语表（`GLOSSARY.md` + ADR）。
- **[`tdd`](skills/tdd/SKILL.md)**：遵循红绿重构循环；当两个候选方案仅靠纸面推演难以取舍时，先构建可运行的最小白模在同一组场景下对比实测。

### 形式化核验

- **[`case-check`](skills/case-check/SKILL.md)**：基于 Parnas 表格法对多变量决策表与状态事件矩阵做完备性及互斥性编译检查，内置零依赖 Python 区间求解器并支持接入 `z3`。
- **[`statechart`](skills/statechart/SKILL.md)** 与 **[`verify-harness`](skills/verify-harness/SKILL.md)**：将 TLA+ `TLC` 模型检测状态空间及 Lean 4 策略证明树编译为带健全性校验的 Mermaid 图谱与审计报告，并生成或维护项目本地的 `verify-*` 核验工具。

### 跨会话工单

- **[`chart`](skills/chart/SKILL.md)** -> **[`work`](skills/work/SKILL.md)** -> **[`ship`](skills/ship/SKILL.md)**：将确认后的目标拆解为带阻塞关系的磁盘工单图（`.scratch/<effort>/map.md`），由独立上下文的子代理逐票实现并通过分级审查门，最后对完整分支做端到端验收（`mitosis:task-validator`）与合入交接。

### 代码审计

- **[`audit-map`](skills/audit-map/SKILL.md)**：调用 `mitosis:audit-context` 逐函数梳理陌生模块的不变量并写入 `DOSSIER.md`，标出下游默认成立但上游并未建立的悬空假设。
- **[`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md)**：基于可证伪假设与最小复现定位故障根因，将根因诊断与补丁修改严格解耦。
- **[`code-review`](skills/code-review/SKILL.md)**：锁定单次变更快照，将规格契约核对与代码规范审查拆成独立视角并行推进，触及信任边界时再单独调度安全审计。
- **[`spec-audit`](skills/spec-audit/SKILL.md)** 与 **[`patch-validation`](skills/patch-validation/SKILL.md)**：前者将外部 RFC 或规格文档拆成单条要求逐一回查源码并附引文证伪门控（`mitosis:spec-compliance`）；后者在隔离 Git worktree 下对安全补丁做基线对比实测（`mitosis:validate-patch`）。
- **[`code-improver`](skills/code-improver/SKILL.md)**：驱动 `mitosis:improve` 执行自动审查修复循环，配跨轮问题台账与防振荡停机规则，并由脚本校验 Git 修改边界。

### 界面设计

- **[`ui-design`](skills/ui-design/SKILL.md)**：按界面职能切分独立设计轨道（区分品牌展示页与内容出版站，业务后台与原生应用则检索本地 23 技术栈 BM25 库），防止高密度业务界面混入营销落地页的视觉套路。

### 技能工程

- **[`skill-craft`](skills/skill-craft/SKILL.md)**：用于编写评测技能与提炼会话经验，并在修改既有技能前自动执行能力退化审计。

### 技能索引

所有技能均可通过 `/mitosis:<name>` 显式调用（未标记用户专用的技能也会按描述自动匹配）。

| 分类 | 技能清单 |
| --- | --- |
| **任务编排** | [`prompt-brief`](skills/prompt-brief/SKILL.md) · [`grilling`](skills/grilling/SKILL.md) · [`chart`](skills/chart/SKILL.md) · [`work`](skills/work/SKILL.md) · [`ship`](skills/ship/SKILL.md) · [`triage`](skills/triage/SKILL.md) · [`tracker-setup`](skills/tracker-setup/SKILL.md) |
| **领域架构** | [`domain-modeling`](skills/domain-modeling/SKILL.md) · [`codebase-design`](skills/codebase-design/SKILL.md) · [`deliberate`](skills/deliberate/SKILL.md) |
| **测试核验** | [`tdd`](skills/tdd/SKILL.md) · [`case-check`](skills/case-check/SKILL.md) · [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) · [`property-testing`](skills/property-testing/SKILL.md) · [`verify-harness`](skills/verify-harness/SKILL.md) · [`statechart`](skills/statechart/SKILL.md) · [`audit-map`](skills/audit-map/SKILL.md) |
| **代码审查** | [`code-review`](skills/code-review/SKILL.md) · [`spec-audit`](skills/spec-audit/SKILL.md) · [`patch-validation`](skills/patch-validation/SKILL.md) · [`sharp-edges`](skills/sharp-edges/SKILL.md) · [`mitosis-review`](skills/mitosis-review/SKILL.md) · [`code-improver`](skills/code-improver/SKILL.md) |
| **前端界面** | [`ui-design`](skills/ui-design/SKILL.md) |
| **工程协作** | [`git-master`](skills/git-master/SKILL.md) · [`session-manager`](skills/session-manager/SKILL.md) · [`agents-md`](skills/agents-md/SKILL.md) · [`doc-standard`](skills/doc-standard/SKILL.md) · [`context-management`](skills/context-management/SKILL.md) |
| **调研沉淀** | [`research`](skills/research/SKILL.md) · [`teach`](skills/teach/SKILL.md) · [`skill-craft`](skills/skill-craft/SKILL.md) · [`mitosis`](skills/mitosis/SKILL.md) |

### 专职子代理

| 权限边界 | 子代理（`mitosis:<name>`） |
| --- | --- |
| **只读审查** | [`architect`](agents/architect.md) · [`code-reviewer`](agents/code-reviewer.md) · [`security-auditor`](agents/security-auditor.md) · [`perf-analyst`](agents/perf-analyst.md) · [`skill-reviewer`](agents/skill-reviewer.md) · [`task-validator`](agents/task-validator.md) |
| **产物落盘** | [`researcher`](agents/researcher.md) · [`function-analyzer`](agents/function-analyzer.md) · [`spec-checker`](agents/spec-checker.md) |
| **受限修改** | [`implementer`](agents/implementer.md) · [`fixer`](agents/fixer.md) · [`debug-analyst`](agents/debug-analyst.md) |

### 确定性工作流

| 工作流 | 脚本路径 | 触发入口 |
| --- | --- | --- |
| `mitosis:improve` | [`workflows/improve.js`](workflows/improve.js) | [`code-improver`](skills/code-improver/SKILL.md) |
| `mitosis:spec-compliance` | [`workflows/spec-compliance.js`](workflows/spec-compliance.js) | [`spec-audit`](skills/spec-audit/SKILL.md) |
| `mitosis:audit-context` | [`workflows/audit-context.js`](workflows/audit-context.js) | [`audit-map`](skills/audit-map/SKILL.md) |
| `mitosis:validate-patch` | [`workflows/validate-patch.js`](workflows/validate-patch.js) | [`patch-validation`](skills/patch-validation/SKILL.md) |

## 适用边界

- **如果你希望每次提问都被强制流程接管**：Mitosis 有意不对日常轻改动设卡。若你倾向于让代理在任何任务开始前都无例外地强制执行头脑风暴与书面规划，[Superpowers](https://github.com/obra/superpowers) 的全托管设计更契合这种工作方式。
- **日常工作以单文件小脚本或零散小修补为主**：Claude Code 原生工具与内置审查已足够应对独立的小范围改动，不必额外引入 33 项技能的目录开销。
- **本地环境无法升级至 Node.js `22.18+`**：为了在不执行 `npm install` 的前提下直接运行钩子、打包器与确定性工作流校验器，仓库依赖新版 Node.js 内置能力。
- **形式化验证模块带有按需安装的外部依赖**：核心技能仅需 Node.js 与 Python 3 标准库即可运行；仅在使用 `case-check` 的通用非线性约束求解时需安装 `z3`，运行 `statechart` 的 TLA+ 模型检测需 Java 11+，运行 Lean 证明审计需安装对应 Lean 4 工具链（`v4.34.1`）。

## 本地开发

```sh
npm test
npm run check
claude plugin validate .claude-plugin/plugin.json --strict
claude plugin validate .claude-plugin/marketplace.json --strict
node scripts/buildBundle.js /tmp/mitosis-bundle
```

`scripts/buildBundle.js` 用于构建剔除 `ref/` 与测试语料后的独立分发包。`ref/` 目录下的 Git 子模块仅用于固定上游参考快照以供维护比对（按需执行 `git submodule update --init ref/<name>`），运行时不会加载。

## 开源许可

仓库原创代码与洁净室自研的技能及校验套件均采用 MIT 许可发布；各吸收改编的上游组件保留其原有开源许可（`MIT`、`Apache-2.0`、`CC BY 3.0`、`CC BY-SA 4.0`），完整许可条款与逐文件归属见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。
