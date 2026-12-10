# MaxAEO AI Visibility Check

Check if ChatGPT, Perplexity, Gemini and Google AI Mode mention your brand, from a GitHub workflow.

[中文说明](README.zh-CN.md)

You give it your brand name, a few questions your customers ask, and a list of AI platforms. It asks every question on every platform through the [MaxAEO Developer API](https://maxaeo.ai/developers/?utm_source=github-action&utm_medium=marketplace&utm_campaign=ai-visibility-check), waits for the answers, and reports for each question and platform:

- whether the answer mentions your brand (case-insensitive, aliases supported)
- your position among the brands in that answer (order of first mention, when you list competitors)
- whether your domain is among the cited sources
- which competitors are mentioned
- a share link to the original answer

The report goes to the job summary. A JSON file with every answer and source is written too. It can also open or update one GitHub issue, and fail the job when the mention rate drops below a threshold.

## Quick start

1. Get an API key at [maxaeo.ai/developers](https://maxaeo.ai/developers/?utm_source=github-action&utm_medium=marketplace&utm_campaign=ai-visibility-check). New accounts get 100 free credits.
2. In your repository, add the key as a secret named `MAXAEO_API_KEY` (Settings > Secrets and variables > Actions).
3. Add `.github/workflows/ai-visibility.yml`:

```yaml
name: AI visibility check
on:
  schedule:
    - cron: '0 8 * * 1' # every Monday 08:00 UTC
  workflow_dispatch:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: maxaeo/ai-visibility-check@v1
        with:
          api-key: ${{ secrets.MAXAEO_API_KEY }}
          brand: Acme
          domain: acme.com
          questions: |
            What is the best CRM for a small team?
```

Run it once from the Actions tab (Run workflow) and open the run to see the summary. This example uses 1 question on 4 platforms, so it costs up to 12 credits.

A fuller example with competitors, an issue and an artifact upload is in [examples/weekly.yml](examples/weekly.yml).

## What it costs

- Each question on each platform is one task. A standard (P2) task costs 3 credits on most platforms, 5 on `claude` and `copilot`. The action reads current prices from the API.
- Only successful tasks are charged. Failed, canceled and timed out tasks cost nothing.
- Before submitting, the action prints the estimate (questions x platforms x price) in the log. If it is above `max-credits` (default 60), the action stops and submits nothing.
- New accounts get 100 free credits. That is about 33 standard tasks, for example 2 questions on 4 platforms for 4 weekly runs.
- If the account runs out of credits mid-run, the action stops submitting, reports what it already has, and fails with a link to top up.

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `api-key` | yes | | MaxAEO Developer API key (starts with `gdev_`). Use a secret. |
| `brand` | yes | | Your brand name. |
| `brand-aliases` | no | | Other spellings, comma or newline separated. |
| `domain` | no | | Your domain, for example `acme.com`. Subdomains also match. Comma separated for several. |
| `competitors` | no | | Competitor names, comma or newline separated. Add aliases with `\|`, for example `Initech\|Initech Software`. |
| `questions` | one of these two | | Questions, one per line. Lines starting with `#` are ignored. |
| `questions-file` | one of these two | | File with one question per line (`.txt`), or a JSON array of strings (`.json`). Relative to the workspace, so add `actions/checkout` first. |
| `platforms` | no | `chatgpt,perplexity,gemini,google-ai-mode` | Platform ids, comma separated. See below. |
| `max-credits` | no | `60` | Stop before submitting if the estimate is above this. |
| `timeout-minutes` | no | `20` | How long to wait for answers. Unfinished tasks are reported as timed out. |
| `fail-below` | no | | Fail the job if the mention rate (percent) is below this number. |
| `create-issue` | no | `false` | Open or update one issue with the report. Needs `permissions: issues: write`. |
| `issue-title` | no | `AI visibility report: <brand>` | Issue title. |
| `github-token` | no | `${{ github.token }}` | Token used for the issue. |
| `results-file` | no | `ai-visibility-results.json` | Where to write the JSON results. |
| `base-url` | no | `https://maxaeo.ai/geoapi/geodata/developer` | API base URL. If your account is on maxaeo.cn, use `https://maxaeo.cn/geoapi/geodata/developer`. |

## Outputs

| Output | Description |
| --- | --- |
| `mention-rate` | Percent of received answers that mention the brand, for example `42.9`. Empty if no answers came back. |
| `results-file` | Absolute path of the JSON results file. |

Use them in later steps, for example `${{ steps.aivc.outputs.mention-rate }}` when the step has `id: aivc`.

## Platforms

| Id | Engine | Credits per task (P2) |
| --- | --- | --- |
| `chatgpt` | ChatGPT | 3 |
| `perplexity` | Perplexity | 3 |
| `gemini` | Gemini | 3 |
| `google-ai-mode` | Google AI Mode | 3 |
| `google-ai-overview` | Google AI Overview | 3 |
| `claude` | Claude | 5 |
| `copilot` | Microsoft Copilot | 5 |
| `grok` | Grok | 3 |

Prices and availability can change. The action uses the live list from the API, skips platforms under maintenance with a warning, and stops on unknown ids.

Some platforms take longer than others to answer. If you see timed out rows, raise `timeout-minutes`. A timed out task can still finish later; the report shows its task id.

## How the report is built

- **Mention rate** = answers that mention the brand / answers received. Failed and timed out tasks are left out.
- **Mentioned** matches the brand and aliases anywhere in the answer, ignoring case. Latin names must be whole words, so `Acme` does not match `Acmeville`.
- **Position** is the order in which your brand first appears among your brand and the competitors you listed. `2 of 3` means one listed competitor came first and three of the listed brands were mentioned.
- **Domain cited**: `Yes` when a source on your domain was cited, `In sources, not cited` when the platform found it but did not cite it, `No` otherwise.

The JSON file has the full answer text and the source list for every row.

## Notes

- Tasks are submitted at standard priority (P2), at most about one per 0.6 seconds, with at most 5 running at once. This stays within the default account limits.
- A submit that gets no clear response is checked against the task list before it is retried, so a lost response does not lead to a second charge.
- The API key is masked in logs.
- The action has no runtime dependencies. It runs on Node 24.

## License

MIT
