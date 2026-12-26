<p align="center"><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>

# Tempus Ring

Tempus Ring is a cross-platform desktop Pomodoro timer built with Tauri 2 and TypeScript. A dial with 100 tick marks shows your progress, and a digital countdown shows the time left. A row of dots tracks your work sessions in the current cycle.

<p align="center">
  <img src="./docs/assets/demo.gif" alt="Setting a one-minute work session in Tempus Ring on macOS and switching themes while the timer runs" width="800">
</p>

- Set the duration of work sessions, short breaks, and long breaks. Choose whether to start the next session or break automatically.
- Choose from three themes — Cloudlight, Afterglow, and Nightfall.
- Control the timer from the system tray and enable notifications and sound alerts for the end of each session or break.
- Use the app in English, Simplified Chinese, Traditional Chinese, or Japanese.

## Get the app

You can build Tempus Ring from source for free. Official installers will be published on [GitHub Releases](https://github.com/elanzuo/tempus-ring/releases). A paid Mac App Store edition is planned for easier installation and updates.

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

For more details, see [Timer configuration](docs/timer-configuration.md), the [Glossary](GLOSSARY.md), the [Contributing guide](CONTRIBUTING.md), and [Reporting security issues](SECURITY.md). These documents are in Simplified Chinese.

## License

Copyright © 2025–2026 Elan Zuo

The project's original code, documentation, and notification sounds are licensed under the [Apache License 2.0](LICENSE). See the [trademark guidelines](TRADEMARK.md) for use of the official name, logo, and app icon. Third-party materials retain their respective licenses, as listed in [Third-party notices](THIRD_PARTY_NOTICES.md).
