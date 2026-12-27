# Tempus Ring 端到端测试

Playwright 在 Chromium 和 WebKit 中运行用例。默认视口为 400 × 600，部分用例会调整为主窗口或设置窗口尺寸。运行 `pnpm exec playwright test --list` 可查看当前用例。

## 覆盖范围

| 文件 | 主要检查 |
| --- | --- |
| `timer.spec.ts` | 初始时间、开始、暂停、继续、重置、指针进度及未完成的轮次计数 |
| `themes.spec.ts` | 三种主题的样式表加载、切换、保存、取消和计时中切换 |
| `i18n.spec.ts` | 四种语言、翻译显示、保存、取消和计时中切换 |
| `notifications.spec.ts` | 模拟浏览器通知权限和通知请求，检查开关及本地存储 |
| `settings.spec.ts` | 草稿、预览、保存、取消和计时期间的设置变更 |
| `settings-window.spec.ts` | 模拟桌面通信，验证独立窗口布局、版本、更新操作、首次焦点和 Tab 导航 |
| `appearance-recovery.spec.ts`、`renderer-lifecycle.spec.ts` | 外观加载失败后的恢复、表盘切换和计时控件生命周期 |
| `statistics.spec.ts`、`statistics-recovery.spec.ts` | 统计读写、清空、异常恢复和多窗口冲突 |

## 运行

首次使用时，在项目根目录安装依赖和浏览器。

```bash
pnpm install
pnpm exec playwright install chromium webkit
```

```bash
pnpm test:e2e
pnpm test:e2e:headed
pnpm test:e2e:ui
pnpm exec playwright test timer.spec.ts --project=webkit
pnpm exec playwright test --debug
```

[Playwright 配置](../../playwright.config.ts) 会启动 `pnpm dev`。本地已有服务时会复用
<http://localhost:1420>，运行前注意核对该端口的内容。Vitest 单独运行单元和集成测试。

要验证生产包，先停掉占用该端口的开发服务，再运行以下命令，在另一个终端执行 `pnpm test:e2e`。

```bash
pnpm build
pnpm preview --port 1420 --strictPort
```

## 桌面端验证

浏览器用例使用模拟的更新状态。以下测试使用独立应用标识、临时数据和测试密钥，避免覆盖日常使用的应用。

- **窗口**。切换到夜幕主题，反复打开设置，观察首帧是否闪白。初始选中「外观」时应无焦点框，按 Tab 后出现焦点框。计时中关闭主窗口，再从托盘或 Dock 恢复，确认倒计时延续。
- **macOS 自动检查窗口行为**。授予测试终端辅助功能权限，仅打开测试应用的主窗口，在仓库根目录运行 `swift tests/close-to-tray.swift <测试应用进程号>`。脚本会点击红色关闭按钮，检查托盘是否保留，并从隐藏、最小化和可见状态单击 Dock 图标。
- **检查与重试**。用受控更新源模拟断网、普通 403、限流 403 和 429。核对手动检查的提示和恢复时间，检查请求日志，确认限流期间没有重复请求，重启后仍遵守等待时间。关闭自动检查后，到期只能手动重试。后台失败不应弹窗。
- **升级**。检查稳定和预览通道的版本筛选。用损坏的更新包验证安装被阻止，再用有效签名包验证下载和重启。计时中、暂停或有未保存的设置草稿时应阻止安装。升级后的数据核对见[发布与升级验收](../../CONTRIBUTING.md#发布与升级验收)。

## 排查失败

- 失败截图位于 `test-results/`。首次重试时记录跟踪文件，用 `pnpm exec playwright show-trace <文件路径>` 查看。
- 优先等待界面状态变化。例如用 `#pause-btn` 的可见性判断计时是否开始，用 `#timer-display` 断言剩余时间。
- 浏览器使用本地存储回退路径。原生存储、系统托盘、实际通知送达和声音需要在桌面端单独验证。
