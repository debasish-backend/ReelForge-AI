import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const viteCli = resolve(projectRoot, "node_modules/vite/bin/vite.js");
const playwrightCli = resolve(
  projectRoot,
  "node_modules/@playwright/test/cli.js",
);
const server = spawn(
  process.execPath,
  [viteCli, "--host", "127.0.0.1", "--port", "5173", "--strictPort"],
  { cwd: projectRoot, env: process.env, windowsHide: true, stdio: "ignore" },
);
let serverFailed = false;
server.once("error", () => {
  serverFailed = true;
});
server.once("exit", (code) => {
  if (code !== null) serverFailed = true;
});

async function stopServer() {
  if (server.exitCode !== null || server.killed) return;
  server.kill();
  await Promise.race([
    new Promise((resolveExit) => server.once("exit", resolveExit)),
    delay(5_000),
  ]);
}

try {
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline && !serverFailed) {
    try {
      const response = await fetch("http://127.0.0.1:5173", {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      await delay(100);
    }
  }
  if (!ready)
    throw new Error("Vite editor server did not start on 127.0.0.1:5173");

  const runner = spawn(
    process.execPath,
    [
      playwrightCli,
      "test",
      "--config",
      resolve(projectRoot, "playwright.config.ts"),
      ...process.argv.slice(2),
    ],
    { cwd: projectRoot, env: process.env, windowsHide: true, stdio: "inherit" },
  );
  const result = await new Promise((resolveExit, reject) => {
    runner.once("error", reject);
    runner.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
  const { code, signal } = result;
  process.exitCode = code ?? (signal ? 1 : 0);
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
} finally {
  await stopServer();
}
