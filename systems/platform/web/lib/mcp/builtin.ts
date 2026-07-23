import "server-only";

import { credentialKeyFromEnv, encryptCredential } from "./crypto";
import type { McpConnectionSecret } from "./types";

const BUILTIN_ID = "00000000-0000-0000-0000-00000000ppid";

export function builtinPpidConnection(): McpConnectionSecret | null {
  const runtimeUrl = process.env.PLATFORM_MCP_RUNTIME_URL;
  const token = process.env.PLATFORM_MCP_INTERNAL_TOKEN;

  if (!runtimeUrl || !token) return null;

  try {
    const key = credentialKeyFromEnv();
    if (!token || token.length < 32) return null;

    const encrypted = encryptCredential(token, key);

    return {
      id: BUILTIN_ID,
      institutionId: BUILTIN_ID,
      endpoint: `${runtimeUrl.replace(/\/$/, "")}/mcp/ppid`,
      referenceAdapter: false,
      authType: "bearer_token",
      encryptedCredential: encrypted.ciphertext,
      credentialIv: encrypted.iv,
      credentialTag: encrypted.tag,
    };
  } catch {
    return null;
  }
}
