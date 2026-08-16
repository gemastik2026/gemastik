import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const webDir = resolve(process.cwd(), ".");
const dockerfile = readFileSync(resolve(webDir, "Dockerfile"), "utf8");

const compose = YAML.parse(readFileSync(
  resolve(webDir, "../compose.yml"),
  "utf8",
)) as {
  services: Record<string, {
    security_opt?: string[];
    cap_drop?: string[];
    volumes?: string[];
    networks?: unknown;
  }>;
};

describe("platform-web Creator shell runtime image contract", () => {
  it("builds the shell runtime in development and production stages", () => {
    expect(dockerfile).toContain("/opt/creator-runtime");
    expect(dockerfile).toContain("bubblewrap");
    expect(dockerfile).toContain("python3");
    expect(dockerfile).not.toContain(["creator", "sandbox"].join("-"));
  });

  it("excludes the legacy deployment naming, env keys, and port", () => {
    expect(dockerfile).not.toContain(["creator", "sandbox"].join("-"));
    expect(dockerfile).not.toContain(["CREATOR", "_SANDBOX"].join(""));
    expect(dockerfile).not.toContain(String(9630 + 1));
  });

  it("mounts the compiled runtime and seccomp filter into both web stages", () => {
    const development = dockerfile.slice(dockerfile.indexOf("AS development"), dockerfile.indexOf("AS builder"));
    const production = dockerfile.slice(dockerfile.indexOf("AS production"), dockerfile.indexOf("AS worker"));
    for (const stage of [development, production]) {
      expect(stage).toContain("COPY --from=creator-shell-runtime");
      expect(stage).toContain("/opt/creator-runtime");
      expect(stage).toContain("/opt/creator-shell-seccomp.bpf");
      expect(stage).toContain("/opt/creator-shell-seccomp.json");
    }
    expect(dockerfile.indexOf("AS production") > dockerfile.indexOf("AS creator-shell-runtime")).toBe(true);
  });

  it("copies the official Skill Creator toolkit into both web images", () => {
    const development = dockerfile.slice(dockerfile.indexOf("AS development"), dockerfile.indexOf("AS builder"));
    const production = dockerfile.slice(dockerfile.indexOf("AS production"), dockerfile.indexOf("AS worker"));
    expect(development).toContain("skills-reference/openai-skill-creator");
    expect(development).toContain("/opt/skill-creator-toolkit");
    expect(production).toContain("/opt/skill-creator-toolkit");
  });

  it("installs bubblewrap where it can run the sandbox, not in the worker", () => {
    const base = dockerfile.slice(dockerfile.indexOf("AS base"), dockerfile.indexOf("AS creator-shell-runtime"));
    expect(base).toContain("apk add --no-cache bubblewrap 'util-linux=2.42.1-r0'");
    const production = dockerfile.slice(dockerfile.indexOf("AS production"), dockerfile.indexOf("AS worker"));
    expect(production).toContain("apk add --no-cache bubblewrap 'util-linux=2.42.1-r0'");
    const worker = dockerfile.slice(dockerfile.indexOf("AS worker"));
    expect(worker).not.toContain("apk add");
  });

  it("only carries runtime materials into the assembly stage", () => {
    const runtimeStage = dockerfile.slice(dockerfile.indexOf("FROM python:"), dockerfile.indexOf("AS builder"));
    expect(runtimeStage).toContain("AS creator-shell-runtime");
    expect(runtimeStage).toContain("libseccomp-dev");
    expect(runtimeStage).toContain("coreutils");
    expect(runtimeStage).toContain("findutils");
    expect(runtimeStage).toContain("sed");
    expect(runtimeStage).toContain("diffutils");
    expect(runtimeStage).toContain("PyYAML==6.0.2");
    expect(runtimeStage).toContain("ldd");
    expect(runtimeStage).toContain("/opt/creator-runtime");
    expect(runtimeStage).toContain("/opt/creator-runtime/opt/skill-creator-toolkit");
    expect(runtimeStage).toContain("/workspace");
    expect(runtimeStage).toContain("/proc");
    expect(runtimeStage).toContain("/dev");
  });

  it("keeps the worker stage free of the Creator shell runtime", () => {
    const worker = dockerfile.slice(dockerfile.indexOf("AS worker"));
    expect(worker).not.toContain("/opt/creator-runtime");
    expect(worker).not.toContain("creator-shell-seccomp");
  });
});

describe("Creator shell seccomp allowlist", () => {
  const policy = JSON.parse(readFileSync(
    resolve(webDir, "creator-runtime/seccomp.json"),
    "utf8",
  )) as { allow: string[] };

  it("is parseable and carries the fixed syscall allowlist", () => {
    expect(Array.isArray(policy.allow)).toBe(true);
    expect(policy.allow.length).toBeGreaterThan(50);
    for (const name of ["execve", "openat", "futex", "mmap", "read", "write", "clone", "socket", "unshare"]) {
      expect(policy.allow).toContain(name);
    }
  });

  it("has no non-string or duplicate entries", () => {
    expect(policy.allow.every((name) => typeof name === "string" && name.length > 0)).toBe(true);
    expect(new Set(policy.allow).size).toBe(policy.allow.length);
    expect(policy.allow).not.toContain("setsid");
  });
});

describe("Creator shell seccomp compiler", () => {
  const script = resolve(webDir, "scripts/compile-creator-shell-seccomp.py");
  const source = readFileSync(script, "utf8");
  const libseccompAvailable = spawnSync(
    "python3",
    ["-c", "import ctypes.util; raise SystemExit(0 if ctypes.util.find_library('seccomp') else 1)"],
    { encoding: "utf8", stdio: "ignore" },
  ).status === 0;

  it("defaults to KILL_PROCESS and never silently skips unknown syscalls", () => {
    expect(source).toContain("SCMP_ACT_KILL_PROCESS");
    expect(source).toContain("FATAL");
    expect(source).toContain("sys.exit(1)");
    expect(source).not.toMatch(/WARNING: unknown syscall.*continuing|WARNING: unknown syscall.*skipping/);
    expect(source).toContain("creator-shell-seccomp");
  });

  it.skipIf(!libseccompAvailable)("fails hard on an unresolvable syscall when libseccomp is present", () => {
    const root = mkdtempSync(join(tmpdir(), "creator-seccomp-compile-"));
    try {
      const jsonPath = join(root, "bad.json");
      const bpfPath = join(root, "out.bpf");
      writeFileSync(jsonPath, JSON.stringify({ allow: ["execve", "definitely-not-a-real-syscall-xyz"] }));
      let threw = false;
      let error: unknown = null;
      try {
        execFileSync("python3", [script, jsonPath, bpfPath], { encoding: "utf8", stdio: "pipe" });
      } catch (caught) {
        threw = true;
        error = caught;
      }
      expect(threw).toBe(true);
      const status = (error as { status?: number })?.status;
      expect(status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("platform-web Compose hardening", () => {
  it("drops privileges on the web service only", () => {
    expect(compose.services["platform-web"].security_opt).toContain("no-new-privileges:true");
    expect(compose.services["platform-web"].security_opt).toContain("seccomp=unconfined");
    expect(compose.services["platform-web"].cap_drop).toEqual(["ALL"]);
    for (const worker of ["platform-knowledge-worker", "platform-attachment-worker", "platform-scraping-worker"]) {
      expect(compose.services[worker].security_opt).toBeUndefined();
      expect(compose.services[worker].cap_drop).toBeUndefined();
    }
  });

  it("does not mount a Docker socket or shared Creator volume", () => {
    for (const service of Object.values(compose.services)) {
      for (const volume of service.volumes ?? []) {
        expect(volume).not.toMatch(/docker\.sock/);
      }
    }
    expect(compose.services["platform-web"].volumes).toBeUndefined();
  });
});
