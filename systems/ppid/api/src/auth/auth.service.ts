import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { hash as argonHash, verify as argonVerify } from "argon2";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { PpidHttpError } from "../common/errors";
import { hasInvalidUsernameCharacter } from "../common/date-ticket";
import { UserEntity } from "../users/user.entity";
import { createAccessToken, verifyAccessToken } from "./jwt";

@Injectable()
export class AuthService {
  private readonly config: AppConfig;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private get repository() {
    return this.dataSource.getRepository(UserEntity);
  }

  async getUserByUsername(username: string): Promise<UserEntity | null> {
    return this.repository.findOne({ where: { username } });
  }

  async login(username: string, password: string): Promise<{ user: UserEntity; token: string }> {
    const user = await this.getUserByUsername(username.trim());
    if (!user) {
      throw new PpidHttpError(401, "Username atau password salah");
    }
    let valid = false;
    try {
      valid = await argonVerify(user.hashed_password, password);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new PpidHttpError(401, "Username atau password salah");
    }
    return {
      user,
      token: createAccessToken(
        user.username,
        this.config.SECRET_KEY,
        this.config.ACCESS_TOKEN_EXPIRE_MINUTES,
      ),
    };
  }

  async resolveToken(token: string | undefined): Promise<UserEntity | null> {
    if (!token) return null;
    const payload = verifyAccessToken(token, this.config.SECRET_KEY);
    if (!payload) return null;
    return this.getUserByUsername(payload.sub);
  }

  async createUserWithPassword(usernameValue: string, password: string): Promise<UserEntity> {
    const username = usernameValue.trim();
    if (!username || username.length > 100) {
      throw new Error("Username wajib diisi dan maksimal 100 karakter");
    }
    if (hasInvalidUsernameCharacter(username)) {
      throw new Error("Username mengandung karakter tidak valid");
    }
    if (password.length < 8) {
      throw new Error("Password minimal 8 karakter");
    }
    if (Buffer.byteLength(password, "utf8") > 72) {
      throw new Error("Password maksimal 72 byte");
    }
    if (await this.getUserByUsername(username)) {
      throw new Error("Username sudah digunakan");
    }

    const user = this.repository.create({
      username,
      hashed_password: await argonHash(password, {
        type: 2,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
      }),
    });
    return this.repository.save(user);
  }
}
