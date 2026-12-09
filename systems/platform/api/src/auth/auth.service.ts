import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { hash as argonHash, verify as argonVerify } from "argon2";
import { DataSource, type QueryRunner } from "typeorm";
import type { AppConfig } from "../config/configuration";
import type { Membership, UserActor } from "../common/actor";
import { AppError } from "../common/errors";

export type SessionResult = {
  token: string;
  actor: UserActor;
  expiresAt: string;
};

type AccountRow = {
  id: string;
  email: string;
  password_hash: string | null;
  email_confirmed_at: Date | null;
  disabled_at: Date | null;
  display_name: string | null;
  global_role: "platform_admin" | null;
  profile_disabled_at: Date | null;
};

@Injectable()
export class AuthService {
  private readonly config: AppConfig;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  static hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
  }

  static randomToken(bytes = 32): string {
    return randomBytes(bytes).toString("base64url");
  }

  static constantTimeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.byteLength === b.byteLength && timingSafeEqual(a, b);
  }

  async hashPassword(password: string): Promise<string> {
    return argonHash(password, {
      type: 2, // Argon2id
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  async verifyPassword(hash: string, password: string): Promise<boolean> {
    try {
      return await argonVerify(hash, password);
    } catch {
      return false;
    }
  }

  async login(input: {
    email: string;
    password: string;
    ip?: string;
    userAgent?: string;
  }): Promise<SessionResult> {
    const email = input.email.trim().toLowerCase();
    const rows = await this.dataSource.query<AccountRow[]>(
      `select u.id,
              u.email::text as email,
              u.password_hash,
              u.email_confirmed_at,
              u.disabled_at,
              p.display_name,
              p.global_role,
              p.disabled_at as profile_disabled_at
         from auth.users u
         left join public.profiles p on p.id = u.id
        where lower(u.email::text) = $1
        limit 1`,
      [email],
    );
    const account = rows[0];
    if (!account?.password_hash) {
      throw new AppError(401, "INVALID_CREDENTIALS");
    }
    const valid = await this.verifyPassword(account.password_hash, input.password);
    if (!valid) throw new AppError(401, "INVALID_CREDENTIALS");
    if (account.disabled_at || account.profile_disabled_at) {
      throw new AppError(403, "ACCOUNT_DISABLED");
    }
    return this.createSession(account.id, {
      ip: input.ip,
      userAgent: input.userAgent,
    });
  }

  async createSession(
    userId: string,
    context: { ip?: string; userAgent?: string } = {},
  ): Promise<SessionResult> {
    const token = AuthService.randomToken();
    const tokenHash = AuthService.hashToken(token);
    const expiresAt = new Date(
      Date.now() + this.config.SESSION_TTL_SECONDS * 1000,
    );
    await this.dataSource.query(
      `insert into auth.sessions (user_id, token_hash, expires_at, ip, user_agent)
       values ($1, $2, $3, $4, $5)`,
      [userId, tokenHash, expiresAt, context.ip ?? null, context.userAgent ?? null],
    );
    await this.dataSource.query(
      `update auth.users set last_sign_in_at = now(), updated_at = now() where id = $1`,
      [userId],
    );
    const actor = await this.loadUserActorBySessionHash(tokenHash);
    if (!actor) throw new AppError(401, "SESSION_CREATE_FAILED");
    return { token, actor, expiresAt: expiresAt.toISOString() };
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.dataSource.query(
      `update auth.sessions set revoked_at = now()
        where token_hash = $1 and revoked_at is null`,
      [AuthService.hashToken(token)],
    );
  }

  async resolveActor(token: string | undefined): Promise<UserActor | null> {
    if (!token) return null;
    return this.loadUserActorBySessionHash(AuthService.hashToken(token));
  }

  private async loadUserActorBySessionHash(
    tokenHash: string,
  ): Promise<UserActor | null> {
    const rows = await this.dataSource.query<
      Array<{
        session_id: string;
        user_id: string;
        email: string;
        display_name: string | null;
        global_role: "platform_admin" | null;
        user_disabled_at: Date | null;
        profile_disabled_at: Date | null;
      }>
    >(
      `select s.id as session_id,
              u.id as user_id,
              u.email::text as email,
              p.display_name,
              p.global_role,
              u.disabled_at as user_disabled_at,
              p.disabled_at as profile_disabled_at
         from auth.sessions s
         join auth.users u on u.id = s.user_id
         left join public.profiles p on p.id = u.id
        where s.token_hash = $1
          and s.revoked_at is null
          and s.expires_at > now()
        limit 1`,
      [tokenHash],
    );
    const row = rows[0];
    if (!row) return null;
    const memberships = await this.loadMemberships(row.user_id);
    await this.dataSource.query(
      `update auth.sessions set last_seen_at = now() where id = $1`,
      [row.session_id],
    );
    return {
      kind: "user",
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      globalRole: row.global_role,
      disabled: Boolean(row.user_disabled_at || row.profile_disabled_at),
      memberships,
      sessionId: row.session_id,
    };
  }

  async loadMemberships(userId: string): Promise<Membership[]> {
    const rows = await this.dataSource.query<
      Array<{
        institution_id: string;
        slug: string;
        name: string;
        logo_path: string | null;
        institution_status: "active" | "inactive";
        membership_status: "active" | "inactive";
        role: "institution_admin";
      }>
    >(
      `select m.institution_id,
              i.slug::text as slug,
              i.name,
              i.logo_path,
              i.status as institution_status,
              m.status as membership_status,
              m.role
         from public.institution_members m
         join public.institutions i on i.id = m.institution_id
        where m.user_id = $1
        order by i.name`,
      [userId],
    );
    return rows.map((row) => ({
      institutionId: row.institution_id,
      institutionSlug: row.slug,
      institutionName: row.name,
      institutionLogoPath: row.logo_path,
      institutionStatus: row.institution_status,
      membershipStatus: row.membership_status,
      role: row.role,
    }));
  }

  async requestPasswordReset(emailInput: string): Promise<{
    accepted: true;
    token?: string;
  }> {
    const email = emailInput.trim().toLowerCase();
    const rows = await this.dataSource.query<
      Array<{ id: string; email: string; disabled_at: Date | null }>
    >(
      `select u.id, u.email::text as email, u.disabled_at
         from auth.users u
        where lower(u.email::text) = $1
        limit 1`,
      [email],
    );
    const account = rows[0];
    if (!account || account.disabled_at) {
      return { accepted: true };
    }
    const token = AuthService.randomToken();
    const expiresAt = new Date(
      Date.now() + this.config.PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
    );
    await this.dataSource.query(
      `insert into auth.password_reset_tokens (user_id, token_hash, expires_at)
       values ($1, $2, $3)`,
      [account.id, AuthService.hashToken(token), expiresAt],
    );
    const link = `${this.config.APP_URL}/update-password?token=${encodeURIComponent(token)}`;
    await this.dataSource.query(
      `insert into auth.email_outbox (to_email, subject, body, metadata)
       values ($1, $2, $3, $4::jsonb)`,
      [
        account.email,
        "Atur ulang kata sandi GovAgent",
        `Gunakan tautan berikut untuk mengatur ulang kata sandi Anda: ${link}`,
        JSON.stringify({ kind: "password_reset", expiresAt: expiresAt.toISOString() }),
      ],
    );
    return this.config.NODE_ENV === "production"
      ? { accepted: true }
      : { accepted: true, token };
  }

  async confirmPasswordReset(token: string, password: string): Promise<void> {
    const tokenHash = AuthService.hashToken(token);
    const result = await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<
        Array<{ id: string; user_id: string; expires_at: Date; used_at: Date | null }>
      >(
        `select id, user_id, expires_at, used_at
           from auth.password_reset_tokens
          where token_hash = $1
          for update`,
        [tokenHash],
      );
      const row = rows[0];
      if (!row || row.used_at || row.expires_at.getTime() <= Date.now()) {
        throw new AppError(400, "INVALID_RESET_TOKEN");
      }
      const passwordHash = await this.hashPassword(password);
      await manager.query(
        `update auth.users
            set password_hash = $1, email_confirmed_at = coalesce(email_confirmed_at, now()),
                updated_at = now()
          where id = $2`,
        [passwordHash, row.user_id],
      );
      await manager.query(
        `update auth.password_reset_tokens set used_at = now() where id = $1`,
        [row.id],
      );
      await manager.query(
        `update auth.sessions set revoked_at = now()
          where user_id = $1 and revoked_at is null`,
        [row.user_id],
      );
      return { userId: row.user_id };
    });
    void result;
  }

  async createInvitation(input: {
    institutionId: string;
    email: string;
    invitedBy: string;
  }): Promise<{
    invitationId: string;
    token: string;
    expiresAt: string;
    email: string;
  }> {
    const email = input.email.trim().toLowerCase();
    const expiresAt = new Date(
      Date.now() + this.config.INVITATION_TTL_HOURS * 60 * 60 * 1000,
    );
    const invitationId = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `select set_config('request.jwt.claim.sub', $1, true)`,
        [input.invitedBy],
      );
      const rows = await manager.query<Array<{ create_pending_invitation: string }>>(
        `select public.create_pending_invitation($1, $2, $3, $4)`,
        [input.institutionId, email, input.invitedBy, expiresAt],
      );
      const id = rows[0]?.create_pending_invitation;
      if (!id) throw new AppError(500, "INVITATION_CREATE_FAILED");
      return id;
    });
    const token = AuthService.randomToken();
    await this.dataSource.query(
      `update public.invitations set token_hash = $1 where id = $2`,
      [AuthService.hashToken(token), invitationId],
    );
    await this.dataSource.query(
      `select public.mark_invitation_email_sent($1)`,
      [invitationId],
    );
    const link = `${this.config.APP_URL}/login?invitation=${encodeURIComponent(token)}`;
    await this.dataSource.query(
      `insert into auth.email_outbox (to_email, subject, body, metadata)
       values ($1, $2, $3, $4::jsonb)`,
      [
        email,
        "Undangan Workspace GovAgent",
        `Anda diundang bergabung ke workspace GovAgent. Buka tautan berikut: ${link}`,
        JSON.stringify({
          kind: "invitation",
          invitationId,
          expiresAt: expiresAt.toISOString(),
        }),
      ],
    );
    return {
      invitationId,
      token,
      expiresAt: expiresAt.toISOString(),
      email,
    };
  }

  async acceptInvitation(input: {
    token: string;
    password?: string;
    displayName?: string;
    actor?: UserActor;
  }): Promise<SessionResult & { institutionSlug: string }> {
    const tokenHash = AuthService.hashToken(input.token);
    const accepted = await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<
        Array<{
          id: string;
          email: string;
          institution_id: string;
          slug: string;
          status: string;
          delivery_status: string;
          expires_at: Date;
          token_hash: string | null;
        }>
      >(
        `select invitation.id,
                invitation.email::text as email,
                invitation.institution_id,
                institution.slug::text as slug,
                invitation.status::text as status,
                invitation.delivery_status::text as delivery_status,
                invitation.expires_at,
                invitation.token_hash
           from public.invitations invitation
           join public.institutions institution on institution.id = invitation.institution_id
          where invitation.token_hash = $1
          for update`,
        [tokenHash],
      );
      const invitation = rows[0];
      if (
        !invitation ||
        invitation.status !== "pending" ||
        invitation.delivery_status !== "sent" ||
        invitation.expires_at.getTime() <= Date.now()
      ) {
        throw new AppError(400, "INVALID_INVITATION");
      }

      const existing = await manager.query<Array<{ id: string }>>(
        `select id from auth.users where lower(email::text) = $1 limit 1`,
        [invitation.email.toLowerCase()],
      );
      let userId = existing[0]?.id;
      if (!userId) {
        if (!input.password) throw new AppError(400, "PASSWORD_REQUIRED");
        const passwordHash = await this.hashPassword(input.password);
        const created = await manager.query<Array<{ id: string }>>(
          `insert into auth.users (email, password_hash, email_confirmed_at)
           values ($1, $2, now())
           returning id`,
          [invitation.email, passwordHash],
        );
        userId = created[0].id;
        await manager.query(
          `insert into public.profiles (id, email, display_name)
           values ($1, $2, $3)`,
          [userId, invitation.email, input.displayName ?? null],
        );
      } else if (input.password) {
        const passwordHash = await this.hashPassword(input.password);
        await manager.query(
          `update auth.users
              set password_hash = $1,
                  email_confirmed_at = coalesce(email_confirmed_at, now()),
                  updated_at = now()
            where id = $2`,
          [passwordHash, userId],
        );
      } else if (input.actor?.userId !== userId) {
        throw new AppError(400, "PASSWORD_REQUIRED");
      }

      await manager.query(
        `select set_config('request.jwt.claim.sub', $1, true)`,
        [userId],
      );
      await manager.query(
        `select set_config('request.jwt.claim.role', 'authenticated', true)`,
      );
      await manager.query(`select public.accept_invitation($1)`, [invitation.id]);
      await manager.query(
        `update public.invitations
            set token_hash = null, updated_at = now()
          where id = $1`,
        [invitation.id],
      );
      return {
        userId,
        institutionSlug: invitation.slug,
      };
    });

    const session = await this.createSession(accepted.userId);
    return {
      ...session,
      institutionSlug: accepted.institutionSlug,
    };
  }

  async ensureProfile(userId: string, email: string, displayName?: string) {
    await this.dataSource.query(
      `insert into public.profiles (id, email, display_name)
       values ($1, $2, $3)
       on conflict (id) do update
         set email = excluded.email,
             display_name = coalesce(public.profiles.display_name, excluded.display_name),
             updated_at = now()`,
      [userId, email, displayName ?? null],
    );
  }

  async createAccount(input: {
    email: string;
    password: string;
    displayName?: string;
  }): Promise<string> {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await this.hashPassword(input.password);
    const id = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.query<Array<{ id: string }>>(
        `select id from auth.users where lower(email::text) = $1 limit 1`,
        [email],
      );
      if (existing[0]) {
        throw new AppError(409, "ACCOUNT_EXISTS");
      }
      const rows = await manager.query<Array<{ id: string }>>(
        `insert into auth.users (email, password_hash, email_confirmed_at)
         values ($1, $2, now())
         returning id`,
        [email, passwordHash],
      );
      const userId = rows[0].id;
      await manager.query(
        `insert into public.profiles (id, email, display_name)
         values ($1, $2, $3)
         on conflict (id) do update set email = excluded.email, updated_at = now()`,
        [userId, email, input.displayName ?? null],
      );
      return userId;
    });
    return id;
  }

  async withActor<T>(
    queryRunner: QueryRunner,
    actorId: string | null,
    run: () => Promise<T>,
  ): Promise<T> {
    if (actorId) {
      await queryRunner.query(
        `select set_config('request.jwt.claim.sub', $1, true)`,
        [actorId],
      );
      await queryRunner.query(
        `select set_config('request.jwt.claim.role', 'authenticated', true)`,
      );
    }
    return run();
  }

  async createCitizenSession(): Promise<{
    bindingHash: string;
    expiresAt: string;
  }> {
    const bindingHash = randomBytes(32).toString("hex");
    const expiresAt = new Date(
      Date.now() + this.config.CITIZEN_SESSION_TTL_SECONDS * 1000,
    );
    await this.dataSource.query(
      `insert into auth.citizen_sessions (token_hash, expires_at)
       values ($1, $2)`,
      [AuthService.hashToken(bindingHash), expiresAt],
    );
    return { bindingHash, expiresAt: expiresAt.toISOString() };
  }

  async resolveCitizenSession(bindingHash: string): Promise<boolean> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from auth.citizen_sessions
        where token_hash = $1 and expires_at > now()
        limit 1`,
      [AuthService.hashToken(bindingHash)],
    );
    return rows.length > 0;
  }

  async touchCitizenSession(bindingHash: string): Promise<void> {
    await this.dataSource.query(
      `update auth.citizen_sessions
          set last_seen_at = now(),
              expires_at = greatest(expires_at, now() + ($2 || ' seconds')::interval)
        where token_hash = $1`,
      [AuthService.hashToken(bindingHash), this.config.CITIZEN_SESSION_TTL_SECONDS],
    );
  }
}
