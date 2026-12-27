# Tempus Ring 开发指南

本指南适用于整个仓库。Tempus Ring 是基于 TypeScript、Vite 和 Tauri 2 的跨平台番茄钟。常用开发环境为 macOS、Apple Silicon 和 zsh。

## 协作与变更

- 默认用简体中文简洁回复。项目 Markdown 文档使用简体中文，代码、标识符和代码注释使用英文。
- 根目录标准文档使用大写文件名（如 `README.md`、`AGENTS.md`），其余文档使用 kebab-case。
- 先阅读相关实现和测试，再按现有模式小步修改。每一步保持可编译、可测试，避免无关重构。单个源文件最多 500 行，超出时按职责拆分。
- 方案取舍依次考虑可测试性、可读性、一致性、简洁性和可逆性。同一路径连续失败三次后，记录失败原因并换方案。
- 项目技能位于 `.agents/skills/`，版本由 `skills-lock.json` 记录。按任务需要查阅对应的 `SKILL.md`。

## Git 分支与 PR 工作流

- 开始修改前和提交前都运行 `git status --short --branch`，核对分支和已有改动。禁止在 `main` 上直接开发、提交或向其推送。所有变更都通过拉取请求（PR）合入 `main`。
- 新任务从最新的 `main` 创建功能分支。继续已有任务时，确认当前分支属于该任务。未经用户同意，不切换当前工作目录的分支。并行开发使用独立的 Git worktree。
- 在功能分支完成本地验证，按功能分批提交。仅获授权本地提交时，提交后核对工作区并停止。推送、创建 PR 和删除分支均须在用户授权范围内。
- 按[贡献流程](CONTRIBUTING.md#分支与拉取请求)跟进 PR。CI 失败或审查要求修改时，在原功能分支修复、复测并更新同一 PR，重新检查最新提交的四项 CI。
- 四项 CI 全部通过且审查意见处理完毕后，向用户说明目标分支、将合入的全部提交和验证结果。**只有用户明确确认合并后，才能合并 PR。** 合并后同步本地 `main`，保留用户的本地改动。

## 开发与运行

前端依赖和脚本统一使用 pnpm。首次安装执行 `pnpm install`，其他脚本见 `package.json`。

- 桌面开发用 `pnpm tauri:dev`，它会自动启动 Vite。仅调试网页时用 `pnpm dev`。验证原生命令、托盘或通知时使用桌面端。
- 前端构建用 `pnpm build`。发布前用 `pnpm tauri:build` 构建并验证桌面产物。

## 架构与代码

- 前端按基础层到界面层组织。共享接口与枚举放在 `src/types/`，业务逻辑和事件放在 `src/services/`，由 `src/factories/` 组装依赖，`src/components/` 负责交互和主题渲染。保持底层独立于界面。
- 修改计时器时，一并核对空闲、工作、休息和暂停的状态转换，以及前端事件与 Rust 状态是否一致。
- TypeScript 使用严格模式，禁用 `any`，优先使用 `for...of`。文件用 kebab-case，类用 PascalCase，函数用 camelCase，常量用 UPPER_SNAKE_CASE。为公共函数写 JSDoc，解释设计原因。
- Rust 函数和模块使用 snake_case。在 `src-tauri/src/commands/` 用 `#[tauri::command]` 暴露接口，核心逻辑放在 `src-tauri/src/services/`。托盘实现见 `src-tauri/src/tray.rs`，使用 `TrayIconBuilder` 和 `tray-icon` 功能。
- 错误应尽早暴露并附带上下文，在能处理的层级处理。TypeScript 使用自定义错误类，Rust 返回 `Result<T, E>`，禁止静默忽略错误。
- 平台差异在 Rust 中用 `#[cfg(target_os = "...")]` 隔离，TypeScript 通过 Tauri 的 OS 接口判断。
- 界面文案通过 `t()` 和点分键读取，同步更新 `src/i18n/locales/` 下的 en、zh-CN、zh-TW、ja 四份 JSON。英语为回退语言。

## 桌面更新与窗口验证

- Rust [更新服务](src-tauri/src/services/updates.rs)管理检查、重试、下载和安装。关闭设置窗口后仍应保留更新状态。安装前必须通过签名验证并确认计时段处于等待开始状态，安装期间禁止启动计时。
- 发布密钥配置见[应用内更新](CONTRIBUTING.md#应用内更新)。禁止将私钥或密码写入仓库、日志和测试夹具。
- 改动更新逻辑时，用独立桌面测试包验证断网、限流恢复、错误签名和跨版本升级。改动窗口生命周期时，在 macOS 验证关闭到托盘、Dock 恢复、深色主题首次显示和键盘焦点。详见[桌面端验证](tests/e2e/README.md#桌面端验证)。

## 主题与渲染

- 按 `src/styles/main.css` 的导入顺序维护样式。共享尺寸、布局和动画变量放在 `unified-theme-variables.css`，主题配色放在 `theme-colors.css`，组件样式在 `components.css` 及相关样式表中按 BEM 组织。
- 静态样式写入 CSS。动态值通过 CSS 变量传递，状态通过数据属性或类名切换。避免从 TypeScript 直接覆盖颜色、变换或透明度。
- 表盘刻度等按几何计算固定位置的元素可直接设置定位属性，避免 CSS 和脚本同时控制同一属性。
- 修改 DOM、SVG 或 Canvas 渲染器时沿用现有主题接口。预生成并复用 Rough.js 绘制对象，避免逐帧重建导致抖动。按需使用 `will-change`、`contain` 或 `translateZ(0)`，验证动画流畅度。

```ts
this.container.style.setProperty('--progress', String(progress));
this.element.dataset.animationState = isRunning ? 'running' : 'paused';
```

## 验证与提交

- 修改行为时补充对应测试。修复失败原因，禁止跳过或禁用测试。只格式化相关文件，避免覆盖已有改动。
- 前端用 Biome 格式化，执行 `pnpm type-check`、`pnpm check` 和 `pnpm test`（Vitest）。用 `pnpm build` 验证前端构建。
- Rust 改动用 `pnpm rust:fmt` 格式化，在 `src-tauri/` 下运行 `cargo test`。
- 完整交互流程用 `pnpm test:e2e`（Playwright）。按改动范围手动验证计时、主题切换、语言切换、托盘、通知和重启后的设置持久化。
- 提交前运行 `pnpm check:all`。该命令覆盖 TypeScript、Biome、Rust 格式与 Clippy 检查，测试需单独运行。说明实际验证结果和未验证项。
- 按功能小步提交。提交标题用英文，格式为 `<type>: <what> to <why>`，最多 100 个字符，末尾不加句号。允许的类型见 `commitlint.config.mjs`。

## Agent skills

### Issue tracker

任务和规格统一放在 elanzuo/tempus-ring 的 GitHub Issues。操作规则见 `docs/agents/issue-tracker.md`。

### Triage labels

使用五个默认分诊标签。含义见 `docs/agents/triage-labels.md`。

### Domain docs

项目采用单一领域上下文，使用根目录 `GLOSSARY.md` 和 `docs/adr/`。阅读规则见 `docs/agents/domain.md`。
