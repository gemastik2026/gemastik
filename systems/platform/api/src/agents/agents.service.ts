import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../common/errors";
import { GLOBAL_AGENT_ID } from "./global-agent";

@Injectable()
export class AgentsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async getAgent(institutionId: string) {
    const rows = await this.dataSource.query(
      `select id, institution_id, name, description, instructions,
              fallback_message, lock_version, created_at, updated_at
         from public.agents
        where id = $1
        limit 1`,
      [GLOBAL_AGENT_ID],
    );
    const agent = rows[0];
    if (!agent) throw new AppError(404, "AGENT_NOT_FOUND");
    const [counts] = await this.dataSource.query(
      `select
         (select count(*) from public.skills
           where agent_id = $1 and archived_at is null
             and (institution_id = $2 or owner_scope = 'platform')) as skills,
         (select count(*) from public.mcp_connections
           where (institution_id = $2 or owner_scope = 'platform')) as mcp_connections`,
      [GLOBAL_AGENT_ID, institutionId],
    );
    return {
      agent,
      counts: {
        skills: Number(counts?.skills ?? 0),
        mcpConnections: Number(counts?.mcp_connections ?? 0),
      },
    };
  }

  async saveAgent(input: {
    actorId: string;
    institutionId: string;
    institutionSlug: string;
    expectedLockVersion: number;
    name: string;
    description: string;
    instructions: string;
    fallbackMessage: string;
  }) {
    const result = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `select set_config('request.jwt.claim.sub', $1, true)`,
        [input.actorId],
      );
      await manager.query(
        `select set_config('request.jwt.claim.role', 'authenticated', true)`,
      );
      const rows = await manager.query<Array<{ save_live_agent_config: unknown }>>(
        `select public.save_live_agent_config(
           $1::uuid,
           'institution'::public.skill_owner_scope,
           $2::uuid,
           $3::uuid,
           $4,
           $5,
           $6,
           $7,
           $8
         ) as save_live_agent_config`,
        [
          input.actorId,
          input.institutionId,
          GLOBAL_AGENT_ID,
          input.expectedLockVersion,
          input.name,
          input.description,
          input.instructions,
          input.fallbackMessage,
        ],
      );
      return rows[0]?.save_live_agent_config;
    });
    return { agent: await this.getAgent(input.institutionId), result };
  }
}
