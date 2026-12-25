# Tempus Ring 端到端测试

Playwright 在 Chromium 和 WebKit 中各运行 27 个用例，使用 400 × 600 的浏览器视口。桌面应用还需单独验证。

## 覆盖范围

| 文件 | 主要检查 |
| --- | --- |
| `timer.spec.ts` | 初始时间、开始、暂停、继续、重置、指针进度及未完成的轮次计数 |
| `themes.spec.ts` | 三种主题的样式表加载、切换、保存、取消和计时中切换 |
| `i18n.spec.ts` | 四种语言、翻译显示、保存、取消和计时中切换 |
| `notifications.spec.ts` | 模拟浏览器通知权限和通知请求，检查开关及本地存储 |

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

## 排查失败

- 失败截图位于 `test-results/`。首次重试时记录跟踪文件，用 `pnpm exec playwright show-trace <文件路径>` 查看。
- 优先等待界面状态变化。例如用 `#pause-btn` 的可见性判断计时是否开始，用 `#timer-display` 断言剩余时间。
- 浏览器使用本地存储回退路径。原生存储、系统托盘、实际通知送达和声音需要在桌面端单独验证。
