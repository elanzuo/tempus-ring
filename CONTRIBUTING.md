# 参与贡献

在 [Issues](https://github.com/elanzuo/tempus-ring/issues) 中查找或提出任务。报告故障时请附平台、版本、复现步骤和预期表现。安全问题请参阅 [安全反馈](SECURITY.md)。

从 main 建立分支，每次聚焦一项变更。遵循 [开发指南](AGENTS.md)，行为变更请补充测试。提交前运行 `pnpm check:all` 和 `pnpm test`，原生改动还需在 src-tauri 运行 `cargo test`。在拉取请求中说明关联任务、验证结果和未验证的平台。

请确保有权提交相关内容。除非明确另有说明，提交到本项目的原创代码按 Apache License 2.0 授权。引入第三方内容时请附来源和许可。
