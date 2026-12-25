# 在 Tempus Ring 使用 mattpocock/skills

先看手头有什么，再选入口。**只想试一次**，可以把下面这段发给项目里的开发助手。示例都是假设场景，不代表项目已有这些问题。

```text
$grill-me 我想让番茄钟在电脑休眠后继续计时。先检查现有行为，
再一次问我一个关键问题，帮我确定验收标准。只讨论，不改文件。
```

## 怎么调用

- 在 Codex 对话里输入 `$技能名`，再写目标、相关文件或 Issue、验收条件和操作范围。每个示例单独发送。图中的箭头表示下一步选择，整张图不会自动执行。
- 在 Antigravity 或技能选择器未列出某个名称时，直接指定项目文件。例如「请读取并按 `.agents/skills/grill-me/SKILL.md` 执行，帮我澄清休眠后的计时规则」。若技能还引用其他技能，沿对应目录继续读取。文件可读不保证客户端支持并行子代理等能力。
- 不知道选哪个，用 `$ask-matt` 加上当前进度和想得到的结果。下文的 `#123`、`#124` 是占位编号，实际使用时换成项目里的 Issue 编号。
- 文中的 `$` 是对话里的技能提示，`pnpm` 和 `gh` 命令才在终端执行。技能原文里的 `/to-spec` 等写法也指同名技能。

| 现在的情况 | 先用 | 希望得到什么 |
| --- | --- | --- |
| 有想法，规则还没想清楚 | [grill-me](../.agents/skills/grill-me/SKILL.md) 或 [grill-with-docs](../.agents/skills/grill-with-docs/SKILL.md) | 明确边界，后者还能记录术语和决策 |
| 需求清楚，想小步实现 | [tdd](../.agents/skills/tdd/SKILL.md) | 一个可复现的失败测试和通过它的最小实现 |
| 功能要跨多次会话 | [to-spec](../.agents/skills/to-spec/SKILL.md) → [to-tickets](../.agents/skills/to-tickets/SKILL.md) | 一份规格、可验收的子任务和依赖 |
| 出现故障或性能回退 | [diagnosing-bugs](../.agents/skills/diagnosing-bugs/SKILL.md) | 稳定复现、根因证据、回归验证 |
| 收到外部反馈 | [triage](../.agents/skills/triage/SKILL.md) | 处理建议、缺失信息或可执行的任务 |
| 想重构但不知道从哪里开始 | [improve-codebase-architecture](../.agents/skills/improve-codebase-architecture/SKILL.md) | 候选方案和可视化报告 |
| 已经写完代码 | [code-review](../.agents/skills/code-review/SKILL.md) | 分开核对工程规范和需求符合度 |

**先确定写入范围。** 本项目已配置 [GitHub Issues](https://github.com/elanzuo/tempus-ring/issues)。`to-spec`、`to-tickets` 默认发布 Issue，`triage` 可能评论、改标签或关闭 Issue。`implement` 默认会提交到当前分支并审查本轮提交，`implement-spec` 会创建集成分支并组织多个子任务。只想预览时写明「只在对话中给出草稿，不改文件、不提交、不写 GitHub」。只想本地改代码时写明「允许改代码和运行测试，先不要提交、推送或写 GitHub」。

## 场景一：从想法到可用功能

```mermaid
flowchart TD
    A["有功能想法"] --> B{"要沉淀术语或决策吗？"}
    B -->|只讨论| C["grill-me"]
    B -->|需要记录| D["grill-with-docs"]
    C --> E{"还需要实际试用吗？"}
    D --> E
    E -->|需要| F["prototype 试做并带回结论"]
    F --> G["确认行为和验收条件"]
    E -->|不需要| G
    G --> H{"一次会话能完成吗？"}
    H -->|能| I["tdd 小步实现或 implement"]
    H -->|不能| J["to-spec 确认测试边界并写规格"]
    J --> K["to-tickets 拆分任务和依赖"]
    K --> L["选择无阻塞的任务"]
    L --> M["implement 逐单实现"]
    K --> N["implement-spec 整体实施"]
```

以「休眠后恢复计时」为例，先明确休眠时间算不算专注时间、跨过结束时刻要不要提醒、是否自动开始下一轮。涉及真实系统休眠时，区分模拟时间跳变的测试和桌面端实测。

```text
$grill-with-docs 帮我确定休眠恢复规则。检查前端计时服务和 Rust 状态，
把确定的领域术语写入术语表，有长期影响的架构选择再记 ADR。

$prototype 用可控时钟模拟还剩 2 分钟时休眠 5 分钟。
对比两种恢复策略的界面和通知。只做临时原型，不接入正式计时器。

$to-spec 根据刚才的结论写规格，先和我确认测试边界。
只展示草稿，暂不发布 GitHub Issue。

$to-tickets 把已发布的规格 #123 拆成每项都能独立演示的任务，
标清前置依赖。先给我看拆分结果，确认后再发布。
```

**如何接着做**

- 从讨论到拆单尽量留在同一会话。`to-spec` 汇总已有结论，不负责重新访谈。需要另开会话做原型时，用 `$handoff` 生成临时交接文档，再把实验结论带回原讨论。
- 拆单按用户可观察的行为切分。例如先做「恢复时未到期，显示正确余量」，再做「恢复时已到期，只通知一次」。每项包含所需的前后端改动和测试。确认需求后再判断两项有无依赖。
- 逐单做时，每张任务开新会话，例如 `$implement 实现 #124，先核对父规格与前置任务。允许本地提交，不推送。` 它会尽可能使用 TDD，并在完成后调用代码审查。
- 整体做时，把**规格编号**交给 [implement-spec](../.agents/skills/implement-spec/SKILL.md)。先确认客户端支持子代理和独立工作树，并明确分支、合并和远程操作权限。只做一张任务时用 [implement](../.agents/skills/implement/SKILL.md)。

## 场景二：定位并修复 Bug

```mermaid
flowchart TD
    A["记录现象、环境和预期"] --> B["diagnosing-bugs 建立复现步骤"]
    B --> C{"能稳定判断成败吗？"}
    C -->|不能| D["缩小条件，采集脱敏日志"]
    D --> B
    C -->|能| E["逐个验证假设，定位根因"]
    E --> F["tdd 先让回归测试失败"]
    F --> G["最小修复，重跑测试"]
    G --> H{"原始场景和相关测试都通过？"}
    H -->|否| E
    H -->|是| I["记录证据和未验证的平台"]
```

```text
$diagnosing-bugs 假设暂停后切换主题，界面上的剩余时间又开始减少。
请先比较界面显示和 Rust 返回值，找出最短复现路径。
这轮只诊断，不修改代码。区分已验证的根因与假设。

$tdd 按已确认的根因修复。先用公开接口验证暂停期间剩余时间不变，
看到测试按预期失败后再修复。最后验证继续计时仍然正常，不提交。
```

单测可从 `pnpm test tests/timer-service.test.ts` 开始。涉及 Tauri 状态时在 `src-tauri/` 下运行 `cargo test`。用 `pnpm tauri:dev` 复查原始桌面操作，已有实例时直接复用。网页测试无法单独证明原生通知或托盘正常。

## 场景三：处理 GitHub 上的反馈

```mermaid
flowchart TD
    A["外部新 Issue"] --> B["triage 评估并核实"]
    B --> C{"当前能决定如何处理吗？"}
    C -->|等待维护者评估| D["needs-triage"]
    C -->|缺少复现信息| E["needs-info"]
    E -->|收到补充| B
    D -->|开始评估| B
    C -->|决定不处理| F["wontfix"]
    C -->|需要人工实现| G["ready-for-human"]
    C -->|规格明确且适合委派| H["ready-for-agent"]
    H --> I["检查阻塞关系后再实现"]
    J["to-tickets 已明确的任务"] --> I
```

```text
$triage 只分析 elanzuo/tempus-ring 的 #123。核对能否复现，
给出建议标签、理由和回复草稿。不要发评论、改标签或关闭 Issue。
```

本项目未将外部 PR 纳入分诊。技能生成的明确任务可直接检查前置依赖，`ready-for-agent` 表示规格已足够清楚，仍可能有未完成的前置任务。发布分诊评论或 Issue 时保留技能规定的 AI 声明。详见[标签映射](agents/triage-labels.md)和[任务操作规则](agents/issue-tracker.md)。

## 场景四：重构、审查与交付

```mermaid
flowchart TD
    A["想改善代码结构"] --> B["improve-codebase-architecture 查看候选"]
    B --> C["codebase-design 明确模块接口和测试边界"]
    C --> D["tdd 锁定行为，再小步重构"]
    D --> E["code-review 指定比较基准"]
    X["已有改动"] --> E
    E --> F["Standards 工程规范"]
    E --> G["Spec 需求验收"]
    F --> H{"有需要修复的问题吗？"}
    G --> H
    H -->|有| I["修复并重跑相关检查"]
    I --> E
    H -->|没有| J["pr 编写说明和验证证据"]
    J --> K["retro 复盘工作过程"]
```

```text
$improve-codebase-architecture 聚焦主题管理与渲染器之间的依赖。
先给出候选方案和取舍，不修改业务代码。

$code-review 以 HEAD 为基准，检查当前未提交改动和未跟踪文件。
按 AGENTS.md 与规格 #123 分别报告，只审查不修改。

$pr 根据本次变更起草 PR 正文，包含前后行为、验证证据和回滚方式。
只输出正文，不创建 PR。
```

`HEAD` 适合检查未提交改动。若功能已提交，改用开发前的提交 SHA 或目标分支。审查会包含未跟踪文件，先用 `git status --short` 核对范围。缺少规格时，注明跳过 Spec 检查，不能据此认定需求已满足。提交前执行 `pnpm check:all`，另跑相关测试，详见 [AGENTS.md](../AGENTS.md)。

## 其他技能速查

| 目的 | 技能 |
| --- | --- |
| 澄清与追问 | `grilling` 逐项追问（也被 `grill-me` / `grill-with-docs` 内部调用） |
| 术语与决策 | `domain-modeling` 维护术语和 ADR，`research` 查一手资料并在仓库记录结论 |
| 智能体文档 | `writing-for-agents` 编写智能体指南与技能文档 |

## 配置与版本

本项目已完成任务管理、分诊标签与领域文档配置。日常调整直接编辑 [任务管理](agents/issue-tracker.md)、[分诊标签](agents/triage-labels.md)和[领域文档规则](agents/domain.md)。

本文依据 [skills-lock.json](../skills-lock.json) 锁定的 [上游版本 688f28b](https://github.com/mattpocock/skills/tree/688f28b1fffc493a91d0d92f4a41ec1a8a853194) 整理。更新后，以[项目技能目录](../.agents/skills/)中对应的 `SKILL.md` 为准。
