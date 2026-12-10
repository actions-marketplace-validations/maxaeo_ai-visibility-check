# MaxAEO AI Visibility Check（AI 搜索品牌曝光检测）

在 GitHub 工作流里定期检查：ChatGPT、Perplexity、Gemini、豆包、DeepSeek 等 AI 搜索回答你的用户问题时，有没有提到你的品牌。

[English](README.md)

你提供品牌名、几个用户会问的问题和要查的 AI 平台。它通过 [MaxAEO 开放 API](https://maxaeo.ai/developers/?utm_source=github-action&utm_medium=marketplace&utm_campaign=ai-visibility-check) 把每个问题在每个平台上真实问一遍，等回答出来，然后按「问题 × 平台」列出：

- 回答里有没有提到你的品牌（不区分大小写，支持别名）
- 你在回答提到的品牌里排第几（按首次出现的先后，填了竞品才有）
- 你的域名有没有出现在引用来源里
- 提到了哪些竞品
- 原回答的分享链接

报告写进这次运行的 Summary 页，同时输出一个 JSON 文件，里面有每条回答的全文和来源。还可以自动开一个 GitHub issue 并在之后每次运行时更新它；提及率低于阈值时可以让任务失败。

## 三步用起来

1. 在开发者控制台建一个 API Key：海外账号用 [maxaeo.ai/developers](https://maxaeo.ai/developers/?utm_source=github-action&utm_medium=marketplace&utm_campaign=ai-visibility-check)，国内账号用 [maxaeo.cn/developers](https://maxaeo.cn/developers/?utm_source=github-action&utm_medium=marketplace&utm_campaign=ai-visibility-check)。新账号送 100 点。
2. 在仓库里把 Key 存成 Secret，名字叫 `MAXAEO_API_KEY`（Settings > Secrets and variables > Actions）。
3. 新建 `.github/workflows/ai-visibility.yml`：

```yaml
name: AI visibility check
on:
  schedule:
    - cron: '0 0 * * 1' # 每周一北京时间 08:00
  workflow_dispatch:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: maxaeo/ai-visibility-check@v1
        with:
          api-key: ${{ secrets.MAXAEO_API_KEY }}
          brand: 你的品牌名
          domain: example.com
          questions: |
            小团队用什么 CRM 比较好？
          platforms: doubao,deepseek,yuanbao,qianwen
          # 国内账号加上这一行
          base-url: https://maxaeo.cn/geoapi/geodata/developer
```

在 Actions 页点 Run workflow 手动跑一次，打开这次运行就能看到报告。这个例子是 1 个问题 × 4 个平台，最多花 12 点。

带竞品、issue 和上传结果文件的完整示例见 [examples/weekly.yml](examples/weekly.yml)。

## 费用

- 一个问题在一个平台上问一次是一个任务。标准档（P2）大部分平台 3 点一次，`claude`、`copilot` 5 点，`kimi` 20 点。实际单价运行时从 API 读取。
- 只有成功的任务扣点数，失败、取消、超时的都不扣。
- 提交前会在日志里打印预估（问题数 × 平台 × 单价）。超过 `max-credits`（默认 60）就直接停下，一个都不提交。
- 新账号送 100 点，大约能跑 33 个标准任务，比如 2 个问题 × 4 个平台每周一次，可以跑 4 周。
- 跑到一半点数不够时，会停止提交，把已经拿到的结果照常出报告，然后以失败结束并给出充值链接。

## 输入参数

| 参数 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `api-key` | 是 | | MaxAEO 开放 API Key（`gdev_` 开头），用 Secret 传入 |
| `brand` | 是 | | 品牌名 |
| `brand-aliases` | 否 | | 品牌的其他写法，逗号或换行分隔 |
| `domain` | 否 | | 你的域名，如 `example.com`，子域名也算。多个用逗号分隔 |
| `competitors` | 否 | | 竞品名，逗号或换行分隔。别名用 `\|` 连接，如 `竞品A\|CompetitorA` |
| `questions` | 与下一项二选一 | | 问题，一行一个，`#` 开头的行忽略 |
| `questions-file` | 与上一项二选一 | | 问题文件：`.txt` 一行一个，或 `.json` 字符串数组。路径相对仓库根目录，需要先加 `actions/checkout` |
| `platforms` | 否 | `chatgpt,perplexity,gemini,google-ai-mode` | 平台标识，逗号分隔，见下表 |
| `max-credits` | 否 | `60` | 预估点数超过它就不提交 |
| `timeout-minutes` | 否 | `20` | 最多等多久。没等到的任务记为超时 |
| `fail-below` | 否 | | 提及率（百分比）低于这个数时让任务失败 |
| `create-issue` | 否 | `false` | 开一个 issue 放报告，之后每次运行更新同一个。需要 `permissions: issues: write` |
| `issue-title` | 否 | `AI visibility report: <brand>` | issue 标题 |
| `github-token` | 否 | `${{ github.token }}` | 建 issue 用的 token |
| `results-file` | 否 | `ai-visibility-results.json` | JSON 结果文件写到哪里 |
| `base-url` | 否 | `https://maxaeo.ai/geoapi/geodata/developer` | API 地址。国内账号用 `https://maxaeo.cn/geoapi/geodata/developer` |

## 输出

| 输出 | 说明 |
| --- | --- |
| `mention-rate` | 拿到的回答里提到品牌的百分比，如 `42.9`。一条回答都没拿到时为空 |
| `results-file` | JSON 结果文件的绝对路径 |

后续步骤这样引用：给这一步加 `id: aivc`，然后用 `${{ steps.aivc.outputs.mention-rate }}`。

## 平台

| 标识 | 平台 | 每次点数（P2） |
| --- | --- | --- |
| `doubao` | 豆包 | 3 |
| `deepseek` | DeepSeek | 3 |
| `yuanbao` | 腾讯元宝 | 3 |
| `qianwen` | 通义千问 | 3 |
| `wenxin` | 文心一言 | 3 |
| `zhipu` | 智谱清言 | 3 |
| `xunfei` | 讯飞星火 | 3 |
| `metaso` | 秘塔 AI 搜索 | 3 |
| `xiaohongshu` | 小红书点点 | 3 |
| `kimi` | Kimi | 20 |
| `chatgpt` | ChatGPT | 3 |
| `perplexity` | Perplexity | 3 |
| `gemini` | Gemini | 3 |
| `google-ai-mode` | Google AI Mode | 3 |
| `google-ai-overview` | Google AI Overview | 3 |
| `claude` | Claude | 5 |
| `copilot` | Microsoft Copilot | 5 |
| `grok` | Grok | 3 |

单价和可用状态会变。运行时以 API 返回的列表为准：维护中的平台会跳过并给出警告，写错的平台标识会直接报错。

各平台出回答的快慢不一样。报告里出现超时就把 `timeout-minutes` 调大。超时的任务之后仍可能完成，报告里会给出任务 ID。

## 报告怎么算

- **提及率** = 提到品牌的回答数 / 拿到的回答数。失败和超时的不计入。
- **是否提及**：在回答全文里找品牌名和别名，不区分大小写。英文名要求整词匹配，`Acme` 不会匹配到 `Acmeville`；中文名按包含匹配。
- **排名**：你的品牌和你填的竞品里，按回答中首次出现的先后排。`2 of 3` 表示有一个竞品出现得比你早，填的品牌里共有 3 个被提到。
- **域名被引用**：`Yes` 表示来源里有你域名下的页面且被正文引用；`In sources, not cited` 表示平台搜到了但没引用；否则为 `No`。

JSON 文件里有每一行对应的回答全文和来源列表。

## 说明

- 任务按标准档（P2）提交，约每 0.6 秒最多提交一个，同时进行的不超过 5 个，在账户默认额度之内。
- 提交请求没拿到明确响应时，会先查任务列表确认有没有建成，再决定是否重提，不会因为响应丢失而重复扣点。
- 日志里的 API Key 会被打码。
- 没有运行时依赖，运行在 Node 24 上。

## 许可证

MIT
