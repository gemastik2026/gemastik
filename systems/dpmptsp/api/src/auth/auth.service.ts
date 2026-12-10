import { HttpException, HttpStatus, Injectable, OnApplicationBootstrap } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { randomUUID } from "node:crypto";
import { AdminUserEntity } from "../applications/admin-user.entity";
import { nowUtcDatabaseString } from "../applications/application.entity";
import type { AppConfig } from "../config/configuration";
import { createAccessToken, hashPassword, readAccessToken, verifyPassword } from "./security";

type AttemptBucket = { timestamps: number[] };

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  private readonly config: AppConfig;
  private readonly attempts = new Map<string, AttemptBucket>();

  constructor(
    @InjectRepository(AdminUserEntity)
    private readonly admins: Repository<AdminUserEntity>,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  async onApplicationBootstrap(): Promise<void> {
    const { adminUsername, adminPassword } = this.config;
    if (!adminUsername && !adminPassword) return;
    if (Boolean(adminUsername) !== Boolean(adminPassword)) {
      throw new Error("DPMPTSP_ADMIN_USERNAME dan DPMPTSP_ADMIN_PASSWORD harus diatur bersama");
    }
    const existing = await this.admins.findOneBy({ username: adminUsername });
    if (existing) return;
    const timestamp = nowUtcDatabaseString();
    await this.admins.insert({
      id: randomUUID(),
      username: adminUsername,
      hashedPassword: hashPassword(adminPassword),
      isActive: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  checkLoginRateLimit(clientIp: string | undefined): void {
    const key = clientIp || "unknown";
    const now = Date.now();
    const bucket = this.attempts.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((stamp) => now - stamp < 60_000);
    if (bucket.timestamps.length >= this.config.loginRateLimitPerMinute) {
      this.attempts.set(key, bucket);
      throw new HttpException(
        { detail: "Terlalu banyak percobaan login" },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    bucket.timestamps.push(now);
    this.attempts.set(key, bucket);
  }

  async authenticate(username: string, password: string): Promise<AdminUserEntity> {
    const admin = await this.admins.findOneBy({ username: username.trim() });
    if (!admin || !admin.isActive || !verifyPassword(password, admin.hashedPassword)) {
      throw new HttpException({ detail: "Username atau password salah" }, HttpStatus.UNAUTHORIZED);
    }
    return admin;
  }

  createToken(admin: AdminUserEntity): string {
    return createAccessToken(
      admin.username,
      this.config.sessionSecret,
      this.config.sessionExpireMinutes,
    );
  }

  async resolveToken(token: string | undefined): Promise<AdminUserEntity | undefined> {
    if (!token) return undefined;
    const username = readAccessToken(this.config.sessionSecret, token);
    if (!username) return undefined;
    const admin = await this.admins.findOneBy({ username });
    if (!admin || !admin.isActive) return undefined;
    return admin;
  }
}
