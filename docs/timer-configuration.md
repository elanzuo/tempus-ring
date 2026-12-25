# 计时配置的校验职责

[运行时工厂](../src/factories/runtime-factory.ts)在主窗口选择计时驱动。Web 使用本地时钟，桌面端由 Rust 管理计时。两端共享 `TimerController` 的状态订阅与操作逻辑，界面只使用 `TimerControls`。独立设置窗口通过主窗口编辑设置，不启动计时驱动。

工作、短休息和长休息分别配置时长。每个工作周期的目标轮数均为 1～10 的整数，两个自动开始选项均为布尔值。

| 入口 | 时长 | 无效输入的处理 |
| --- | --- | --- |
| 设置面板 | 新输入为 1～120 整分钟 | 阻止提交。未编辑的旧时长保留原始秒数，例如 65 秒 |
| 读取已保存设置 | 1～7200 整秒 | 单个字段无效时沿用该字段的默认值，保留有效字段，不回写 |
| 保存或导入设置 | 1～7200 整秒 | 任一计时字段无效时拒绝整份计时配置，保留原值 |
| `TimerService` 构造与局部更新 | 1～4,294,967,295 整秒 | 构造时无效字段采用默认值，更新时保留该字段原值。驱动拒绝更新时回滚整次更新 |
| Web 和 Rust 时钟构造与完整配置命令 | 1～4,294,967,295 整秒 | 构造失败时不启动计时，更新失败时保留原配置 |

引擎范围与 Rust 的正 `u32` 秒数一致。例如 7201 秒可用于底层计时命令，不能写入已保存设置。调用方应根据入口选择规则，避免用引擎上限放宽设置限制。

## 到期与配置更新

时钟收到配置命令时，先按原设置处理已到期的计时段，再校验和应用新配置。即使配置被拒绝，已经发生的自然完成和计时段交接仍然有效。计时中或暂停的计时段保持开始时的时长，已开始的工作周期保持原目标轮数。

Web 在保存前刷新计时器，保存后由 `TimerService` 调用本地驱动的 `configure`。桌面端只通过 `save_preferences` 提交偏好。Rust 在阻塞线程池准备文件，由计时线程串行处理最终提交、计时段交接与提醒。桌面前端根据 Rust 返回的快照更新显示，不维护第二份计时配置。

[已保存设置](../src/services/preference-store.ts)可独立读写。只恢复设置与普通保存共用设置写入队列。一次恢复同时包含设置和统计时，[存储服务](../src/services/storage-service.ts)同时占用两条队列，按顺序检查跨页修改并提交。

## 修改规则时的验证

TypeScript 规则见 [timer-config.ts](../src/services/timer-config.ts)。Rust 的 [timer_state.rs](../src-tauri/src/services/timer_state.rs) 校验完整配置，[storage.rs](../src-tauri/src/services/storage.rs) 负责设置上限和读取时的字段恢复。修改范围时同步更新两端共用的[设置用例](../tests/settings-scenarios.json)与[计时用例](../tests/timer-deadlines.json)，分别运行 `pnpm test` 和 `cargo test --manifest-path src-tauri/Cargo.toml`，再用 `pnpm test:e2e` 验证表单输入与重启后的显示。
