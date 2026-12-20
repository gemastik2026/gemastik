import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import bcrypt from "bcryptjs";
import { Repository } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { AdminUser } from "../database/entities";

const BCRYPT_ROUNDS = 12;

function base64Url(value: Buffer | string): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Buffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="), "base64");
}

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  private readonly config: AppConfig;
  private readonly secret: Buffer;
  private readonly loginAttempts = new Map<string, number[]>();

  constructor(
    configService: ConfigService,
    @InjectRepository(AdminUser)
    private readonly admins: Repository<AdminUser>,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.secret = Buffer.from(this.config.DUKCAPIL_SESSION_SECRET, "utf8");
  }

  async onApplicationBootstrap(): Promise<void> {
    const username = this.config.DUKCAPIL_ADMIN_USERNAME;
    const password = this.config.DUKCAPIL_ADMIN_PASSWORD;
    if (!username && !password) return;
    if (!username || !password) {
      throw new Error("DUKCAPIL_ADMIN_USERNAME dan DUKCAPIL_ADMIN_PASSWORD harus diatur bersama");
    }
    const existing = await this.admins.findOne({ where: { username } });
    if (existing) return;
    if (Buffer.byteLength(password, "utf8") > 72) {
      throw new Error("Password admin harus 1-72 byte");
    }
    const admin = new AdminUser();
    admin.username = username;
    admin.hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await this.admins.save(admin);
  }

  checkLoginRateLimit(ip: string): void {
    const now = Date.now();
    const recent = (this.loginAttempts.get(ip) ?? []).filter((stamp) => now - stamp < 60_000);
    if (recent.length >= this.config.DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE) {
      throw new Error("RATE_LIMITED");
    }
    recent.push(now);
    this.loginAttempts.set(ip, recent);
  }

  async authenticate(username: string, password: string): Promise<AdminUser> {
    const admin = await this.admins.findOne({ where: { username: username.trim() } });
    if (!admin || !admin.isActive) {
      throw new Error("INVALID_CREDENTIALS");
    }
    const valid = await this.verifyPassword(password, admin.hashedPassword);
    if (!valid) throw new Error("INVALID_CREDENTIALS");
    return admin;
  }

  private async verifyPassword(password: string, hash: string): Promise<boolean> {
    try {
      return await bcrypt.compare(password, hash);
    } catch {
      return false;
    }
  }

  createAccessToken(subject: string): string {
    const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const expiresAt =
      Math.floor(Date.now() / 1000) + this.config.DUKCAPIL_SESSION_EXPIRE_MINUTES * 60;
    const payload = base64Url(JSON.stringify({ sub: subject, exp: expiresAt }));
    const signature = base64Url(
      createHmac("sha256", this.secret).update(`${header}.${payload}`).digest(),
    );
    return `${header}.${payload}.${signature}`;
  }

  async resolveAdmin(token: string | undefined): Promise<AdminUser | null> {
    if (!token) return null;
    try {
      const [header, payload, signature] = token.split(".");
      if (!header || !payload || !signature) return null;
      const parsedHeader: unknown = JSON.parse(decodeBase64Url(header).toString("utf8"));
      const headerResult = z.object({ alg: z.unknown() }).safeParse(parsedHeader);
      if (!headerResult.success || headerResult.data.alg !== "HS256") return null;
      const expected = createHmac("sha256", this.secret).update(`${header}.${payload}`).digest();
      const provided = decodeBase64Url(signature);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
      const parsedClaims: unknown = JSON.parse(decodeBase64Url(payload).toString("utf8"));
      const claimsResult = z.object({ sub: z.unknown(), exp: z.unknown() }).safeParse(parsedClaims);
      if (!claimsResult.success) return null;
      const { sub, exp } = claimsResult.data;
      if (typeof sub !== "string" || !sub) return null;
      if (typeof exp !== "number" || exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      const admin = await this.admins.findOne({ where: { username: sub } });
      if (!admin || !admin.isActive) return null;
      return admin;
    } catch {
      return null;
    }
  }

  cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.DUKCAPIL_COOKIE_SECURE,
      sameSite: this.config.DUKCAPIL_COOKIE_SAMESITE,
      ...(this.config.DUKCAPIL_COOKIE_DOMAIN ? { domain: this.config.DUKCAPIL_COOKIE_DOMAIN } : {}),
      path: "/",
    };
  }

  get sessionMaxAgeMs(): number {
    return this.config.DUKCAPIL_SESSION_EXPIRE_MINUTES * 60 * 1000;
  }
}
