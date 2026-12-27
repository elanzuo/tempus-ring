<p align="center"><a href="./README.md">English</a> · <strong>简体中文</strong></p>

# Tempus Ring

Tempus Ring 是一款基于 Tauri 2 和 TypeScript 的跨平台桌面番茄钟。模拟表盘用 100 格刻度显示计时进度，配合数字倒计时和工作轮次提示。

[下载 v0.1.2 预发布版](#下载与安装) · [全部版本](https://github.com/elanzuo/tempus-ring/releases)

<p align="center">
  <img src="./docs/assets/demo.gif" alt="在 macOS 版 Tempus Ring 的独立设置窗口中将专注时长设为 1 分钟，并在计时过程中切换主题" width="800">
</p>

- 自定义专注、短休息和长休息时长，设置是否自动进入下一阶段。
- 在云光、霞光环和夜幕三种主题间切换。
- 支持系统托盘、阶段结束提醒和提示音。
- 支持简体中文、繁体中文、英语和日语。

## 下载与安装

请根据系统选择一个安装包。详细安装说明和 SHA-256 校验值见 [v0.1.2 预发布页面](https://github.com/elanzuo/tempus-ring/releases/tag/v0.1.2)。

| 平台 | 下载 | 安装方法 |
| --- | --- | --- |
| macOS | [Apple 芯片版（DMG）](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_aarch64.dmg) · [Intel 版（DMG）](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64.dmg) | 在「关于本机」中查看芯片或处理器型号。打开 DMG，将 **Tempus Ring** 拖入「应用程序」文件夹。 |
| Windows x64 | [EXE](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64-setup.exe) · [MSI](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64_en-US.msi) | 双击 EXE 或 MSI，按向导完成安装。请保持联网，以便安装程序在需要时下载 WebView2。 |
| Linux x86_64 | [DEB](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_amd64.deb) · [RPM](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring-0.1.2-1.x86_64.rpm) · [AppImage](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_amd64.AppImage) | Ubuntu 或 Debian 选 DEB，Fedora 选 RPM。免安装运行可选 AppImage。 |

> 两个 macOS 版本均使用临时签名，尚未经过 Apple 公证。如果 macOS 提示无法验证开发者，请参阅 [Apple 官方指引](https://support.apple.com/zh-cn/102445)。

<details>
<summary>Linux 安装命令</summary>

在下载目录中打开终端，只运行所选安装包对应的命令。

| 安装包 | 命令 |
| --- | --- |
| Ubuntu / Debian | `sudo apt install ./Tempus.Ring_0.1.2_amd64.deb` |
| Fedora | `sudo dnf install ./Tempus.Ring-0.1.2-1.x86_64.rpm` |
| AppImage | `chmod +x ./Tempus.Ring_0.1.2_amd64.AppImage`<br>`./Tempus.Ring_0.1.2_amd64.AppImage` |

</details>

你也可以免费获取源码并自行构建。计划提供付费的 Mac App Store 版本，方便用户通过商店安装和更新。

## 应用更新与 macOS 窗口恢复

如果你使用的是 **v0.1.1 或更早版本**，请先完全退出 Tempus Ring，再手动安装一次 v0.1.2。之后即可在应用内检查更新。

打开「设置 → 关于」可手动检查更新。每天自动检查和自动下载默认开启，可分别关闭，修改后立即生效。检查更新需要联网访问 GitHub Releases，离线时仍可正常计时。

- **预览版**（默认）包含预发布版和正式版，**稳定版**只接收正式版。
- macOS、Windows 和 Linux AppImage 发布包会验证更新包签名，安装前需要你确认。请先保存或放弃未保存的设置。如果正在计时或已暂停，请先结束或重置计时，再选择「安装并重启」。
- 使用 Linux DEB、RPM 或未内置更新公钥的自行构建版时，可通过发布页链接手动下载新版。

在 macOS 上，点击红色关闭按钮会隐藏主窗口，计时继续。单击 Dock 图标可恢复隐藏或最小化的窗口。单击菜单栏图标可切换窗口的显示和隐藏，选择菜单中的「退出 Tempus Ring」可彻底退出应用。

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

参阅[产品路线图](ROADMAP.md)、[计时配置](docs/timer-configuration.md)、[领域术语](GLOSSARY.md)、[贡献指南](CONTRIBUTING.md)和[安全问题反馈](SECURITY.md)。

## 许可

Copyright © 2025–2026 Elan Zuo

项目原创代码、文档和提示音采用 [Apache License 2.0](LICENSE)。官方名称、标志及应用图标的使用见[品牌规范](TRADEMARK.md)。第三方内容保留各自许可，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
