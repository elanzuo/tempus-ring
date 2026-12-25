# GitHub Issues

任务和规格使用 `gh` 管理。每次会话首次创建 Issue 前，运行
`gh repo view --json nameWithOwner`，确认目标为 `elanzuo/tempus-ring`。
若不一致，先向用户核实。不要向技能来源仓库提交任务。

## 常用操作

- 发布任务或规格用 `gh issue create --title "..." --body "..."`，多行正文用 heredoc。
- 读取用 `gh issue view <编号> --json number,title,body,labels,comments`。
- 列表用 `gh issue list --state open`，按需筛选标签和状态。
- 评论用 `gh issue comment`，调整标签用 `gh issue edit` 的 `--add-label` 或 `--remove-label`。
- 关闭前先单独评论说明原因，再用 `gh issue close`。

## 子任务和依赖

- 用 `gh issue create --parent <父编号>` 建立子任务。无法使用时，在子任务正文顶部写 `Part of #<父编号>`，并在父任务中维护清单。
- 用 `gh issue edit <子编号> --add-blocked-by <前置编号>` 记录依赖。无法使用时，在正文顶部写 `Blocked by: #<编号>`。
- 所有前置任务关闭后才可开始。用 `gh api repos/{owner}/{repo}/issues/<编号> --jq .issue_dependencies_summary.blocked_by` 查看未关闭的前置任务数。

## PR 分诊

**PRs as a request surface: no.**

外部 PR 不进入需求分诊队列。遇到裸编号，先用 `gh pr view` 判断是否为 PR，再按需读取 Issue。
