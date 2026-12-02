import { execFile, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { JsonRpcTransport } from "../packages/sdk/src/acp/protocol";

const LIMIT = 4 * 1024 * 1024;

type Profile = {
  config: { model_provider: string; model?: string; model_providers?: Record<string, Record<string, string | boolean>> };
  env: Record<string, string>;
};

export async function reviewEnvironment(request: {codex: string; python: string}, profile: string, resume = false) {
  if (!isAbsolute(request.codex)) throw new Error("installed-codex-unavailable");
  const selected = await new Promise<Profile>((done, fail) => {
    // This is the only pipe carrying the selected account credential. Never log it.
    const child = execFile(request.python, ["-I", "-B", "-m", "kosmox.review_profile", "--private-pipe"],
      { windowsHide: true, encoding: "utf8", timeout: 8000, maxBuffer: 65536 }, (error, output) => {
        try {
          if (error) throw error;
          done(JSON.parse(output));
        } catch { fail(new Error("review-profile-unavailable")); }
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end("review-runtime\n");
  });
  if (!selected.env?.OPENAI_API_KEY) throw new Error("review-account-unavailable");
  const allow = ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR",
    "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"];
  const env: NodeJS.ProcessEnv = {};
  for (const name of allow) if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, selected.env);
  const { model_provider: provider, model, model_providers: providers } = selected.config;
  const quoted = JSON.stringify;
  const settings = [
    "model_provider = " + quoted(provider), ...(model ? ["model = " + quoted(model)] : []),
    'approval_policy = "never"', 'sandbox_mode = "read-only"', 'web_search = "disabled"',
    'cli_auth_credentials_store = "ephemeral"', 'project_doc_max_bytes = 0',
    '[analytics]', 'enabled = false', '[features]', 'shell_tool = false', 'unified_exec = false',
    'plugins = false', 'multi_agent = false', 'view_image = false', 'image_generation = false',
    '[shell_environment_policy]', 'inherit = "none"',
  ];
  if (providers?.[provider]) {
    settings.push("[model_providers." + quoted(provider) + "]");
    for (const [name, value] of Object.entries(providers[provider])) settings.push(quoted(name) + " = " + quoted(value));
  }
  const file = join(profile, "config.toml"), expected = settings.join("\n") + "\n";
  try {
    await writeFile(file, expected, {flag:"wx",mode:0o600});
  } catch (error) {
    if (!resume || (error as NodeJS.ErrnoException).code !== "EEXIST" || await readFile(file, "utf8") !== expected) {
      throw new Error("Isolated model profile changed or is unavailable");
    }
  }
  env.CODEX_HOME = profile;
  env.CODEX_PATH = request.codex;
  env.MODEL_PROVIDER = provider;
  env.DEFAULT_AUTH_REQUEST = JSON.stringify({ methodId: "api-key" });
  env.CODEX_CONFIG = JSON.stringify({ model_provider: provider, ...(model ? { model } : {}), mcp_servers: {} });
  env.INITIAL_AGENT_MODE = "read-only";
  env.NO_BROWSER = "1";
  return env;
}

export function bridgeTransport(bridge: string, cwd: string, env: NodeJS.ProcessEnv): JsonRpcTransport {
  const child = spawn(process.execPath, [bridge], {
    cwd, env, detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const listeners = new Set<(line: string) => void>();
  const exits = new Set<(reason?: string) => void>();
  let open = true;
  let buffer = "";
  function close(reason: string) {
    if (!open) return;
    open = false;
    for (const listener of exits) listener(reason);
  }
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > LIMIT) { child.kill(); close("bridge-output-limit"); return; }
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      for (const listener of listeners) listener(line);
    }
  });
  child.once("error", () => close("bridge-unavailable"));
  child.once("exit", () => close("bridge-exited"));
  child.stdin.on("error", () => close("bridge-input-closed"));
  return {
    send(line) { if (open) child.stdin.write(line); },
    onLine(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onClose(listener) { exits.add(listener); return () => { exits.delete(listener); }; },
    close() {
      if (child.exitCode === null && child.pid) {
        if (process.platform === "win32") {
          const taskkill = join(env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
          const kill = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          kill.on("error", () => child.kill());
        } else {
          try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
        }
      }
      close("bridge-closed");
    },
  };
}
