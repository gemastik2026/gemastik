import "reflect-metadata";
import { hash as argonHash } from "argon2";
import { createDataSource } from "../database/data-source";
import { validateConfig } from "../config/configuration";
import { GLOBAL_AGENT_ID } from "../agents/global-agent";

async function main() {
  const config = validateConfig(process.env);
  const dataSource = createDataSource();
  await dataSource.initialize();
  try {
    await dataSource.transaction(async (manager) => {
      // 1. Platform admin account. Idempotent on lower(email).
      const existingUsers = await manager.query<Array<{ id: string }>>(
        `select id from auth.users where lower(email::text) = lower($1) limit 1`,
        [config.BOOTSTRAP_ADMIN_EMAIL],
      );
      let adminId = existingUsers[0]?.id;
      if (!adminId) {
        const passwordHash = await argonHash(config.BOOTSTRAP_ADMIN_PASSWORD, {
          type: 2,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
        });
        const rows = await manager.query<Array<{ id: string }>>(
          `insert into auth.users (email, password_hash, email_confirmed_at)
           values ($1, $2, now()) returning id`,
          [config.BOOTSTRAP_ADMIN_EMAIL, passwordHash],
        );
        adminId = rows[0].id;
      } else {
        const passwordHash = await argonHash(config.BOOTSTRAP_ADMIN_PASSWORD, {
          type: 2,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
        });
        await manager.query(
          `update auth.users
              set password_hash = $2,
                  email_confirmed_at = coalesce(email_confirmed_at, now()),
                  updated_at = now()
            where id = $1`,
          [adminId, passwordHash],
        );
      }
      await manager.query(
        `insert into public.profiles (id, email, display_name, global_role)
         values ($1, $2, $3, 'platform_admin')
         on conflict (id) do update
           set email = excluded.email,
               display_name = coalesce(public.profiles.display_name, excluded.display_name),
               global_role = 'platform_admin',
               updated_at = now()`,
        [adminId, config.BOOTSTRAP_ADMIN_EMAIL, config.BOOTSTRAP_ADMIN_NAME],
      );

      // 2. Institution. Idempotent on slug.
      const existingInstitutions = await manager.query<Array<{ id: string }>>(
        `select id from public.institutions where slug = $1`,
        [config.BOOTSTRAP_INSTITUTION_SLUG],
      );
      let institutionId = existingInstitutions[0]?.id;
      if (!institutionId) {
        const rows = await manager.query<Array<{ id: string }>>(
          `insert into public.institutions (name, slug, created_by)
           values ($1, $2, $3) returning id`,
          [config.BOOTSTRAP_INSTITUTION_NAME, config.BOOTSTRAP_INSTITUTION_SLUG, adminId],
        );
        institutionId = rows[0].id;
      } else {
        await manager.query(
          `update public.institutions set name = $2, updated_at = now() where id = $1`,
          [institutionId, config.BOOTSTRAP_INSTITUTION_NAME],
        );
      }

      // 3. Global agent (single row enforced by the schema).
      await manager.query(
        `insert into public.agents
           (id, institution_id, name, description, instructions, fallback_message, created_by, updated_by)
         values ($1, null, $2, $3, $4, $5, $6, $6)
         on conflict (id) do update
           set name = excluded.name,
               description = excluded.description,
               instructions = excluded.instructions,
               fallback_message = excluded.fallback_message,
               updated_by = excluded.updated_by,
               updated_at = now()`,
        [
          GLOBAL_AGENT_ID,
          config.BOOTSTRAP_AGENT_NAME,
          "GovAgent layanan publik",
          config.BOOTSTRAP_AGENT_INSTRUCTIONS,
          config.BOOTSTRAP_AGENT_FALLBACK,
          adminId,
        ],
      );

      // 5. Knowledge spaces (platform + institution).
      await manager.query(
        `insert into public.knowledge_spaces (owner_scope, institution_id)
         values ('platform', null)
         on conflict do nothing`,
      );
      await manager.query(
        `insert into public.knowledge_spaces (owner_scope, institution_id)
         values ('institution', $1)
         on conflict do nothing`,
        [institutionId],
      );

      // 6. Optional MCP connection for the institution.
      if (config.BOOTSTRAP_MCP_ENDPOINT) {
        const existingConnection = await manager.query<Array<{ id: string }>>(
          `select id from public.mcp_connections
            where institution_id = $1 and endpoint = $2 limit 1`,
          [institutionId, config.BOOTSTRAP_MCP_ENDPOINT],
        );
        if (!existingConnection[0]) {
          await manager.query(
            `select public.create_mcp_connection(
               $1::uuid, 'workspace', $2::uuid, $3::text, $4::text, $5::text,
               false, 'none'::public.mcp_auth_type, null, null, null
             )`,
            [
              adminId,
              institutionId,
              config.BOOTSTRAP_INSTITUTION_SLUG,
              config.BOOTSTRAP_INSTITUTION_NAME,
              config.BOOTSTRAP_MCP_ENDPOINT,
            ],
          );
        }
      }

      await manager.query(
        `insert into public.platform_bootstrap_state (key, value)
         values ('seed', $1::jsonb)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [
          JSON.stringify({
            adminId,
            institutionId,
            institutionSlug: config.BOOTSTRAP_INSTITUTION_SLUG,
            agentId: GLOBAL_AGENT_ID,
          }),
        ],
      );
    });
    process.stdout.write("Bootstrap complete.\n");
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
