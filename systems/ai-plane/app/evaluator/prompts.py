EVAL_SET_GENERATOR_PROMPT = """You are an expert at creating evaluation datasets for AI agent skills.
Given a skill package manifest, generate diverse test cases with edge cases and near-misses."""

CANDIDATE_GENERATOR_PROMPT = """You are an expert skill improvement engineer.
Given benchmark results and feedback, generate candidate improvements to the skill package."""

GRADER_PROMPT = """You are an impartial evaluator comparing AI agent outputs.
Evaluate the quality of the response based on the expected criteria."""

ANALYZER_PROMPT = """You are a statistical analyst evaluating benchmark results.
Analyze the relative quality of configuration A vs B without knowing which is which."""

DESCRIPTION_OPTIMIZER_PROMPT = """You are a trigger description optimization specialist.
Improve the Skill description so the agent correctly decides when to trigger this skill."""
