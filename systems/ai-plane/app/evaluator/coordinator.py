import asyncio
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import UUID

from app.evaluator.executor import EvaluationExecutor
from app.evaluator.optimizer import run_improvement
from app.evaluator.state import EvaluationSession
from app.evaluator.workspace import TemporaryWorkspace
from app.evaluator.events import EventRing


class EvaluationCoordinator:
    def __init__(
        self,
        working_dir: Path,
        active_session_limit: int = 1,
        idle_timeout: float = 1800.0,
        absolute_timeout: float = 28800.0,
        platform: Any | None = None,
        sandbox_runner: Any | None = None,
        ollama_client: Any | None = None,
        lease_coordinator: Any | None = None,
    ) -> None:
        self._working_dir = working_dir
        self._active_session_limit = active_session_limit
        self._idle_timeout = idle_timeout
        self._absolute_timeout = absolute_timeout
        self._sessions: dict[UUID, EvaluationSession] = {}
        self._workspaces: dict[UUID, TemporaryWorkspace] = {}
        self._event_rings: dict[UUID, EventRing] = {}
        self._watchdog_tasks: dict[UUID, asyncio.Task] = {}
        self._lock = asyncio.Lock()
        self._platform = platform
        self._sandbox_runner = sandbox_runner
        self._ollama_client = ollama_client
        self._lease_coordinator = lease_coordinator

    async def create(self, session_id: UUID, params: dict) -> EvaluationSession:
        async with self._lock:
            if len(self._sessions) >= self._active_session_limit:
                raise ValueError("EVALUATION_CAPACITY_FULL")
            if session_id in self._sessions:
                raise ValueError("SESSION_ALREADY_EXISTS")

            session = EvaluationSession(
                session_id=session_id,
                state="created",
            )
            workspace = TemporaryWorkspace(self._working_dir, session_id)
            ring = EventRing()

            self._sessions[session_id] = session
            self._workspaces[session_id] = workspace
            self._event_rings[session_id] = ring
            self._watchdog_tasks[session_id] = asyncio.create_task(
                self._watchdog_loop(session_id)
            )
            return session

    async def command(self, session_id: UUID, command: dict) -> list:
        session = self._sessions.get(session_id)
        if session is None:
            raise ValueError("SESSION_NOT_FOUND")

        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        effects = session.apply(command, now)

        ring = self._event_rings.get(session_id)
        if ring:
            for effect in effects:
                await ring.publish({
                    "type": "session_state",
                    "sessionId": str(session_id),
                    "occurredAt": now.isoformat(),
                    "state": session.state,
                })

        if command.get("intent") == "run_benchmark" and self._platform and self._sandbox_runner:
            await self._execute_benchmark(session_id, session, ring, now)

        if command.get("intent") == "generate_eval_set" and self._ollama_client and self._lease_coordinator:
            await self._generate_eval_set(session_id, session, ring, now)

        if command.get("intent") == "optimize_description" and self._platform and self._sandbox_runner:
            await self._optimize_description(session_id, session, command, ring, now)

        if command.get("intent") == "run_improvement" and self._ollama_client and self._lease_coordinator:
            await self._run_improvement(session_id, session, ring, now)

        return effects

    async def _execute_benchmark(self, session_id: UUID, session: EvaluationSession, ring: EventRing | None, now) -> None:
        executor = EvaluationExecutor(self._platform, self._sandbox_runner)
        manifest = session.best_manifest
        configuration = {
            "kind": manifest.get("kind", "without_skill") if manifest else "without_skill",
            "manifest": manifest,
        }
        artifacts = []
        run_ids = list(session.active_runs.keys())

        for run_id in run_ids:
            run = session.active_runs.get(run_id)
            if run is None:
                continue
            case_id_str = str(run.case_id)

            case = None
            if session.approved_eval_set:
                for c in session.approved_eval_set:
                    if str(c.get("id", "")) == case_id_str:
                        case = c
                        break
            case = case or {"id": case_id_str, "prompt": "", "assertions": [], "inputIds": [], "name": "", "expectedOutput": ""}

            try:
                artifact = await executor.run_case(
                    configuration=configuration,
                    case=case,
                    repetition=run.repetition,
                )
                artifacts.append(artifact)
                run.status = "completed"
            except Exception as exc:
                artifacts.append({
                    "output": "",
                    "toolNames": [],
                    "scriptCalls": 0,
                    "selectedSkillId": None,
                    "error": str(exc),
                })
                run.status = "failed"

            if ring:
                await ring.publish({
                    "type": "run_completed",
                    "sessionId": str(session_id),
                    "occurredAt": now.isoformat(),
                    "metrics": {
                        "durationMs": 0,
                        "promptTokens": 0,
                        "completionTokens": 0,
                        "toolCalls": 0,
                        "errors": 1 if run.status == "failed" else 0,
                    },
                })

        if ring:
            await ring.publish({
                "type": "benchmark_ready",
                "sessionId": str(session_id),
                "occurredAt": now.isoformat(),
                "artifacts": artifacts,
            })

    async def _generate_eval_set(self, session_id: UUID, session: EvaluationSession, ring: EventRing | None, now) -> None:
        from app.evaluator.roles import RoleModel

        model = RoleModel(self._ollama_client, self._lease_coordinator)
        manifest = session.best_manifest or {}
        cases = await model.generate_eval_set(manifest)
        if ring:
            await ring.publish({
                "type": "eval_set_proposed",
                "sessionId": str(session_id),
                "occurredAt": now.isoformat(),
                "cases": cases,
            })

    async def _optimize_description(
        self,
        session_id: UUID,
        session: EvaluationSession,
        command: dict,
        ring: EventRing | None,
        now: datetime,
    ) -> None:
        from app.evaluator.executor import EvaluationExecutor
        from app.evaluator.roles import RoleModel
        from app.evaluator.triggers import optimize_trigger_description

        executor = EvaluationExecutor(self._platform, self._sandbox_runner)
        model = RoleModel(self._ollama_client, self._lease_coordinator)
        manifest = session.best_manifest or {}
        trigger_cases = session.approved_trigger_cases or []
        candidate_id = command.get("candidateId", UUID(int=0))

        result = await optimize_trigger_description(
            manifest,
            trigger_cases,
            candidate_id,
            model,
            executor,
        )

        if ring:
            for iteration in result.get("iterations", []):
                await ring.publish({
                    "type": "optimization_progress",
                    "sessionId": str(session_id),
                    "occurredAt": now.isoformat(),
                    "iteration": iteration["iteration"],
                    "score": iteration.get("test_score"),
                })

        selected = result.get("selected")
        if selected and selected.get("description"):
            import copy
            import re

            updated_manifest = copy.deepcopy(manifest)
            skill_md = updated_manifest.get("SKILL.md", "")
            updated_skill_md = re.sub(
                r"^description:.*$",
                f"description: {selected['description']}",
                skill_md,
                count=1,
                flags=re.MULTILINE,
            )
            if updated_skill_md == skill_md:
                updated_skill_md = (
                    f"---\ndescription: {selected['description']}\n---\n{skill_md}"
                )
            updated_manifest["SKILL.md"] = updated_skill_md
            session.best_manifest = updated_manifest

    async def _run_improvement(self, session_id: UUID, session: EvaluationSession, ring: EventRing | None, now) -> None:
        from app.evaluator.benchmark import run_benchmark
        from app.evaluator.roles import RoleModel

        eval_set = session.approved_eval_set or []
        source_manifest = session.best_manifest or {}
        role_model = RoleModel(self._ollama_client, self._lease_coordinator)

        async def benchmark_runner(eval_set, configs, repetitions):
            executor = EvaluationExecutor(self._platform, self._sandbox_runner)
            return await run_benchmark(eval_set, executor, configs, repetitions)

        result = await run_improvement(
            source_manifest=source_manifest,
            eval_set=eval_set,
            role_model=role_model,
            benchmark_runner=benchmark_runner,
        )

        if ring:
            rounds = result.get("rounds", [])
            last_round = rounds[-1] if rounds else {}
            candidates = last_round.get("candidates", [])
            top_score = candidates[0].get("assertion_pass_rate") if candidates else None
            await ring.publish({
                "type": "optimization_progress",
                "sessionId": str(session_id),
                "occurredAt": now.isoformat(),
                "iteration": len(rounds),
                "score": top_score,
            })

    async def resolve_confirmation(self, session_id: UUID, confirmation_id: UUID, accepted: bool) -> dict | None:
        session = self._sessions.get(session_id)
        if session is None:
            return None
        if session.state != "waiting_confirmation":
            return None
        pending = session.pending_confirmation
        if pending is None or pending.get("confirmationId") != str(confirmation_id):
            return None
        session.pending_confirmation = None
        session.state = "running"
        ring = self._event_rings.get(session_id)
        if ring:
            from datetime import datetime, timezone
            await ring.publish({
                "type": "session_state",
                "sessionId": str(session_id),
                "occurredAt": datetime.now(timezone.utc).isoformat(),
                "state": "running",
            })
        return {"accepted": accepted}

    async def cancel(self, session_id: UUID) -> None:
        session = self._sessions.get(session_id)
        if session and session.state not in ("cancelled", "completed", "failed", "expired"):
            await self.command(session_id, {"intent": "cancel"})
            session.finish_cancellation()

    async def cleanup(self, session_id: UUID) -> None:
        task = self._watchdog_tasks.pop(session_id, None)
        if task:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass

        self._sessions.pop(session_id, None)
        self._event_rings.pop(session_id, None)
        workspace = self._workspaces.pop(session_id, None)
        if workspace:
            workspace.cleanup()

    def workspace_path(self, session_id: UUID) -> Path:
        return self._working_dir / str(session_id)

    async def _watchdog_loop(self, session_id: UUID) -> None:
        from datetime import datetime, timezone
        try:
            while session_id in self._sessions:
                await asyncio.sleep(30)
                session = self._sessions.get(session_id)
                if session is None:
                    break
                now = datetime.now(timezone.utc)
                if session.state in ("cancelled", "completed", "failed", "expired"):
                    break
        except asyncio.CancelledError:
            pass

    async def startup_cleanup(self) -> None:
        for child in self._working_dir.iterdir():
            if child.is_dir():
                try:
                    UUID(child.name)
                    shutil.rmtree(child, ignore_errors=True)
                except ValueError:
                    pass
