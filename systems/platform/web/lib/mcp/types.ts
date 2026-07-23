export type EncryptedCredential = { ciphertext: Buffer; iv: Buffer; tag: Buffer };
export type McpHealth = { status: "healthy" | "unhealthy"; checkedAt: string; metadata: Record<string, unknown> };
export type McpDiscoveredTool = { name: string; description: string; inputSchema: object; capabilityMetadata: Record<string, unknown> };
export type McpCallResult = { status: "success" | "error" | "unknown"; result?: unknown; error?: string; retryable: boolean; verificationHint?: string };
export type McpConnectionSecret = {
  id: string; institutionId: string; endpoint: string; referenceAdapter: boolean; authType: "none" | "bearer_token";
  encryptedCredential: Buffer | null; credentialIv: Buffer | null; credentialTag: Buffer | null;
};
