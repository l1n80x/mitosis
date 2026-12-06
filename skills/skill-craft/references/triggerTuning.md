# Trigger Optimization

Quantitative trigger-rate evaluation and description optimization for discovery routing.
Run trigger optimization **only after explicit user authorization** of model/token cost
and when real prompts or crowded sibling skills require quantitative routing checks
(never on a brand-new draft before basic capability works). Invoke bundled scripts via
`python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(substituting `<skill-root>` for `${CLAUDE_PLUGIN_ROOT}/skills/skill-craft` when
`CLAUDE_PLUGIN_ROOT` is unset).

## 1. Evaluation query design

Draft a realistic trigger eval set (`20` queries):

- **Positive triggers**: `~10` `should_trigger: true` queries covering casual,
  bilingual, and implicit phrasings plus edge cases.
- **Negative near-misses**: `~10` `should_trigger: false` **near-misses** sharing
  domain keywords but belonging to another skill or plain conversation.
- **Interactive query review**: review and refine queries via `assets/eval_review.html`
  (substituting `__EVAL_DATA_PLACEHOLDER__`, `__SKILL_NAME_PLACEHOLDER__`, and
  `__SKILL_DESCRIPTION_PLACEHOLDER__`).

## 2. Single-pass trigger evaluation

Measure trigger rates against the eval set with `run_eval.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/run_eval.py" \
  --eval-set <trigger-eval.json> --skill-path <skill-dir> \
  [--description "<override>"] [--num-workers 4] [--timeout 45] \
  [--runs-per-query 3] [--trigger-threshold 0.5] [--model <model-id>] [--verbose]
```

## 3. Stratified optimization loop

Run the train/holdout description optimization loop with `run_loop.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/run_loop.py" \
  --eval-set <trigger-eval.json> --skill-path <skill-dir> --model <model-id> \
  [--max-iterations 5] [--runs-per-query 3] [--trigger-threshold 0.5] \
  [--holdout 0.4] [--num-workers 4] [--timeout 45] \
  [--report auto|none|<path.html>] [--results-dir <dir>] [--verbose]
```

- **Stratified holdout split**: `run_loop.py` (`split_eval_set`) splits `60%` train and
  `40%` holdout test stratified by `should_trigger` (`--holdout 0.4`) and selects the
  winning description by **test** score so descriptions generalize instead of memorizing
  training keywords (`< 1024` chars enforced).
- **Harness fault guards**: `run_loop.py` distinguishes `infra_error` (CLI/auth/model
  failure), `degenerate_harness` (all queries return `0%` triggers due to broken
  discovery wiring), and `measurement_incomplete` (timeouts/partial runs) so harness
  faults never drive blind description edits.
- **Exit codes**: `0` = loop completed (inspect `exit_reason` and `best_description` in
  JSON output; incomplete or harness-fault iterations are excluded from candidate
  selection), `1` = missing `SKILL.md` at `--skill-path`, `2` = invalid CLI arguments.

## 4. Single-step description revision

Propose one description revision from an existing `run_eval.py` JSON output with
`improve_description.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/improve_description.py" \
  --eval-results <eval-results.json> --skill-path <skill-dir> --model <model-id> [--history <hist.json>]
```

## 5. Standalone HTML report

Render a standalone HTML report from saved loop JSON with `generate_report.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/generate_report.py" \
  <results.json> [-o <report.html>] [--skill-name <name>]
```
