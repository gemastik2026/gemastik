import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { hash as argonHash, verify as argonVerify } from "argon2";
import { DataSource, type EntityManager, type QueryRunner } from "typeorm";
import type { AppConfig } from "../config/configuration";
import type { Membership, UserActor } from "../common/actor";
import { AppError, isUniqueViolation } from "../common/errors";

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
      type: 2,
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
    ip?: string | undefined;
    userAgent?: string | undefined;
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
    const [account] = rows;
    if (rows.length === 0 || !requiredValue(account).password_hash) {
      throw new AppError(401, "INVALID_CREDENTIALS");
    }
    const valid = await this.verifyPassword(
      requiredValue(requiredValue(account).password_hash),
      input.password,
    );
    if (!valid) throw new AppError(401, "INVALID_CREDENTIALS");
    if (requiredValue(account).disabled_at || requiredValue(account).profile_disabled_at) {
      throw new AppError(403, "ACCOUNT_DISABLED");
    }
    return this.createSession(requiredValue(account).id, {
      ip: input.ip,
      userAgent: input.userAgent,
    });
  }

  async createSession(
    userId: string,
    context: { ip?: string | undefined; userAgent?: string | undefined } = {},
  ): Promise<SessionResult> {
    const token = AuthService.randomToken();
    const tokenHash = AuthService.hashToken(token);
    const expiresAt = new Date(Date.now() + this.config.SESSION_TTL_SECONDS * 1000);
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

  private async loadUserActorBySessionHash(tokenHash: string): Promise<UserActor | null> {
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
    if (!row) throw new Error("Missing row");
    if (rows.length === 0) return null;
    const memberships = await this.loadMemberships(row.user_id);
    await this.dataSource.query(`update auth.sessions set last_seen_at = now() where id = $1`, [
      row.session_id,
    ]);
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
        role: string;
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
    displayName?: string | undefined;
  }): Promise<string> {
    const passwordHash = await this.hashPassword(input.password);
    try {
      return await this.dataSource.transaction((manager) =>
        this.insertAccount(manager, {
          email: input.email,
          passwordHash,
          displayName: input.displayName,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(409, "ACCOUNT_EXISTS");
      }
      throw error;
    }
  }

  async createAccountInTransaction(
    manager: EntityManager,
    input: { email: string; password: string; displayName?: string | undefined },
  ): Promise<string> {
    const passwordHash = await this.hashPassword(input.password);
    return this.insertAccount(manager, {
      email: input.email,
      passwordHash,
      displayName: input.displayName,
    });
  }

  private async insertAccount(
    manager: EntityManager,
    input: { email: string; passwordHash: string; displayName?: string | undefined },
  ): Promise<string> {
    const email = input.email.trim().toLowerCase();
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
      [email, input.passwordHash],
    );
    const userId = requiredValue(rows[0]).id;
    await manager.query(
      `insert into public.profiles (id, email, display_name)
       values ($1, $2, $3)
       on conflict (id) do update
         set email = excluded.email,
             display_name = coalesce(public.profiles.display_name, excluded.display_name),
             updated_at = now()`,
      [userId, email, input.displayName ?? null],
    );
    return userId;
  }

  async withActor<T>(
    queryRunner: QueryRunner,
    actorId: string | null,
    run: () => Promise<T>,
  ): Promise<T> {
    if (actorId) {
      await queryRunner.query(`select set_config('request.jwt.claim.sub', $1, true)`, [actorId]);
      await queryRunner.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    }
    return run();
  }

  async createCitizenSession(): Promise<{
    bindingHash: string;
    expiresAt: string;
  }> {
    const bindingHash = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + this.config.CITIZEN_SESSION_TTL_SECONDS * 1000);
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

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
