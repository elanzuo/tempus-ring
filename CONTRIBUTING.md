# 参与贡献

在 [Issues](https://github.com/elanzuo/tempus-ring/issues) 中查找或提出任务。报告故障时请附平台、版本、复现步骤和预期表现。安全问题请参阅 [安全反馈](SECURITY.md)。

## 分支与拉取请求

从最新的 `main` 创建功能分支，每个分支聚焦一项变更。**禁止在 `main` 上直接开发、提交或向其推送。** 所有变更都通过拉取请求（PR）合入 `main`。

```mermaid
flowchart TD
    Main("最新的 main") --> Branch("创建功能分支")
    Branch --> Develop("开发并在本地测试")
    Develop --> Push("分批提交并推送功能分支")
    Push --> PR("创建指向 main 的 PR")
    PR --> Checks("运行四项 CI")
    Checks --> CI{"是否全部通过？"}
    CI -->|通过| Review("审查变更并处理意见")
    Review -->|审查完成| Confirm("等待维护者明确确认合并")
    Confirm -->|已确认| Merge("将 PR 合入 main")
    Merge --> Sync("同步本地 main")
    CI -->|失败| Fix("在原分支修复、复测并推送")
    Review -->|需要修改| Fix
    Fix --> Checks

    classDef step fill:#e0f2fe,stroke:#7dd3fc,color:#075985
    classDef decision fill:#f0f9ff,stroke:#0284c7,color:#075985
    class Main,Branch,Develop,Push,PR,Checks,Review,Fix,Merge,Sync step
    class CI,Confirm decision
```

## 验证与合并

1. **本地验证**。遵循[开发指南](AGENTS.md#验证与提交)，行为变更请补充测试。提交前运行 `pnpm check:all` 和 `pnpm test`。原生改动还需在 `src-tauri/` 下运行 `cargo test`。
2. **提交 PR**。推送功能分支后，在 PR 中说明关联任务、变更内容、验证结果和未验证的平台。
3. **检查 CI**。核对 PR 最新提交的[四项 CI 任务](.github/workflows/build.yml)，覆盖 macOS Apple Silicon、macOS Intel、Linux x86_64 和 Windows x86_64。若检查失败或审查后需要修改，请推送到原功能分支，等待同一 PR 重新完成检查。
4. **确认合并**。四项 CI 全部通过、审查意见处理完毕并获得维护者明确确认后，方可合并 PR。合并后同步本地 `main`。

## 构建与发布

在 GitHub Actions 的 **Build and Release** 中选择分支并手动运行，可验证四个平台的完整构建。手动运行只上传安装包，不创建标签或 Release。

- macOS 的 Apple Silicon 和 Intel 版各生成一个 DMG。工作流使用临时签名（ad hoc），挂载镜像后校验应用签名和架构。此流程未使用 Developer ID，也未经过 Apple 公证。
- Windows 生成 NSIS 安装程序和 MSI，Linux 生成 AppImage、DEB 和 RPM。工作流只收集当前版本的安装包，缺少任一文件都会失败。

只有推送 `v*` 标签且全部构建成功后，工作流才会创建预发布草稿。维护者核对版本、15 个附件和发布说明后，再手动发布。附件包括七个安装包、两个按架构区分的 macOS 更新包、五份更新签名和一份 `latest.json`。发布后请保留附件名称。

### 应用内更新

首次发布前用 `pnpm tauri signer generate -w ~/.tauri/tempus-ring.key` 生成专用密钥对，设置密码并将私钥和密码安全备份。将公钥文件内容保存到 GitHub Actions 变量 `TEMPUS_UPDATER_PUBLIC_KEY`，将私钥文件内容和密码分别保存到 Actions Secrets 的 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。勿将私钥或密码提交到仓库。后续版本沿用同一密钥对。更新签名与 Apple 签名及公证相互独立。

预览通道包含已发布的预发布版和正式版，稳定通道只包含正式版。标签、应用版本和清单版本应一致。Linux DEB、RPM 和未内置公钥的自行构建版只提示下载。开发调试构建未配置公钥时不在后台联网。

### 发布与升级验收

1. 推送标签前运行 `node --test tests/release-installers.mjs`。生成草稿后，逐项核对 `latest.json` 中的平台、架构、下载文件名和签名内容。两个 Mac 架构及 Windows 的 MSI、NSIS 应各自匹配对应附件。发布说明会显示在「关于」中。
2. v0.1.1 及更早版本需要手动安装 v0.1.2。首次发布前用独立测试密钥和两个递增版本演练升级。后续从已内置相应公钥的旧版开始，检查下载、验签、安装和重启，逐项比对升级前后的偏好与统计记录。
3. 按[桌面端验证](tests/e2e/README.md#桌面端验证)检查异常路径。记录实际验证的平台、架构、安装格式和版本。发布后验证公开附件可以下载，再同步中英文 README 的下载链接和 Linux 安装命令。

## 许可

请确保有权提交相关内容。除非明确另有说明，提交到本项目的原创代码按 Apache License 2.0 授权。引入第三方内容时请附来源和许可。
