<p align="center"><a href="./README.md">English</a> · <strong>简体中文</strong></p>

# Tempus Ring

Tempus Ring 是一款基于 Tauri 2 和 TypeScript 的跨平台桌面番茄钟。模拟表盘用 100 格刻度显示计时进度，配合数字倒计时和工作轮次提示。

<p align="center">
  <img src="./docs/assets/demo.gif" alt="在 macOS 版 Tempus Ring 的独立设置窗口中将专注时长设为 1 分钟，并在计时过程中切换主题" width="800">
</p>

- 自定义专注、短休息和长休息时长，设置是否自动进入下一阶段。
- 在云光、霞光环和夜幕三种主题间切换。
- 支持系统托盘、阶段结束提醒和提示音。
- 支持简体中文、繁体中文、英语和日语。

## 获取应用

可以免费获取源码并自行构建。官方安装包发布后可在 [GitHub Releases](https://github.com/elanzuo/tempus-ring/releases) 下载。计划提供付费的 Mac App Store 版本，方便用户通过商店安装和更新。

## 本地开发

准备 Node.js、pnpm、Rust 和 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)，然后运行以下命令。

```sh
git clone https://github.com/elanzuo/tempus-ring.git
cd tempus-ring
pnpm install --frozen-lockfile
pnpm tauri:dev
```

桌面开发命令会自动启动 Vite。仅调试网页时可运行 `pnpm dev`。托盘和原生提醒需要在桌面端验证。

## 构建与测试

```sh
pnpm check:all
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm test:e2e
pnpm build
pnpm tauri:build
```

## 项目结构

前端由类型、服务、工厂和组件分层组成。主题样式位于 `src/styles/`，本地化文本位于 `src/i18n/locales/`。Rust 命令、原生服务和托盘逻辑位于 `src-tauri/src/`。

参阅[计时配置](docs/timer-configuration.md)、[领域术语](GLOSSARY.md)、[贡献指南](CONTRIBUTING.md)和[安全问题反馈](SECURITY.md)。

## 许可

Copyright © 2025–2026 Elan Zuo

项目原创代码、文档和提示音采用 [Apache License 2.0](LICENSE)。官方名称、标志及应用图标的使用见[品牌规范](TRADEMARK.md)。第三方内容保留各自许可，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
