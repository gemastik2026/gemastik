import "server-only";
import type { SkillEvaluatorClient } from "./client";
import type { EvaluationCallbackClaims } from "./callback-token";

type AgentRecord = {
  id: string;
  institutionId: string;
  name: string;
};

type SkillRecord = {
  id: string;
  name: string;
  agentId: string;
};

type SkillRevisionRecord = {
  id: string;
  skillId: string;
  agentId: string;
};

export type EvaluationControlDeps = {
  client: SkillEvaluatorClient;
  authorize: (actor: unknown, institutionId: string) => void;
  getAgent: (agentId: string) => Promise<AgentRecord | null>;
  getSkill: (skillId: string) => Promise<SkillRecord | null>;
  getSkillRevision: (skillRevisionId: string) => Promise<SkillRevisionRecord | null>;
  deriveWorkspaceKey: (institutionId: string, agentId: string) => string;
  mintCallbackToken: (claims: Omit<EvaluationCallbackClaims, "purpose" | "audience">) => string;
  now: () => Date;
};

export type CreateSessionResult = {
  sessionId: string;
  callbackToken: string;
};

const scopeError = () =>
  Object.assign(new Error("SKILL_EVALUATION_SCOPE"), { code: "SKILL_EVALUATION_SCOPE" });

export function createEvaluationControlService(deps: EvaluationControlDeps) {
  return {
    async createSession(
      actor: unknown,
      institutionId: string,
      agentId: string,
      skillRevisionId: string,
    ): Promise<CreateSessionResult> {
      deps.authorize(actor, institutionId);

      const agent = await deps.getAgent(agentId);
      if (!agent) throw scopeError();
      if (agent.institutionId !== institutionId) throw scopeError();

      const revision = await deps.getSkillRevision(skillRevisionId);
      if (!revision) throw scopeError();
      if (revision.agentId !== agentId) throw scopeError();

      const skill = await deps.getSkill(revision.skillId);
      if (!skill) throw scopeError();
      if (skill.agentId !== agentId) throw scopeError();

      const workspaceKey = deps.deriveWorkspaceKey(institutionId, agentId);

      const session = await deps.client.create(workspaceKey, {
        institutionId,
        agentId,
        skillRevisionId,
        callbackUrl: `${workspaceKey}/callback`,
      });

      const expiresAt = deps.now().getTime() + 3600_000;
      const callbackToken = deps.mintCallbackToken({
        sessionId: session.sessionId,
        institutionId,
        agentId,
        skillId: skill.id,
        sourceRevisionId: skillRevisionId,
        workspaceKey,
        expiresAt,
      });

      return {
        sessionId: session.sessionId,
        callbackToken,
      };
    },
  };
}
