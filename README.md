<p align="center"><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>

# Tempus Ring

Tempus Ring is a cross-platform desktop Pomodoro timer built with Tauri 2 and TypeScript. A dial with 100 tick marks shows your progress, and a digital countdown shows the time left. A row of dots tracks your work sessions in the current cycle.

[Download v0.1.2 (pre-release)](#download-and-install) · [All releases](https://github.com/elanzuo/tempus-ring/releases)

<p align="center">
  <img src="./docs/assets/demo.gif" alt="Setting a one-minute work session in Tempus Ring on macOS and switching themes while the timer runs" width="800">
</p>

- Set the duration of work sessions, short breaks, and long breaks. Choose whether to start the next session or break automatically.
- Choose from three themes — Cloudlight, Afterglow, and Nightfall.
- Control the timer from the system tray and enable notifications and sound alerts for the end of each session or break.
- Use the app in English, Simplified Chinese, Traditional Chinese, or Japanese.

## Download and install

Choose one package for your system. The [v0.1.2 pre-release](https://github.com/elanzuo/tempus-ring/releases/tag/v0.1.2) includes installation tips and SHA-256 checksums.

| Platform | Download | Installation |
| --- | --- | --- |
| macOS | [Apple silicon (DMG)](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_aarch64.dmg) · [Intel (DMG)](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64.dmg) | Check **About This Mac** for your chip or processor. Open the DMG and drag **Tempus Ring** to **Applications**. |
| Windows x64 | [EXE](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64-setup.exe) · [MSI](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_x64_en-US.msi) | Run the EXE or MSI and follow the prompts. Stay online in case the installer needs to download WebView2. |
| Linux x86_64 | [DEB](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_amd64.deb) · [RPM](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring-0.1.2-1.x86_64.rpm) · [AppImage](https://github.com/elanzuo/tempus-ring/releases/download/v0.1.2/Tempus.Ring_0.1.2_amd64.AppImage) | Choose DEB for Ubuntu or Debian, RPM for Fedora, or AppImage to run without installing. |

> Both macOS builds use ad hoc signatures and have not been notarized by Apple. If macOS cannot verify the developer, see [Apple’s guidance](https://support.apple.com/en-us/102445).

<details>
<summary>Linux installation commands</summary>

Open a terminal in the download folder and run only the commands for the package you chose.

| Package | Command |
| --- | --- |
| Ubuntu / Debian | `sudo apt install ./Tempus.Ring_0.1.2_amd64.deb` |
| Fedora | `sudo dnf install ./Tempus.Ring-0.1.2-1.x86_64.rpm` |
| AppImage | `chmod +x ./Tempus.Ring_0.1.2_amd64.AppImage`<br>`./Tempus.Ring_0.1.2_amd64.AppImage` |

</details>

You can also build Tempus Ring from source for free. A paid Mac App Store edition is planned for easier installation and updates.

## App updates and macOS windows

If you’re using **v0.1.1 or earlier**, quit Tempus Ring and install v0.1.2 manually once. You can then check for future updates in the app.

Open **Settings → About** to check for updates. Daily checks and automatic downloads are on by default. You can turn either off there. These options take effect immediately. Checking GitHub Releases requires an internet connection. The timer works offline.

- **Preview** (default) includes pre-releases and stable releases. **Stable** includes only stable releases.
- The macOS, Windows and Linux AppImage release builds verify downloaded updates and ask before installing. Save or discard any settings edits first. If a timer is running or paused, finish or reset it before choosing **Install and restart**.
- For Linux DEB or RPM packages and builds without the update public key, follow the release link to download the new package manually.

On macOS, the red close button hides the timer and keeps it running. Click the Dock icon to bring back a hidden or minimized window. Click the menu bar icon to toggle the window, or choose **Quit Tempus Ring** from its menu to exit.

## Local development

Install Node.js, pnpm, Rust, and the [Tauri 2 prerequisites for your platform](https://v2.tauri.app/start/prerequisites/). Then run the following commands.

```sh
git clone https://github.com/elanzuo/tempus-ring.git
cd tempus-ring
pnpm install --frozen-lockfile
pnpm tauri:dev
```

`pnpm tauri:dev` starts Vite automatically. To work on the web interface alone, run `pnpm dev`. Use the desktop app to test the system tray and native notifications.

## Build and test

```sh
pnpm check:all
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm test:e2e
pnpm build
pnpm tauri:build
```

## Project structure

The frontend is organized into types, services, factories, and components. Theme styles live in `src/styles/` and translations in `src/i18n/locales/`. The Rust commands, native services, and system tray code live in `src-tauri/src/`.

For more details, see the [Roadmap](ROADMAP.md), [Timer configuration](docs/timer-configuration.md), the [Glossary](GLOSSARY.md), the [Contributing guide](CONTRIBUTING.md), and [Reporting security issues](SECURITY.md). These documents are in Simplified Chinese.

## License

Copyright © 2025–2026 Elan Zuo

The project's original code, documentation, and notification sounds are licensed under the [Apache License 2.0](LICENSE). See the [trademark guidelines](TRADEMARK.md) for use of the official name, logo, and app icon. Third-party materials retain their respective licenses, as listed in [Third-party notices](THIRD_PARTY_NOTICES.md).
