# DSH Context Guard

DSH 的工具输出保护插件。高风险 Shell 请求会在运行前被拒绝。其他工具返回的文本若超过预算，插件通过 DSH 的 `spillStore` 保存全文，模型收到文件位置、回读 ID 和统计信息。插件不会改写命令、自动重试或在通知中附带原文预览。

## 示例

`Get-Content sample.txt | Select-Object -Index 1` 只取第二行，但这一行可能超过一万字节。v0.2.0 会保留成功状态，并向模型返回类似下面的通知。

```text
[CONTEXT_GUARD_OVERFLOW] Tool ran successfully. Exceeded maxLineBytes (4096).
10016 bytes, 1 line, longest line 10014 bytes, ~2512 tokens.
Full text saved to "…/session-…/…-context-guard.txt"
Use inspect_output with id="…" and action="info", "lines", "search", "tail" or "slice". Do not repeat the original call.
```

## 安装

已在 DeepSeek Harness `0.3.0-rc.1`、Node.js 24 和 Windows 上的 PowerShell 7 环境验证；`engines.dsh` 仍覆盖 0.2 线（`0.2.2-rc.5` 起），该线本次未复测。以下示例使用独立 profile。要让日常使用的应用生效，请把 `guard-test` 换成该应用实际使用的 profile 名并重启应用。使用 DSH 源码时，在 DSH 根目录把 `dsh` 换成 `pnpm dsh`。

```powershell
git clone https://github.com/PlainfoldTools/dsh-context-guard.git
dsh plugin --profile guard-test add ./dsh-context-guard
dsh --profile guard-test --dump-config | Select-String context-guard
```

本地安装链接到克隆目录，无需构建或安装运行时依赖。卸载用 `dsh plugin --profile guard-test remove dsh-context-guard`。

## 执行流程

1. `ctx.tools.guard` 检查 `bash` 和 `pwsh` 的命令字符串。命中 [预检规则](src/preflight.js) 时返回 `CONTEXT_GUARD_DENIED`，不探测文件、不执行命令。规则覆盖直接读取压缩 JS、CSS、源映射、JSONL 和 NDJSON，部分只限制行数的读取，无数量限制的 Git 历史和递归文件转储。预检可能误判小文件，可单独关闭。
2. `tools/post-execute` 先尊重后续策略的拒绝或替换，再检查工具返回的文本。单行、总字节、总行数、单次或单轮估算 token 任一超限，就用 DSH 的 `spillStore.saveText` 保存按顺序拼接的原始文本块。默认本地后端在系统临时目录创建私有的 `dsh-spill-*/session-*/`。相同会话再次收到完全相同的文本时，优先复用校验通过的文件。
3. 插件只替换模型可见的文本，保留成功或失败状态及非文本块。被替换或带标记的结果包在 `[CONTEXT_GUARD_WARNING]`…`[/CONTEXT_GUARD_WARNING]` 和 `<guarded_output>`…`</guarded_output>` 信封里，先说明它不是工具的原始结果；未改动的输出不加信封。DSH 仍持有原始程序返回值、错误和元数据。缺少会话、存储不可用或配额耗尽时返回 `CONTEXT_GUARD_BLOCKED`，不回退到输出全文。此时原工具可能已经产生副作用。

## 按需回读

`inspect_output` 只接受当前会话的输出 ID，不接受任意路径。例如查看第 100 至 120 行，每行最多显示 160 个 Unicode 码点。

```json
{"id":"通知中的 ID","action":"lines","startLine":100,"endLine":120,"maxColumns":160}
```

| action | 参数与含义 |
| --- | --- |
| `info` | 行数、字符数、UTF-8 字节数、最长行字节数 |
| `lines` | `startLine` 和 `endLine` 从 1 开始，含两端 |
| `tail` | `count` 指定末尾行数 |
| `search` | `query` 区分大小写，按字面量匹配整行中的子串 |
| `slice` | `start` 从 0 开始，`length` 按 Unicode 码点计数，适合单行 JSON |

`lines`、`tail` 和 `search` 可显式指定 `maxColumns`，省略处标注 `[elided]`。渲染后超过 `maxLineBytes` 的行替换为 `[line omitted: …]` 标记（含原字节数和 search 命中的全文码点偏移，可直接用作 `slice.start`；标记按 `maxLineBytes` 自动缩短以容纳），其余行照常返回；`slice` 产生过宽行时报错。带信封的结果先扣除信封的字节和行数再计算正文预算，信封警告也按 `maxLineBytes` 折行。回读前核对文件身份、长度和 SHA-256。回读的总字节或总行数超限仍会被拒绝，不再转存。对直接引用已登记路径的 read、grep、bash 和 pwsh 也有防重复处理，无法识别所有路径别名和脚本间接读取。

## 配置

在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中按 id 覆盖配置。以下为默认值。

```yaml
- id: context-guard
  name: dsh-context-guard
  config:
    preflight: true
    maxLineBytes: 4096
    maxBytes: 24576
    maxLines: 400
    maxTokens: 6000
    maxTurnTokens: 16000
    maxSessionBytes: 268435456
    maxGlobalBytes: 1073741824
    ttlHours: 24
    # tools: [bash, pwsh, read, grep, glob]
```

省略 `tools` 时检查所有工具的文本，包括 MCP。指定列表后只检查列出的工具，专用回读工具始终受限。关闭 `preflight` 可只按实际结果判断。预算为正安全整数，等于阈值时放行。UTF-8 总量包括换行符，行宽按渲染后的行（含行号前缀）计算，不含换行符。CRLF、CR、LF 各算一次换行，末尾换行不增加空行。

单轮按 `agent/pre-step` 的会话和轮次累计，覆盖同轮不同步骤和并行调用。使用 DSH 的 `tokenMeter.estimateMessage`，精简配置缺少该服务时按相同的文本密度估算。它是近似值，并非模型精确分词。超限后仍需返回短通知，因此该阈值不能硬性限制整轮请求的 token 总数。预算耗尽时下一轮再回读。

## 存储与限制

- 默认单会话 256 MiB、插件实例合计 1 GiB。并行写入先预留配额，超额拒绝新写入。24 小时后在下一次保存或回读时清理本实例登记且校验通过的过期文件。
- 插件重载或进程重启后，内存中的 ID 和配额记录失效。旧文件若仍存在，可按通知路径用 DSH 原有工具限量查看。跨进程启动清理由 DSH 的 `spill-local.cleanupPeriodDays` 管理，默认 30 天。插件不修改共享后端配置。24 小时和 1 GiB 都不构成跨进程保证。
- 需要提供本地绝对文件路径的 DSH 存储后端。文件可能包含敏感信息。回读时会在内存中读取并校验整个文件，返回给模型的部分受预算限制。
- 只覆盖当前钩子实际收到的文本，不恢复上游已经截断的内容。图片、额外上下文、其他策略替换的程序值及 PTC 内部程序消费的原始值不受此文本预算限制。DSH 自身的转存策略仍可独立生效。

## 验证

在本仓库运行 `npm test`。集成检查需要已构建的 DSH 源码树，默认位于同级的 `../dsh`。也可显式传路径。脚本按该检出里每个包的 `package.json` 解析模块，而不是靠某一个包的 `node_modules`：0.3.0 起没有单个包依赖全部被挂载的模块。

```powershell
npm run test:dsh -- D:/Github/dsh
npm run test:pwsh -- D:/Github/dsh
```

第一项通过 DSH 的测试装置挂载真实工具注册表，检查受控工具的调用次数、结果和卸载。第二项通过 DSH 启动真实 pwsh，同时加载 DSH 的转存后端、转存策略和 token 计量服务，核对多行、长行、完整文件、失败状态及回读。两项都无需模型密钥。
