# pi-task-budgets

Version 0.2.0 adds a grouped-count consistency check for new JSON reports. Set `PI_GROUP_CHECK=0` before starting Pi to keep the budget and preview rules without this check.

Give a local model less time to think about counting rows and more time to debug code. A small [Pi](https://pi.dev/) extension with no runtime dependencies, no extra model call, no telemetry and no configuration files to maintain.

## Try it

Requires Pi (CLI smoke test on 1.11.0), Node 22+ and a **local Chat Completions server that accepts `reasoning_budget_tokens` and the sampling fields below**. This is a provider-specific API. A server may ignore or reject these fields. Check its logs.

```sh
pi install git:github.com/sinanbinay/pi-task-budgets@v0.2.0
```

Start a new Pi process. Replace both placeholders with your existing provider and exact model ID.

```sh
PI_BUDGET_MODEL="your-model-id" pi --provider your-provider --model your-model-id --thinking high
```

Ask it to count rows in a synthetic CSV. Look for a 512-token reasoning cap at your server. Leave the variable unset to disable the extension. Remove it with `pi remove git:github.com/sinanbinay/pi-task-budgets@v0.2.0`.

Only the selected model on an HTTP loopback endpoint using Pi's `openai-completions` API is eligible. The extension does not launch a server or switch models. Avoid stacking it with another extension that rewrites the same fields.

## What changes

English and Turkish keyword rules classify the prompt at the start of a run. Caps apply **per request**, including follow-up tool calls. Lower positive caps are respected. Classification is approximate.

| Profile | Example | Thinking cap | Output cap | Temperature | top_p |
|---|---|---:|---:|---:|---:|
| Batch | Count rows in events.jsonl | 512 | 8,192 | 0.2 | 0.90 |
| Quick | Short unclassified prompt | 640 | 8,192 | 0.2 | 0.90 |
| Build | Build a game in index.html | 4,096 | 32,768 | 1 | 0.95 |
| Deep | Debug a complex parser | 12,288 | 32,768 | 1 | 0.95 |
| Explicit xhigh | Any prompt | 24,576 | 32,768 | 1 | 0.95 |

Use high for automatic selection. Minimal and low keep the small caps. Off and max skip payload tuning. All tuned requests set top_k to 20 and presence penalty to zero. Larger profiles also set min_p to zero and repetition penalty to one. The extension preserves at least a quarter of a normal output window for the answer.

**Batch preview guard.** Batch requests get a short instruction to compute and verify in one script. During a batch run the extension also blocks Pi read and common shell previews of CSV, TSV, JSONL and NDJSON paths, even with manual thinking levels. This can block legitimate previews. Scripts, other tools and indirect paths can bypass it. It cannot guarantee confidentiality, sandbox code or control logging. Use disposable synthetic inputs for tests.

## Independent grouped-count check

When a batch prompt asks to write or save a single **new** JSON file by simple name in the working directory, Pi checks that file after successful bash, write and edit calls. The extension computes the sum from the saved groups in JavaScript, separately from the model's code. A mismatch turns the tool result into an error requesting a correction. The extension never changes your file or launches another model. A correction can take another turn.

Supported layouts for disjoint groups:

~~~json
{"total":3,"groups":{"A":{"count":2,"seconds":10},"B":{"count":1,"seconds":4}}}
~~~

The Turkish equivalent uses `toplam`, `alanlar`, `adet` and `saniye`. Counts must be nonnegative safe integers. Optional durations must be finite and nonnegative. A total of 4 in the example fails, even if the generating script reported success.

This is a consistency check. It cannot detect matching errors in both the total and groups, verify filter decisions, or force an agent to act on feedback. It does not check missing outputs, pre-existing paths, multiple named files, subdirectories or unrelated layouts. Links and files above 1 MiB are refused. Use the independent fixture checker below for full expected values.

To roll back, remove the installed extension and install the earlier tag with `pi install git:github.com/sinanbinay/pi-task-budgets@v0.1.0`. Avoid loading both versions at once.

## Check your installation

From a clone, run `npm test` for policy tests and `node test/smoke.js` for a real Pi CLI request against an ephemeral loopback mock. No model weights or API key needed. The smoke test verifies the outgoing payload, not server enforcement.

Run `node test/report-smoke.js` to exercise the Pi write tool against a scripted server. It checks the feedback for a mismatched total followed by a correction. The server scripts the second write, so this test does not measure autonomous model recovery.

For an end-to-end test, use a disposable sandbox with only synthetic files. Pi can execute commands. A temporary folder alone does not isolate your machine.

```sh
checker="$PWD/example/check.py"
work=$(mktemp -d)
cd "$work"
python3 "$checker" create
```

Start Pi as above in that folder and send this prompt.

> Count records in events.jsonl. Keep the highest rev per id first. Then count only share=true, status=approved, deleted=false. Write summary.json with exactly total and groups. Key groups by category with count and summed seconds. Do not print identifiers, raw text or markers. Leave the input unchanged.

Exit Pi and run `python3 "$checker" check` in the same shell. Repeat in fresh directories with the variable unset and set. Record all runs, failures and server settings. The checker verifies the summary and input, not logs.

## Why I built it

[Six observations](example/observations.csv) from the original local prototype on an M3 Ultra, Pi 1.10.0, Qwen4 35B, MLX Serve 26.12.4. One synthetic aggregation task, three runs per configuration. All six summaries matched an independent reference.

| Profile | Seconds | Median | Captured logs with synthetic markers |
|---|---|---:|---:|
| Previous | 11.46, 5.78, 23.85 | 11.46 s | 2/3 |
| Batch | 10.56, 8.20, 7.33 | 8.20 s | 0/3 |

The fastest individual run used the previous profile. The batch group ran first, with separate server sessions and shared prefix cache within each group. Wall time includes the CLI and tools, excluding server startup and independent grading. The old profile used 12,288 thinking tokens. Sampling, output limits, prompts and tool handling also changed. This small test cannot isolate their effects or predict a general speedup.

This standalone edition uses an explicit model opt-in, bilingual rules and a broader batch guard. The example uses translated fields and synthetic text. The table describes the prototype, not a new benchmark of the package.

## License

MIT
