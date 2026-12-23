import { sanitizeEvidence } from "../lib/evidence.mjs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export async function findOpenPullRequest({
  repository,
  branch,
  token,
  fetchImpl = fetch,
  apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com",
}) {
  const [owner] = repository.split("/");
  const head = `${owner}:${branch}`;
  const url = `${apiUrl}/repos/${repository}/pulls?state=open&base=main&head=${encodeURIComponent(head)}&per_page=10`;
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "gemastik-ci-fast-guard",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${String(response.status)}: ${await response.text()}`);
  }
  const pulls = await response.json();
  if (!Array.isArray(pulls)) throw new Error("Respons daftar PR tidak valid");
  const pull = pulls.find(
    (item) =>
      item?.state === "open" &&
      item?.base?.ref === "main" &&
      item?.head?.ref === branch &&
      (item?.head?.repo?.owner?.login === owner || item?.head?.user?.login === owner),
  );
  if (!pull) return null;
  return {
    number: pull.number,
    url: pull.html_url,
    headSha: pull.head?.sha,
    baseSha: pull.base?.sha,
  };
}

export async function evaluateFastGuard(environment, fetchImpl = fetch) {
  const repository = environment.GITHUB_REPOSITORY;
  const ref =
    environment.GITHUB_REF_NAME ?? (environment.GITHUB_REF ?? "").replace(/^refs\/heads\//, "");
  const branchArgument = process.argv.indexOf("--branch");
  const branch = branchArgument >= 0 ? process.argv[branchArgument + 1] : ref;
  const token = environment.GH_TOKEN ?? environment.GITHUB_TOKEN;
  if (!repository || !branch) throw new Error("GITHUB_REPOSITORY dan nama branch diperlukan");
  if (!token) {
    return { open: false, number: null, error: "Token API GitHub tidak tersedia" };
  }
  try {
    const pull = await findOpenPullRequest({ repository, branch, token, fetchImpl });
    return {
      open: Boolean(pull),
      number: pull?.number ?? null,
      url: pull?.url ?? null,
      error: null,
    };
  } catch (error) {
    return {
      open: false,
      number: null,
      url: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function main() {
  const result = await evaluateFastGuard(process.env);
  const lines = [`open=${result.open ? "true" : "false"}`];
  if (result.number) lines.push(`number=${String(result.number)}`);
  if (result.url) lines.push(`url=${result.url}`);
  if (result.error) lines.push(`api_error=${result.error.replace(/\r?\n/g, " ").slice(0, 500)}`);
  const output = `${lines.join("\n")}\n`;
  process.stdout.write(output);
  if (process.env.GITHUB_OUTPUT) {
    const fs = await import("node:fs");
    fs.appendFileSync(process.env.GITHUB_OUTPUT, sanitizeEvidence(output));
  }
  if (result.open) {
    console.log(
      `PR terbuka #${String(result.number)} terdeteksi; fast berhenti sebelum instalasi.`,
    );
  } else if (result.error) {
    console.warn(`Pemeriksaan PR terbuka gagal, fast dilanjutkan: ${result.error}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
