# 架构审查与回归跟踪

2026-12-25 更新。原报告为 `architecture-review-20261225-115134.html`，审查前基线为 `ce5079e`，本次记录截至 `dcb6272`。原 HTML 位于临时目录，下文按原编号保留问题和建议，便于脱离原文件查阅。

**R1–R4 已在 Web 端修复并完成双浏览器（Chromium、WebKit）回归验证，整体验收尚缺桌面实测（`pnpm tauri:dev`）。** R1 通过“独立保存原子轮换 `_edit` 元数据令牌 + 锁内 IndexedDB 记录混合恢复偏好变更链”修复；R2 明确决定以“最后一次显式保存为准”；R3 保留陈旧写入拒绝保护并补齐持续故障跨页拒绝再重试回归用例；R4 已补齐 JSDoc 并抽离 E2E 故障注入辅助模块。历史统计尚未接入主计时流程，以下恢复场景通过存储接口验证，不能据此推断界面已开放相应功能。

“已实现”表示已有提交，验收列描述需要保持的行为。“部分落实”表示仍有原建议未采用或存在后续问题。“已复现”来自上轮审查的临时浏览器实验。上轮报告的 407 项自动化测试通过，未覆盖 R1、R2 的完整时序。本次仅整理文档，未重跑这些测试。

## 审查问题与关闭状态

### R1 · P2 · 已修复（`2b580b0`） · 两次混合恢复产生不配套的数据

混合恢复指一次同时导入设置和统计。风险集中在 [设置变更监听与恢复](../src/services/storage-service.ts) 和 [统计写入协调](../src/services/statistics-writes.ts)。等待期间检测到外部设置变化后，恢复会跳过设置并继续提交统计。原判断无法区分另一份排在前面的混合恢复与稍后独立保存的设置。

1. 在同一浏览器上下文打开两个同源标签页。预先占用 Web Lock `tempus-ring:statistics`，确保两个请求都进入等待。
2. 先从 A 恢复语言 `ja` 和记录 A，再从 B 恢复语言 `zh-CN` 和记录 B。两份记录使用同一日期和不同会话 ID。
3. 确认 A、B 依次排队后释放锁，等待两次调用结束。重新读取已保存设置和该日记录，刷新后复核。

上轮在 Chromium 和 WebKit 对比，`6b2206e` 最终为 B 设置和 B 记录。引入 `20aa1a6` 后，截至 `a2b0cdb` 两次调用均成功，却留下 A 设置和 B 记录（修复前在 Chromium 和 WebKit 中新增用例 6/6 稳定复现失败）。

修复方案：独立设置写入（`savePreferences` 与仅设置恢复）在 `tempus_ring_preferences` 内原子轮换 `_edit` 元数据令牌（保持单次 `localStorage.setItem` 写入且加载时由 `normalizePreferences` 剥离）；混合恢复保留现有 `_edit` 令牌不变，并在 Web Lock 内向 IndexedDB `metadata` 存储追加连续的偏好变更记录 `mixedTransitions`。监听端仅在 `_edit` 未变且全部观察到的偏好变更均可由 `mixedTransitions` 连续解释时放行后续混合恢复。

**验收标准**

- [x] 固定上述排队顺序，两次成功时最终得到 B 的完整设置和 B 的当日记录。反转顺序时得到 A 的对应数据。两端刷新后结果一致。
- [x] 保持独立保存的优先级。A 等待时，B 单独保存新设置或仅恢复设置，最终保留 B 设置和 A 统计。B 修改再改回仍受保护，无关存储键变化不阻止 A 恢复。
- [x] 将并发混合恢复用例纳入 [浏览器统计测试](../tests/e2e/statistics.spec.ts)，记录修复前失败、修复后 Chromium 和 WebKit 通过的结果。保留同页连续恢复和失败后释放监听的[单元测试](../tests/statistics-storage.test.ts)。

### R2 · P3 · 已决策并修复（`2b580b0`） · 另一个标签页显式保存相同值

初始语言为 `zh-CN`。按 R1 的方法阻塞 A 的混合恢复，A 将导入 `ja`。B 显式保存与当前持久化内容完全相同的设置，保存完成后释放锁。修复前（截至 `a2b0cdb`）两个浏览器最终均为 `ja`。

**规则决定**：采用**以最后一次显式保存为准**（保留 `zh-CN`）。理由：与单标签页内 `preferenceWrites` 队列顺序一致（后发起的显式保存覆盖排在前面的混合恢复），也与“先修改再改回”的用户确认意图一致。通过在 `tempus_ring_preferences` 中原子轮换 `_edit` 令牌，同值显式保存同样触发跨页 `storage` 事件与令牌变化。

- [x] 明确冲突规则并记录决定。以最后一次显式保存为准，保留 `zh-CN`。
- [x] 两个浏览器（Chromium、WebKit）在 [浏览器统计测试](../tests/e2e/statistics.spec.ts) 按选定规则断言刷新后的设置，确认 A 的统计只导入一次，不削弱 R1 对独立修改的保护。

### R3 · 已知限制 · 已补齐回归证据（`dcb6272`） · 同步标记持续发布失败

统计已经写入，但其他标签页可能还看不到最新版本。原写入页能识别自己的未发布版本。另一页等待约 3 秒后拒绝陈旧写入并清理孤立版本标记，随后重试可成功。保留拒绝陈旧写入的保护，不承诺首次跨页写入总能成功。

- [x] 持续注入标记发布失败，原页可连续完成会话、清理和再写入。外部标记变化后，本地恢复依据立即失效。
- [x] 另一页无法确认版本时明确报错，原记录不变。重新取得有效版本后重试，旧记录保留，新记录只追加一次。已分别覆盖一次性故障与持续故障。
- [x] 复核[发布失败回归测试](../tests/e2e/statistics-recovery.spec.ts)和[缺失标记测试](../tests/e2e/statistics.spec.ts)，已补充持续故障下另一页首次拒绝再重试与同页清理后再写入的长期回归用例。

### R4 · P3 · 已整理（`2b580b0`、`dcb6272`） · 注释与测试重复

- [x] 为 `webStorage.watchPreferences()` 补充 JSDoc（见 [storage-service.ts](../src/services/storage-service.ts)），说明何时开始监听、如何识别本页写入与跨页混合恢复、谁负责释放监听，以及保守降级边界。
- [x] 提取共用辅助模块 [统计测试辅助](../tests/e2e/statistics-helpers.ts)（`installStorageSetItemFault`、`holdStatisticsLock` 等），消除两份统计浏览器测试中重复的 `Storage.prototype.setItem` 故障注入，保留故障次数、写入次数、原异常和清理结果断言。

## 原报告七项建议与实际处理

表中按报告编号排列，执行步骤按提交顺序编号。沿用[领域术语](../GLOSSARY.md)。原报告提出的删除、合并方案与实际选择分开记录。

| 原编号与问题 | 步骤、提交与处理进度 | 验收标准与证据入口 |
| --- | --- | --- |
| 01 多处探测平台，设置提交、计时段交接与提醒顺序分散 | 第 2 步 `bc9ce00`，后续 `ee97d77`。集中到[运行时工厂](../src/factories/runtime-factory.ts)，清理遗留命令。后续移除桌面端 `adoptConfig` 配置副本，独立设置窗口由主窗口转发状态 | [运行时测试](../tests/runtime.test.ts)应验证每个窗口只选一次驱动。到期先按旧设置交接和提醒，桌面保存不重复下发配置，失败不覆盖已保存设置 |
| 02 外观接口过宽，设置层承担预览回滚和表盘资源释放 | 第 7 步 `f522c75`，部分落实。[协调器](../src/factories/appearance-coordinator.ts)接管激活与资源生命周期，保留 [AppearancePort](../src/types/settings-types.ts)，未完全内联 | [外观恢复测试](../tests/e2e/appearance-recovery.spec.ts)覆盖预览、取消、失败恢复。快捷切换失败不污染已保存设置，替换和销毁不重复释放资源 |
| 03 浏览器提醒在有效期内重新读取设置，旧通知接口冗余 | 第 6 步 `b5880bc`，已实现。精简浏览器提醒，使用自然完成时的设置快照 | [通知测试](../tests/notification-service.test.ts)验证解码期间改开关或音量不改变在途提醒，后续提醒使用新值。30 秒有效期届满不补发，重置不提醒，通知与提示音独立 |
| 04 不可达渲染器、standard 布局和未使用主题字段 | 第 1 步 `064dfda`，已实现。移除多余工厂、渲染器和 roughjs，复用模拟表盘与紧凑布局 | [渲染生命周期测试](../tests/e2e/renderer-lifecycle.spec.ts)与[主题测试](../tests/e2e/themes.spec.ts)核对三种主题显示、切换后控件可用、无重复绑定和表盘残留 |
| 05 统计未接入，存储单例和跨端备份契约存在风险 | 第 4 步 `c3068c0`，部分落实。选择保留并修复统计与备份能力，分离[统计存储](../src/services/statistics-storage.ts)。后续分离[设置读写](../src/services/preference-store.ts)，移除接受外部路径的备份与恢复 IPC，保留内部备份逻辑 | 对照下表逐项验证读写、清理、导入和并发。R1–R4 已在 Web 端修复并完成双浏览器回归验证。主计时流程自动记录统计不在本轮范围内 |
| 06 设置面板穿透表单 DOM，字段锁定重复，图标全局扫描 | 第 5 步 `2269af4`，后续 `ee97d77`。表单封装控件与分组，显式协调外部按钮，改用[局部图标函数](../src/utils/icons.ts) | [表单测试](../tests/settings-form.test.ts)与[设置交互测试](../tests/e2e/settings.spec.ts)核对字段读取、锁定、权限、保存与取消。重复打开后按钮状态正确，图标更新不影响其他区域 |
| 07 计时驱动硬编码、校验范围冲突、Rust 命令与测试边界不清 | 第 2、3 步 `bc9ce00`、`e4ec30b`，后续 `ee97d77`。驱动已注入，提醒命令归位。保留 WebTimer 与 TimerClock 分层。[计时管理器集成测试](../src-tauri/tests/commands.rs)使用真实桌面线程验证提交、交接与提醒，保留内部测试控制到期边界 | 按[计时配置职责](timer-configuration.md)分别验证表单、持久化和引擎上下限。两端共用[计时场景](../tests/timer-deadlines.json)，核对暂停、继续、重置、到期交接和无效配置。覆盖 `desktop`、`send` 和 `commit`，系统通知是否可见需另行实测 |

## 后续审查与修复记录

以下按提交顺序保留每轮发现。每行的结论仅适用于对应场景。统计的跨端对照入口为 [Web 存储服务](../src/services/storage-service.ts)、[Rust 存储服务](../src-tauri/src/services/storage.rs)和 [Rust 统计实现](../src-tauri/src/services/storage/statistics.rs)。

| 批次与提交 | 发现及进度 | 回归验收标准 |
| --- | --- | --- |
| 第一轮 P1 · `6a61fb1` | 已修正统计读取与清理范围不一致、Web 与 Rust 设置备份校验不一致 | 只读取和清理合法日键，保留无关数据，损坏记录不得静默漏导。两端按[设置备份样例](../tests/backup-preferences.json)一致接受或拒绝，非法输入不修改原值 |
| 第一轮 P2 · `52540a3` | 已处理会话异步竞争、重复日期覆盖、负时长 | [会话测试](../tests/statistics-sessions.test.ts)验证旧写入不消耗新会话，重复完成只算一次，失败可按原结束时刻重试。混合格式重复日期整批拒绝，负时长拒绝，零时长允许 |
| 第一轮 P3 · `ee97d77` | 已整理共享类型、IconManager 和遗留命令 | 共享契约由类型层定义，图标只在目标区域替换，旧 `update_timer_config` 无调用和注册，原生提醒命令仍可调用 |
| 第二轮 P2 · `f1d9019` | 已协调不同服务实例的统计写入，统一统计备份校验。跨页混合恢复另见 R1 | 同日并发追加不丢记录，清理、替换、恢复与会话完成有序。桌面旧快照冲突可见。两端按[统计备份样例](../tests/statistics-backups.json)作出相同判断 |
| 第二轮 P3 · `05a5056` | 已统一时间差精度，提取[统计会话类型](../src/types/statistics-types.ts) | 按[时间差样例](../tests/statistics-intervals.json)核对实时完成、导出和导入。差 1 纳秒不足整秒时向下取整，倒退 1 纳秒应拒绝 |
| 第三轮 P2 · `e01ad48` | 已处理设置与恢复写入顺序、存储空间耗尽时清理、小写时间戳兼容 | 同页连续恢复按序，失败不阻塞后续保存。空间耗尽时可连续清理两次再写入。小写 t、z 在 Chromium、WebKit 和 Rust 中均可读，时间含义不变 |
| 第三轮 P3 · `6b2206e` | 已统一同步异常处理并整理重复测试。后增测试的重复另见 R4 | [同步异常测试](../tests/statistics-writes.test.ts)保留底层原因。清理失败不覆盖原异常，也不让已成功的追加被重放 |
| 第四轮 P2 · `20aa1a6` | 部分修复。跨页独立保存和仅设置恢复受保护，暴露 R1、R2 | 独立写入与另一份混合恢复分别验收，不得用前者的通过结果关闭后者 |
| 第四轮 P3 · `2c8b22c` | 已改善标记发布失败后的同页连续写入和一次性故障恢复。持续跨页故障见 R3 | 验证写入次数、会话内容、清理结果和版本变化后的拒绝行为，不只检查调用是否成功 |

## 如何更新与验收

1. 新发现沿用 R 编号递增。记录基线、触发顺序、实际结果、预期结果和影响范围。已有关联 GitHub Issue 时附链接，按[项目规则](agents/issue-tracker.md)管理任务。
2. 修复后在对应条目追加提交和测试路径。先记录能复现的版本，再记录通过的版本、平台和命令。缺少决定或验证证据时保留未勾选项。再次出现相同故障时重开原条目，保留历史。
3. 行为修改后运行 `pnpm check:all`、`pnpm test`、`pnpm build` 和 `pnpm test:e2e`。涉及跨端契约时运行 `cargo test --manifest-path src-tauri/Cargo.toml`。记录实际执行的浏览器项目，未跑的平台单列。
4. 涉及桌面行为时用 `pnpm tauri:dev` 验证计时、托盘、原生提醒、主题和语言切换及重启持久化。浏览器模拟不能代替桌面实测。

| 日期 | 编号 | 版本与平台 | 证据及结论 | 尚缺 |
| --- | --- | --- | --- | --- |
| 2026-12-25 | R1、R2 | `2c8b22c` · Chromium、WebKit | 上轮临时实验复现，步骤见上文 | 固定回归用例、R2 行为决定 |
| 2026-12-25 | R3 | `2c8b22c` · Web | 上轮观察到另一页超时后重试成功 | 持续故障跨页组合的长期回归证据 |
| 2026-12-25 | R1、R2 | `a2b0cdb`（修复前）· Chromium、WebKit | `tests/e2e/statistics.spec.ts` 新增 3 组用例（A→B、B→A、同值保存）在双浏览器 6/6 稳定失败，复现 A 设置+B 记录与同值被覆盖 | 待修复 |
| 2026-12-25 | R1–R4 | `2b580b0`、`dcb6272` · Chromium、WebKit、macOS | `pnpm check:all`、`pnpm test`、`pnpm build`、`cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm test:e2e`（Chromium + WebKit 共 140 项）全绿 | 桌面端 `pnpm tauri:dev` 手动实测未在本轮执行 |

## 2026-12-25 晚间架构复核

以下编号对应本次报告六项候选，与上方历史编号分开。基线为 `02be65a`，验证对象为本地工作区。

| 候选 | 处理与取舍 | 回归证据 |
| --- | --- | --- |
| 01 设置窗口 | 公用入口只协调快捷键、启动按钮和提示。浏览器弹窗和桌面独立窗口分别管理交互。过期状态、异步预览与打开后立即关闭均有保护 | [窗口桥接](../tests/settings-window-bridge.test.ts)、[窗口生命周期](../tests/settings-window.test.ts)、[取消与焦点](../tests/e2e/settings.spec.ts) |
| 02 设置存储 | 偏好读写独立，混合恢复仍需协调统计与偏好。移除导出、任意路径备份与恢复三个 IPC，保留内部数据校验与备份能力 | [统计存储](../tests/statistics-storage.test.ts)、[跨页恢复](../tests/e2e/statistics.spec.ts) |
| 03 计时驱动 | 桌面端移除配置副本，Web 保留调度与纯时钟分层，以便模拟到期边界 | [运行时](../tests/runtime.test.ts)、[截止时间](../tests/timer-deadlines.test.ts)、[桌面事件](../tests/tauri-timer-service.test.ts) |
| 04 原生计时与托盘 | 统一桌面线程入口，阻塞工作移到工作线程。托盘先初始化，菜单动作绑定显示时的目标，四语文案跟随预览和取消 | [线程集成](../src-tauri/tests/commands.rs)、[菜单测试](../src-tauri/src/tray/tests.rs) |
| 05 表盘 | 清除 Canvas 遗留、无效尺寸更新和冗余渲染接口，保留可独立测试的外观协调与资源回收 | [渲染器](../tests/renderers.test.ts)、[重复切换](../tests/e2e/renderer-lifecycle.spec.ts) |
| 06 样式 | 按窗口拆分入口，独立设置窗口仅使用主题色和表单布局。移除跨窗口排除选择器，拆分超限文件 | [窗口资源与紧凑布局](../tests/e2e/settings-window.spec.ts)、[主题](../tests/e2e/themes.spec.ts) |

本地验证通过 `pnpm check:all`、`pnpm build`、Vitest 264 项、Rust 29 项和 Chromium / WebKit 共 144 项。macOS 调试构建使用独立应用标识。临时原生测试读回四种语言的菜单项及开始、暂停、继续、重置状态。语言预览后通过鼠标取消或 Escape 可恢复英文并继续计时。通过辅助功能编号操作取消时曾读取超时，原生菜单栏点击未实测。已点击测试通知，系统权限显示未知，未确认横幅送达。Windows 和 Linux 的测试已加入构建流程，尚无运行结果。

## 2026-12-26 架构复核与回归

基线为 `209548c`，以下结果来自本地工作区。R5–R8 记录本轮复现的问题，原有 R1–R4 的恢复规则保持不变。

| 编号 | 修复前的触发条件与影响 | 修复后要求与回归入口 |
| --- | --- | --- |
| R5 | 独立设置窗口的四个监听器中，模拟操作监听注册失败，仍发起开窗请求，销毁后其余三个监听器未释放 | 部分失败时清理注册、取消编辑并允许下次打开重试。销毁后才完成的注册也要释放。见[窗口桥接测试](../tests/settings-window-bridge.test.ts) |
| R6 | 主窗口和独立设置窗口选择 `dawn-dusk` 时，根节点背景色和文字色变量不一致。已检查的同类表单控件颜色一致 | [主题配色](../src/styles/theme-colors.css)统一提供静态颜色，主窗口、表盘预览和设置窗口按主题类切换。[跨窗口测试](../tests/e2e/settings-window.spec.ts)核对三个主题的五项变量 |
| R7 | 浅拷贝 Web 统计后端后，写入绕过 Web Lock。在无 Web Locks 的同页测试中，早发起的异步更新覆盖了较晚的直接替换 | 包装后的后端沿用原存储的队列和加锁规则。混合恢复保留显式保存优先级，桌面端单条和批量写入共用 `commit_statistics`，追加仍校验旧快照。见[写入协调](../tests/statistics-writes.test.ts)和[跨页恢复](../tests/e2e/statistics.spec.ts) |
| R8 | 模拟 Web 时钟读取失败，紧接着将工作时长改为 90 秒。失败请求的回滚将配置副本改回 1500 秒 | [纯时钟](../src/services/timer-clock.ts)持有已接受的配置，失败更新不污染后续补丁。保留调度与纯时钟分层，桌面自然完成提醒仍由 Rust 交付。见[计时配置测试](../tests/timer-config.test.ts) |

另外三处职责调整与上述修复一起验证。

- [托盘语言同步](../src/services/tray-language.ts)跟随实际生效外观，预览、取消和失败重试见[托盘语言测试](../tests/tray-language.test.ts)和[运行时测试](../tests/runtime.test.ts)。独立设置窗口只转发测试通知，浏览器仍可申请权限。
- [Rust 语言模块](../src-tauri/src/services/locale.rs)集中处理语言校验、系统语言识别和英文回退。通知标题与正文一同回退。原统计测试移入[独立文件](../src-tauri/src/services/storage/statistics/tests.rs)。
- 保留 `AppearancePort`。[外观协调器](../src/factories/appearance-coordinator.ts)统一判断实际生效外观、预览中与未生效的项目，保存前只修复用户编辑过的外观字段。草稿、保存和重试策略仍由设置模块管理。见[表盘测试](../tests/timer-face.test.ts)和[外观恢复测试](../tests/e2e/appearance-recovery.spec.ts)。

macOS 本地通过 `pnpm check:all`、`pnpm build`、Vitest 283 项、Rust 35 项、Playwright Chromium 与 WebKit 共 148 项。整理浏览器测试辅助函数后，另行复跑设置窗口 8 项通过。

使用独立应用标识启动 `pnpm tauri:dev`，通过临时脚本在原生 WebView 中驱动生产构建的界面。已验证开始、暂停、继续、重置、主题和语言预览、Escape 取消、重新打开及保存。重启后读回日语、`dawn-dusk` 和 37 分钟。未实测系统托盘菜单点击、通知横幅、Windows 或 Linux。
