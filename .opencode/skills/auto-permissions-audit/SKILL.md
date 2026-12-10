---
name: auto-permissions-audit
description: 审计 OpenCode Auto Permissions 插件的决策记录（decisions.jsonl），做定期人工/自动化审核。Use when 用户说“审核权限决策”“审查 auto-permissions 记录”“权限审计”“permission audit”“decisions.jsonl 分析”“最近放行/拒绝了什么”等。全程只读，不改日志，不触发任何权限请求。
---

# Auto Permissions 决策审计

对 `opencode-auto-permissions` 插件的隐私最小化诊断记录做**只读**定期审核，
把保留窗口内的权限判定整理成结论优先的中文报告。全程**不写**日志、**不**发起权限请求、
**不**修改 `decisions.jsonl`。

> 记录是隐私最小化的：只含动作类型、判定、来源、原因码、时机、失败类别与模型信息，
> **不含**命令、路径、工具输入、对话文本。因此本审计只能做“趋势/异常/风险”判断，
> 无法还原“具体哪条命令被放行”。

## 前置条件

- 插件需开启 `debug`（全局 `opencode.json` 已有 `{"debug": true}`），否则日志文件可能为空或不存在。
- 依赖 `jq`（脚本用它过滤与聚合）。
- 日志默认路径：`$XDG_STATE_HOME/opencode/auto-permissions/decisions.jsonl`
  （通常 `~/.local/state/opencode/auto-permissions/decisions.jsonl`）。

## 脚本引用

审计脚本随插件仓库分发（不在全局技能目录）：

- 绝对路径：`/home/git/working/opencode-plugins/opencode-auto-permissions/scripts/audit-decisions.sh`
- 相对本 skill 目录：`../../../scripts/audit-decisions.sh`

若仓库被移动，以插件实际路径为准（`--path <file>` 可显式指定日志）。

## 工作流

### 1. 全貌（推荐先跑）

```bash
bash /home/git/working/opencode-plugins/opencode-auto-permissions/scripts/audit-decisions.sh --summary
```

得到窗口内（默认 30 天）的聚合 JSON：`total / byEvent / decisions / sources /
reasonCodes / actions / failures / failureCategories`。

### 2. 按需下钻

```bash
.../audit-decisions.sh --days 7            # 近 7 天判定表（TSV）
.../audit-decisions.sh --raw --event model_failure   # 模型失败原始记录
.../audit-decisions.sh --raw --event failure        # 决策失败
.../audit-decisions.sh --raw --all                 # 全事件
.../audit-decisions.sh --path /custom/decisions.jsonl --days 14
```

### 3. 分析清单

对照 `--summary` 逐项判断，再必要时下钻原始记录：

- **判定分布**：`decisions` 里 `allow` / `deny` / `session` 的比例是否合理；
  全 `allow` 且 `failures` 高，往往说明 Reviewer 模型异常而非策略过宽。
- **可疑放行**：`reasonCodes` / `actions` 中是否出现本应人工确认的动作类型被自动放行。
- **失败/超时率**：`failures` 与 `failureCategories`（`timeout` / `invalid_response` / `error`）。
  高 `timeout` 通常指向 Reviewer 模型慢或不稳定，可考虑换更快模型 / 降 `variant`。
- **模型回退频率**：`model_attempt` 次数显著大于 `model_decision`，说明频繁 fallback。
- **按天突增**：结合 `--days 1` 或按 `timestamp` 分桶，找出异常日。

### 4. 输出（默认聊天，不落盘）

用中文给出“结论优先”报告：

1. **结论**：一句话总评（正常 / 需关注 / 有异常）与主要依据。
2. **关键指标表**：总数、判定分布、失败/超时率、高频原因码。
3. **风险项**：逐条列出可疑点（标注事件类型与时间窗）。
4. **建议**：可执行项（如更换 Reviewer 模型、收紧某类动作、调 `retainDays`）。

## 约束

- 只读：不得修改、删除、轮转 `decisions.jsonl`，也不得为审计而开启含命令的详细日志。
- 不得因本审计发起任何权限请求或执行被审计过的动作。
- 涉及“放宽/收紧策略”的建议仅作为输出，**不**代为修改 `opencode.json`，除非用户明确要求。
