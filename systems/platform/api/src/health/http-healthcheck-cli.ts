import { checkHttpHealth } from "./http-healthcheck";

async function main(): Promise<void> {
  const result = await checkHttpHealth("http://127.0.0.1:4000/api/health");
  if (result.message) process.stderr.write(`${result.message}\n`);
  process.exitCode = result.exitCode;
}

void main();
