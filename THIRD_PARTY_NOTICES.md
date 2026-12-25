# 第三方许可声明

## 仓库内的第三方文件

`.agents/skills/` 中的开发技能来自 [Matt Pocock 的 skills](https://github.com/mattpocock/skills/tree/688f28b1fffc493a91d0d92f4a41ec1a8a853194)，采用 [MIT 许可](.agents/skills/LICENSE)。来源与版本见 [skills-lock.json](skills-lock.json)。

## 构建依赖

前端使用 Tauri、Lucide 等依赖，版本见 [pnpm-lock.yaml](pnpm-lock.yaml)。Rust 依赖包括 Tauri、Symphonia 等，版本见 [Cargo.lock](src-tauri/Cargo.lock)。这些依赖保留各自的许可证。

发布安装包前，请按目标平台和实际打包内容核对依赖，随包提供适用的版权声明、许可全文及所需源码获取说明。可用 `pnpm licenses list --prod` 和 `cargo metadata --locked --format-version 1 --manifest-path src-tauri/Cargo.toml` 生成核对清单。部分 Rust 依赖采用 MPL-2.0，包括 Symphonia。本文仅说明源码仓库的第三方内容，安装包需要单独整理随附声明。
