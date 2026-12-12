# DSH Context Guard

在 DSH 工具调用中拒绝高风险请求，或拦下已经产生的超限文本。插件只返回拒绝理由和缩小查询范围的建议，不改写命令、不执行替代命令、不自动重试，也不返回截断预览。未超限的结果交还给 DSH 原有策略。

## 为什么只查一行也要检查

`Get-Content sample.txt | Select-Object -Index 1` 只取第二行，但该行可能是一整段压缩代码。若它有 10,014 个 UTF-8 字节，默认配置会让工具得到如下反馈，原文不会随错误返回。

> Tool ran. Its result was blocked. Reason: one output line exceeded the 4096 byte limit (at least 10014 bytes). A line count alone cannot bound width. Select specific fields or a short byte range. Do not retry automatically. Check for side effects first.

下一次可以明确请求字段、长度或短片段。对写入、构建、部署等有副作用的操作，先确认前一次的实际状态。

## 安装

已在 DeepSeek Harness `0.2.2-rc.5`、Node.js 24 和 Windows PowerShell 7 环境验证。以下示例使用独立 profile。要让日常使用的应用生效，请把 `guard-test` 换成该应用实际使用的 profile 名并重启应用。使用 DSH 源码时，在 DSH 根目录把 `dsh` 换成 `pnpm dsh`。

```powershell
git clone https://github.com/Joe-zhouman/dsh-context-guard.git
dsh plugin --profile guard-test add ./dsh-context-guard
dsh --profile guard-test --dump-config | Select-String context-guard
```

本地安装链接到克隆目录，无需构建或安装运行时依赖。卸载用 `dsh plugin --profile guard-test remove dsh-context-guard`。

## 两个拦截点

1. `ctx.tools.guard` 检查 `bash` 和 `pwsh` 的 `command`。命中时返回 `CONTEXT_GUARD_DENIED`，工具本体没有运行。它只看命令字符串，不读取文件、不启动探测进程。DSH 的审批可能在此前发生。
2. `tools/post-execute` 检查各工具已渲染的文本块。超限返回 `kind: block` 和 `CONTEXT_GUARD_BLOCKED`，让 DSH 用简短错误替代整份结果。若原结果是错误，提示会保留执行状态的不确定性。自己的执行前拒绝不会被再次拦截。

| 场景 | 处理 | 建议 |
| --- | --- | --- |
| `cat bundle.min.js`、`Get-Content events.jsonl` | 执行前拒绝 | 选取字段或明确限定字节范围 |
| `sed -n '42p' events.jsonl`、`head -n 1 app.min.js` | 执行前拒绝 | 同时限制行宽 |
| `git log --all`、`rg --files \| xargs cat` | 执行前拒绝 | 给出提交数、文件范围或计数 |
| 普通文件的异常长行、Base64、单行 JSON | 结果超限时拦截 | 查长度、指定字段或片段 |
| 递归搜索、目录清单、测试日志、堆栈、补丁、MCP 文本 | 结果超限时拦截 | 限定路径，先看统计，分批查询 |

预检是启发式规则，可能拒绝小文件。文件后缀包括 `.min.js`、`.min.css`、`.map`、`.jsonl` 和 `.ndjson`。只识别 [规则中列出的写法](src/preflight.js)。重定向、多行脚本和多数管道只检查结果。类似 [RTK](https://github.com/rtk-ai/rtk) 的常见高输出场景在这里用于提示用户主动缩小范围。

## 配置

在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中按 id 覆盖插件行。下面展示默认配置。

```yaml
- id: context-guard
  name: dsh-context-guard
  config:
    preflight: true
    maxLineBytes: 4096
    maxBytes: 24576
    maxLines: 400
    # tools: [bash, pwsh, read, grep, glob]
```

省略 `tools` 时检查所有工具的结果。设置后只有列出的名称参与两阶段检查，空数组关闭全部检查。设置 `preflight: false` 可以只按实际结果判断。预算必须是正安全整数，等于阈值时放行。未知键和无效配置会在加载时报错。

[计量逻辑](src/budget.js) 将同一结果的文本块按顺序连接，按 UTF-8 计算。总量包括换行符，行宽不含换行符。CRLF、CR 和 LF 都算一次换行，末尾换行不增加空行。总量先检查，遇到超限即可提前退出，因此提示给出下界。

## 保护范围

每次工具返回单独计量，无法限制多次小调用累积的上下文。只检查当前钩子收到的文本，不覆盖图片、工具参数、额外上下文或后续插件另行注入的内容。上游工具可能已自行截断或保存输出。插件不能防止进程产生大量数据，也无法撤销副作用。它不替代沙箱、权限检查或 DSH 自身的上下文管理。

## 验证

在本仓库运行 `npm test`。集成检查需要已构建的 DSH 源码树，默认位于同级的 `../dsh`。也可显式传路径。

```powershell
npm run test:dsh -- D:/Github/dsh
npm run test:pwsh -- D:/Github/dsh
```

第一项检查真实 DSH 工具注册表、受控工具的调用次数、结果和卸载。第二项通过 DSH 启动真实 pwsh，在临时目录读取短行和超长行。两项都无需模型密钥。
