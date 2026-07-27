# Agent Skill Evaluation Benchmark and Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generate approved eval sets, run repeated adaptive-baseline benchmarks, blind-grade outputs with evidence and variance analysis, test bounded candidate improvements, and optimize only frontmatter `description` against a held-out trigger set.

**Architecture:** Role-specific `gemma4:31b` adapters accept isolated prompts and strict output schemas. The executor runs production Agent configurations through Platform callbacks, objective checks run deterministically, blind grader/analyzer see fresh bounded artifacts without labels/generator transcript, and the optimizer ranks lexicographically across quality, preference, consistency, errors, time, then tokens.

**Tech Stack:** Python 3.13, asyncio, Pydantic, httpx/Ollama, statistics, existing Skill package validator, Pytest.

## Global Constraints

- Eval set must be explicitly approved before benchmark.
- Default repetitions are `3`, selectable only from `1..5`.
- First comparison is `with_skill` vs `without_skill`; later comparison uses the in-session best manifest.
- Grader has no MCP/sandbox/secret and receives no generator transcript or baseline/candidate label.
- At most `3` candidates per round and `2` rounds per Admin action.
- Ranking cannot declare a winner from one aggregate metric.
- Trigger set has exactly `20` realistic queries, approximately half positive/negative, approved by Admin.
- Trigger split is deterministic `60/40`; each query runs `3` times; only `description` changes; max `5` iterations; held-out test chooses the result.

---

### Task 1: Add isolated structured model roles and eval-set generation

**Files:**
- Create: `systems/ai-plane/app/evaluator/roles.py`
- Create: `systems/ai-plane/app/evaluator/prompts.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_roles.py`
- Modify: `systems/ai-plane/app/evaluator/coordinator.py`

**Interfaces:**
- Consumes: `gemma4:31b`, evaluation model lease, approved source manifest.
- Produces: `RoleModel.generate(role, schema, input)`, `generate_eval_set`, `generate_candidates`, `grade_artifact`, `analyze_benchmark`, and `optimize_description`.

- [ ] **Step 1: Write failing isolation/schema tests**

```python
@pytest.mark.asyncio
async def test_grader_prompt_has_no_labels_generator_transcript_or_tools(fake_ollama):
    model = RoleModel(fake_ollama, fake_leases())
    await model.grade_artifact(GRADE_INPUT)
    sent = fake_ollama.last_request
    assert sent["model"] == "gemma4:31b"
    assert sent["format"] == GradingResult.model_json_schema()
    serialized = json.dumps(sent)
    assert "baseline" not in serialized.lower()
    assert "candidate" not in serialized.lower()
    assert "generator_transcript" not in serialized
    assert "tools" not in sent

@pytest.mark.asyncio
async def test_invalid_structured_output_fails_without_free_text_fallback(fake_ollama):
    fake_ollama.response = {"response": "{\"unexpected\":true}"}
    with pytest.raises(EvaluationError, match="ROLE_OUTPUT_INVALID"):
        await RoleModel(fake_ollama, fake_leases()).generate_eval_set(MANIFEST)
```

- [ ] **Step 2: Implement one system prompt and schema per role**

Keep package/input/output text only in user data delimiters and repeat that it is untrusted. Use:

```python
ROLE_SCHEMAS = {
    "eval_set_generator": ProposedEvalSet,
    "candidate_generator": CandidateBatch,
    "grader": GradingResult,
    "analyzer": BenchmarkAnalysis,
    "description_optimizer": DescriptionProposal,
}
```

Call Ollama with `stream=false`, `think=false` for generators/optimizer/grader, a `gemma4:31b` evaluation lease, `temperature=0.1`, and the Pydantic JSON schema. Parse only `response`, discard `thinking`, cap response at `1 MiB`, and never log request/response. Retry once only for retryable model transport failure, not schema failure.

- [ ] **Step 3: Generate editable eval sets**

`generate_eval_set` returns 3–20 cases, each with a unique temporary UUID, descriptive name, prompt, expected output, optional temporary input IDs, and 1–20 assertions. Require at least one edge case and one near-miss; validate referenced inputs exist and semantic assertions have a concrete rubric in `expected`.

- [ ] **Step 4: Verify and commit**

```bash
cd systems/ai-plane
python -m pytest tests/unit/evaluator/test_roles.py -q
git add systems/ai-plane/app/evaluator/roles.py \
  systems/ai-plane/app/evaluator/prompts.py \
  systems/ai-plane/app/evaluator/coordinator.py \
  systems/ai-plane/tests/unit/evaluator/test_roles.py
git commit -m "feat: generate structured skill eval sets"
```

Expected: PASS; invalid JSON/schema never becomes a candidate/eval set.

---

### Task 2: Implement objective grading, blind AI grading, statistics, and adaptive baselines

**Files:**
- Create: `systems/ai-plane/app/evaluator/grading.py`
- Create: `systems/ai-plane/app/evaluator/benchmark.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_grading.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_benchmark.py`
- Modify: `systems/ai-plane/app/evaluator/executor.py`

**Interfaces:**
- Consumes: approved eval set, `EvaluationExecutor`, grader/analyzer role calls.
- Produces: `evaluate_assertions`, `summarize_metrics`, `select_baseline`, and `run_benchmark`.

- [ ] **Step 1: Write failing deterministic statistics tests**

```python
def test_statistics_and_delta_use_population_standard_deviation():
    summary = summarize([1.0, 2.0, 3.0])
    assert summary == MetricSummary(mean=2.0, minimum=1.0, maximum=3.0, stddev=pytest.approx(0.8164965809))
    assert delta(candidate=summary, baseline=MetricSummary(3, 3, 3, 0)).mean == -1

def test_adaptive_baseline():
    assert select_baseline(best_manifest=None).kind == "without_skill"
    assert select_baseline(best_manifest=MANIFEST).manifest_id == MANIFEST.manifest_id

def test_non_discriminative_and_high_variance_detection():
    report = analyze_cases(FIXED_CASE_RESULTS)
    assert report.non_discriminative_assertion_ids == [ASSERTION_ALWAYS_PASSES]
    assert report.high_variance_case_ids == [CASE_WITH_MIXED_PASS_RESULTS]
```

- [ ] **Step 2: Implement objective assertions**

Evaluate `contains`, `not_contains`, `regex`, `json_path`, `tool_called`, and `tool_not_called` deterministically against output/tool names. `semantic` uses the blind grader. Every result is:

```python
class AssertionGrade(StrictModel):
    assertion_id: UUID
    passed: bool
    evidence: str = Field(min_length=1, max_length=1000)
```

Evidence quotes at most 500 characters of the relevant temporary artifact; it is never logged/persisted. Treat malformed regex/JSON path as eval-set validation errors before execution.

- [ ] **Step 3: Execute balanced repeated configurations**

For every case/repetition, randomize configuration order, use a deterministic seed if the production provider supports it, and otherwise pass `null`. Run at most two independent runs concurrently. A mutation makes that run non-retryable; read/model retry is bounded to two. Candidate failure produces a structured run error without cancelling unrelated runs.

Compute pass rate, mean/min/max/population stddev, duration, prompt/completion tokens, error count, tool usage, and delta. Analyzer input uses opaque labels `A`/`B`; reveal baseline/candidate labels only after grader results are fixed.

- [ ] **Step 4: Publish review-ready events**

Publish per-run progress/completion and one `benchmark_ready` containing configuration summaries, assertion grades/evidence, high-variance cases, non-discriminative assertions, trade-offs, and blind comparison ordering. Move session to `reviewing`; retain all details only in session memory.

- [ ] **Step 5: Verify and commit**

```bash
cd systems/ai-plane
python -m pytest \
  tests/unit/evaluator/test_grading.py \
  tests/unit/evaluator/test_benchmark.py \
  tests/unit/evaluator/test_executor.py -q
git add systems/ai-plane/app/evaluator/grading.py \
  systems/ai-plane/app/evaluator/benchmark.py \
  systems/ai-plane/app/evaluator/executor.py \
  systems/ai-plane/tests/unit/evaluator/test_grading.py \
  systems/ai-plane/tests/unit/evaluator/test_benchmark.py
git commit -m "feat: benchmark skills against adaptive baselines"
```

Expected: PASS with deterministic math and blind-label tests.

---

### Task 3: Generate, validate, test, rank, and stop candidate rounds

**Files:**
- Create: `systems/ai-plane/app/evaluator/optimizer.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_optimizer.py`
- Modify: `systems/ai-plane/app/evaluator/coordinator.py`

**Interfaces:**
- Consumes: source/best manifest, eval set, grades, analysis, Admin feedback, package validator port, benchmark runner.
- Produces: `run_improvement(input) -> ImprovementResult` and `rank_candidates`.

- [ ] **Step 1: Write failing cap/ranking/independence tests**

```python
@pytest.mark.asyncio
async def test_improvement_enforces_three_candidates_and_two_rounds(optimizer):
    result = await optimizer.run_improvement(IMPROVEMENT_INPUT)
    assert len(result.rounds) <= 2
    assert all(len(round.candidates) <= 3 for round in result.rounds)

def test_ranking_is_lexicographic_not_single_metric():
    faster_but_worse = candidate(quality=0.70, preference=0.3, stddev=0.01, duration=1)
    slower_but_better = candidate(quality=0.90, preference=0.8, stddev=0.10, duration=9)
    assert rank_candidates([faster_but_worse, slower_but_better])[0] == slower_but_better

@pytest.mark.asyncio
async def test_invalid_candidate_does_not_cancel_sibling(optimizer):
    result = await optimizer.run_round([INVALID_PATCH, VALID_PATCH])
    assert result.candidates[0].status == "invalid"
    assert result.candidates[1].status == "tested"
```

- [ ] **Step 2: Apply structured patches only in private candidate directories**

Candidate output is:

```python
class CandidatePatch(StrictModel):
    candidate_id: UUID
    rationale: str = Field(min_length=1, max_length=2000)
    operations: list[PatchOperation] = Field(min_length=1, max_length=100)

class PatchOperation(StrictModel):
    op: Literal["create", "update", "delete"]
    path: str
    content: str | None
```

Apply with no symlink traversal, reject delete/update mismatch and duplicate operations, validate with the same package policy via a Platform validation port, and calculate root checksum. Candidate paths live under `session/candidates/{candidate_id}` only.

- [ ] **Step 3: Implement bounded rounds and stop conditions**

Generate/test up to three candidates in a round and use the current best as the next-round base. Stop after two rounds or earlier when all candidates are invalid, none improves both the assertion/human-quality tuple meaningfully, or cancellation occurs.

Rank using this exact tuple, descending except noted:

```python
(
    assertion_pass_rate,
    human_preference_rate,
    -pass_rate_stddev,
    -error_count,
    -duration_mean_ms,
    -total_tokens_mean,
)
```

A winner must not regress any Admin-designated critical assertion and must have either higher assertion pass rate, higher human preference, or equal quality with lower variance/errors. Publish every valid candidate with patch/rationale/comparison; never auto-promote.

- [ ] **Step 4: Verify and commit**

```bash
cd systems/ai-plane && python -m pytest tests/unit/evaluator/test_optimizer.py -q
git add systems/ai-plane/app/evaluator/optimizer.py \
  systems/ai-plane/app/evaluator/coordinator.py \
  systems/ai-plane/tests/unit/evaluator/test_optimizer.py
git commit -m "feat: test bounded skill improvement candidates"
```

Expected: PASS; one invalid candidate does not abort siblings and two-round cap is proven.

---

### Task 4: Optimize description on deterministic held-out trigger tests

**Files:**
- Create: `systems/ai-plane/app/evaluator/triggers.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_triggers.py`
- Modify: `systems/ai-plane/app/evaluator/coordinator.py`

**Interfaces:**
- Consumes: production Agent trigger-decision callback, source candidate manifest, role model.
- Produces: `deterministic_trigger_split`, `score_trigger_set`, and `optimize_trigger_description`.

- [ ] **Step 1: Write failing split/mutation/selection tests**

```python
def test_split_is_stable_and_sixty_forty():
    first = deterministic_trigger_split(TRIGGER_CASES, SESSION_ID)
    second = deterministic_trigger_split(list(reversed(TRIGGER_CASES)), SESSION_ID)
    assert first == second
    assert len(first.train) == 12
    assert len(first.test) == 8

@pytest.mark.asyncio
async def test_optimizer_changes_only_description_and_uses_held_out_winner(optimizer):
    result = await optimizer.optimize(MANIFEST, TRIGGER_CASES)
    assert len(result.iterations) <= 5
    assert result.selected.test_score == max(item.test_score for item in result.iterations)
    for path, before in MANIFEST.files.items():
        if path != "SKILL.md":
            assert result.manifest.files[path] == before
    before_doc = parse_skill_markdown(MANIFEST.files["SKILL.md"])
    after_doc = parse_skill_markdown(result.manifest.files["SKILL.md"])
    assert after_doc.body == before_doc.body
    assert {**after_doc.frontmatter, "description": before_doc.frontmatter["description"]} == before_doc.frontmatter
```

- [ ] **Step 2: Generate and approve exactly 20 trigger cases**

The role proposes exactly 20 unique queries with labels `should_trigger` or `should_not_trigger`; accept positive count `9..11` and require every negative to be a realistic near-miss. Coordinator refuses optimization before explicit approval.

- [ ] **Step 3: Implement deterministic evaluation and description-only patches**

Sort cases by UUID, compute `sha256(f"{session_id}:{case_id}")`, sort by digest, take first 12 train and last 8 test. Run every query three times through the production Agent evaluation turn and treat `EvaluationArtifact.selected_skill_id == evaluated_skill_id` as triggered. A positive query passes when its trigger rate is at least `0.5`; a negative query passes when its trigger rate is below `0.5`. Score query-level accuracy plus run consistency:

```python
score = passed_queries / len(cases)
consistency = sum(max(triggered, 3 - triggered) / 3 for triggered in counts) / len(cases)
```

For at most five iterations, give optimizer train failures and current description only. Apply with `parseSkillMarkdown`-compatible YAML semantics, enforce the existing `skillDescriptionSchema` maximum of `1,000` characters, validate every other frontmatter field/body/file checksum is unchanged, evaluate train then held-out test, and select highest `(test_score, test_consistency, train_score, -description_length)`. Do not tune on test failures.

- [ ] **Step 4: Publish diff and verify**

Publish before/after description, train/test score per iteration, selected diff, and a pending merge choice. Merge into the candidate manifest only after the Admin selects it.

```bash
cd systems/ai-plane
python -m pytest tests/unit/evaluator/test_triggers.py -q
git add systems/ai-plane/app/evaluator/triggers.py \
  systems/ai-plane/app/evaluator/coordinator.py \
  systems/ai-plane/tests/unit/evaluator/test_triggers.py
git commit -m "feat: optimize skill trigger descriptions"
```

Expected: PASS; held-out data determines selection and no non-description byte changes.
