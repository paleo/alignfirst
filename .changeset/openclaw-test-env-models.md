---
"@alignfirst/openclaw-test": minor
---

Breaking: the harness requires two variables. `OPENCLAW_TEST_JUDGE_MODEL` selects the judge, which no longer defaults to a model; `run` checks it, the judge effort, prices and API key before starting any stack. `OPENCLAW_DEFAULT_TEST_MODEL` sets the main agent model of `env up`, which fails before building images when it is unset. The judge effort comes from the optional `OPENCLAW_TEST_JUDGE_EFFORT`, and the judge prices from `OPENCLAW_TEST_JUDGE_INPUT_USD_PER_MTOK` and `OPENCLAW_TEST_JUDGE_OUTPUT_USD_PER_MTOK`; without both prices, reports show the judge cost as unknown. The runner also drops a provider whose model ID resolves empty. Configuration errors print without a stack trace.
