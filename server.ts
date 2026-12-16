import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

export interface ChatRequestBody {
  messages?: ChatMessage[];
  model?: string;
  apiKey?: string;
  stream?: boolean;
  tools?: unknown[];
  tool_choice?: unknown;
}

export interface ChatHandlerOptions {
  apiKey?: string;
  defaultModel?: string;
  projectRoot?: string;
  maxFileBytes?: number;
}

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENROUTER_USER_MODELS_URL = "https://openrouter.ai/api/v1/models/user";
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
]);

function isBlockedFile(relativePath: string): boolean {
  const normalized = relativePath.split(path.sep).join("/");
  const base = path.basename(normalized);
  if (base === ".env" || base.startsWith(".env.")) return true;
  const firstSegment = normalized.split("/")[0];
  return firstSegment === ".git" || firstSegment === "node_modules";
}

async function listProjectFiles(rootDir: string, limit = 2000): Promise<string[]> {
  const results: string[] = [];

  async function walk(currentDir: string) {
    if (results.length >= limit) return;
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (IGNORED_DIRS.has(entry.name)) continue;

      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath);

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && !isBlockedFile(relPath)) {
        results.push(relPath.split(path.sep).join("/"));
      }
    }
  }

  await walk(rootDir);
  return results.sort();
}

/**
 * Framework-agnostic Web Standard Request/Response handler for:
 * - GET  /api/chat/config
 * - GET  /api/chat/models
 * - GET  /api/chat/files[?path=...]
 * - POST /api/chat/exec
 * - POST /api/chat
 */
export async function handleChatRequest(
  req: Request,
  options: ChatHandlerOptions = {},
): Promise<Response | null> {
  const url = new URL(req.url);
  const envKey = options.apiKey ?? process.env.OPENROUTER_API_KEY?.trim() ?? "";
  const defaultModel =
    options.defaultModel ?? process.env.OPENROUTER_MODEL?.trim() ?? "openai/gpt-4o-mini";
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const maxFileBytes = options.maxFileBytes ?? 1_000_000;

  if (url.pathname === "/api/chat/config" && req.method === "GET") {
    return Response.json({
      hasEnvKey: Boolean(envKey),
      defaultModel,
    });
  }

  if (url.pathname === "/api/chat/models" && req.method === "GET") {
    try {
      const requestKey = req.headers.get("x-openrouter-key")?.trim() || envKey;
      const headers: Record<string, string> = {};
      if (requestKey) {
        headers.Authorization = `Bearer ${requestKey}`;
      }

      // When an API key is provided, prefer /models/user (models enabled for that key)
      // and fall back to the full /models catalog if needed.
      let upstream = requestKey
        ? await fetch(OPENROUTER_USER_MODELS_URL, { headers, signal: req.signal })
        : await fetch(OPENROUTER_MODELS_URL, { headers, signal: req.signal });

      if (requestKey && !upstream.ok) {
        upstream = await fetch(OPENROUTER_MODELS_URL, { headers, signal: req.signal });
      }

      if (!upstream.ok) {
        return Response.json(
          { error: `Failed to fetch OpenRouter models (${upstream.status})` },
          { status: upstream.status },
        );
      }
      const payload = (await upstream.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          context_length?: number;
          pricing?: { prompt?: string; completion?: string };
        }>;
      };
      const models = (payload.data ?? [])
        .filter((m): m is { id: string; name?: string; context_length?: number; pricing?: { prompt?: string; completion?: string } } =>
          Boolean(m.id),
        )
        .map((m) => ({
          id: m.id,
          label: m.name || m.id,
          contextLength: m.context_length,
          isFree: m.pricing?.prompt === "0" && m.pricing?.completion === "0",
        }))
        .sort((a, b) => {
          if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
          return a.label.localeCompare(b.label);
        });

      return Response.json({ models });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load models.";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  if (url.pathname === "/api/chat/files" && req.method === "GET") {
    const requestedPath = url.searchParams.get("path")?.trim();
    try {
      if (!requestedPath) {
        const files = await listProjectFiles(projectRoot);
        return Response.json({ files });
      }

      const resolved = path.resolve(projectRoot, requestedPath);
      if (resolved !== projectRoot && !resolved.startsWith(projectRoot + path.sep)) {
        return Response.json({ error: "Access outside project root is denied." }, { status: 403 });
      }

      const relPath = path.relative(projectRoot, resolved).split(path.sep).join("/");
      if (isBlockedFile(relPath)) {
        return Response.json({ error: "Reading .env files is not allowed." }, { status: 403 });
      }

      const info = await stat(resolved);
      if (!info.isFile()) {
        return Response.json({ error: "Target is not a file." }, { status: 400 });
      }
      if (info.size > maxFileBytes) {
        return Response.json(
          { error: `File is too large (${info.size} bytes; max ${maxFileBytes}).` },
          { status: 413 },
        );
      }

      const content = await readFile(resolved, "utf8");
      const startLine = Number(url.searchParams.get("startLine") || 0);
      const endLine = Number(url.searchParams.get("endLine") || 0);

      if (startLine > 0 || endLine > 0) {
        const lines = content.split("\n");
        const from = Math.max(1, startLine || 1);
        const to = Math.min(lines.length, endLine || lines.length);
        const numbered = lines
          .slice(from - 1, to)
          .map((line, idx) => `${from + idx}: ${line}`)
          .join("\n");
        return Response.json({
          path: relPath,
          content: numbered,
          startLine: from,
          endLine: to,
          totalLines: lines.length,
          size: info.size,
        });
      }

      return Response.json({ path: relPath, content, size: info.size });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to read file.";
      return Response.json({ error: message }, { status: 404 });
    }
  }

  if (url.pathname === "/api/chat/search" && req.method === "GET") {
    const query = url.searchParams.get("q")?.trim();
    if (!query) {
      return Response.json({ error: "Query parameter q is required." }, { status: 400 });
    }
    const prefix = url.searchParams.get("prefix")?.trim() || "";
    try {
      const files = await listProjectFiles(projectRoot);
      const targets = prefix ? files.filter((f) => f.startsWith(prefix)) : files;
      const matches: Array<{ path: string; line: number; text: string }> = [];
      const needle = query.toLowerCase();

      for (const relPath of targets) {
        if (matches.length >= 100) break;
        const resolved = path.resolve(projectRoot, relPath);
        try {
          const info = await stat(resolved);
          if (info.size > maxFileBytes) continue;
          const text = await readFile(resolved, "utf8");
          const lines = text.split("\n");
          for (let i = 0; i < lines.length; i++) {
            const lineText = lines[i] ?? "";
            if (lineText.toLowerCase().includes(needle)) {
              matches.push({ path: relPath, line: i + 1, text: lineText.trim().slice(0, 200) });
              if (matches.length >= 100) break;
            }
          }
        } catch {
          // Skip unreadable/binary files
        }
      }
      return Response.json({ matches });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Search failed.";
      return Response.json({ error: message }, { status: 500 });
    }
  }

  if (url.pathname === "/api/chat/files" && req.method === "PATCH") {
    let body: { path?: string; target?: string; replacement?: string };
    try {
      body = (await req.json()) as { path?: string; target?: string; replacement?: string };
    } catch {
      return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
    }

    const requestedPath = body.path?.trim();
    if (!requestedPath || typeof body.target !== "string" || typeof body.replacement !== "string") {
      return Response.json(
        { error: "path, target, and replacement strings are required." },
        { status: 400 },
      );
    }

    try {
      const resolved = path.resolve(projectRoot, requestedPath);
      if (resolved === projectRoot || !resolved.startsWith(projectRoot + path.sep)) {
        return Response.json({ error: "Access outside project root is denied." }, { status: 403 });
      }
      const relPath = path.relative(projectRoot, resolved).split(path.sep).join("/");
      if (isBlockedFile(relPath)) {
        return Response.json(
          { error: "Editing .env, .git, or node_modules files is not allowed." },
          { status: 403 },
        );
      }

      const existing = await readFile(resolved, "utf8");
      if (!existing.includes(body.target)) {
        return Response.json(
          { error: `Target text not found in ${relPath}.` },
          { status: 400 },
        );
      }
      const updated = existing.replace(body.target, body.replacement);
      await writeFile(resolved, updated, "utf8");
      return Response.json({ path: relPath, size: Buffer.byteLength(updated, "utf8") });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to edit file.";
      return Response.json({ error: message }, { status: 500 });
    }
  }

  if (url.pathname === "/api/chat/files" && req.method === "DELETE") {
    const requestedPath = url.searchParams.get("path")?.trim();
    if (!requestedPath) {
      return Response.json({ error: "File path is required." }, { status: 400 });
    }
    try {
      const resolved = path.resolve(projectRoot, requestedPath);
      if (resolved === projectRoot || !resolved.startsWith(projectRoot + path.sep)) {
        return Response.json({ error: "Access outside project root is denied." }, { status: 403 });
      }
      const relPath = path.relative(projectRoot, resolved).split(path.sep).join("/");
      if (isBlockedFile(relPath)) {
        return Response.json(
          { error: "Deleting .env, .git, or node_modules files is not allowed." },
          { status: 403 },
        );
      }
      await unlink(resolved);
      return Response.json({ deleted: relPath });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete file.";
      return Response.json({ error: message }, { status: 404 });
    }
  }

  if (url.pathname === "/api/chat/files" && (req.method === "POST" || req.method === "PUT")) {
    let body: { path?: string; content?: string };
    try {
      body = (await req.json()) as { path?: string; content?: string };
    } catch {
      return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
    }

    const requestedPath = body.path?.trim();
    if (!requestedPath) {
      return Response.json({ error: "File path is required." }, { status: 400 });
    }
    if (typeof body.content !== "string") {
      return Response.json({ error: "File content string is required." }, { status: 400 });
    }

    const byteLength = Buffer.byteLength(body.content, "utf8");
    if (byteLength > maxFileBytes) {
      return Response.json(
        { error: `Content is too large (${byteLength} bytes; max ${maxFileBytes}).` },
        { status: 413 },
      );
    }

    try {
      const resolved = path.resolve(projectRoot, requestedPath);
      if (resolved === projectRoot || !resolved.startsWith(projectRoot + path.sep)) {
        return Response.json({ error: "Access outside project root is denied." }, { status: 403 });
      }

      const relPath = path.relative(projectRoot, resolved).split(path.sep).join("/");
      if (isBlockedFile(relPath)) {
        return Response.json(
          { error: "Writing .env, .git, or node_modules files is not allowed." },
          { status: 403 },
        );
      }

      await mkdir(path.dirname(resolved), { recursive: true });
      await writeFile(resolved, body.content, "utf8");
      return Response.json({ path: relPath, size: byteLength });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to write file.";
      return Response.json({ error: message }, { status: 500 });
    }
  }

  if (url.pathname === "/api/chat/exec" && req.method === "POST") {
    let body: { command?: string; timeoutMs?: number };
    try {
      body = (await req.json()) as { command?: string; timeoutMs?: number };
    } catch {
      return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
    }

    const command = body.command?.trim();
    if (!command) {
      return Response.json({ error: "Command string is required." }, { status: 400 });
    }

    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 30_000, 1_000), 120_000);

    try {
      const result = await new Promise<{
        exitCode: number | null;
        stdout: string;
        stderr: string;
        timedOut: boolean;
      }>((resolve, reject) => {
        const child = spawn(command, {
          cwd: projectRoot,
          shell: true,
          env: process.env,
        });

        let stdout = "";
        let stderr = "";
        let timedOut = false;
        const maxChars = 50_000;

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, timeoutMs);

        child.stdout.on("data", (chunk: Buffer) => {
          if (stdout.length < maxChars) {
            stdout += chunk.toString("utf8").slice(0, maxChars - stdout.length);
          }
        });

        child.stderr.on("data", (chunk: Buffer) => {
          if (stderr.length < maxChars) {
            stderr += chunk.toString("utf8").slice(0, maxChars - stderr.length);
          }
        });

        child.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ exitCode: code, stdout, stderr, timedOut });
        });
      });

      return Response.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to execute command.";
      return Response.json({ error: message }, { status: 500 });
    }
  }

  if (url.pathname === "/api/chat" && req.method === "POST") {
    let body: ChatRequestBody;
    try {
      body = (await req.json()) as ChatRequestBody;
    } catch {
      return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
    }

    const apiKey = body.apiKey?.trim() || envKey;
    if (!apiKey) {
      return Response.json(
        {
          error:
            "OpenRouter API key is missing. Set OPENROUTER_API_KEY in .env or enter your key in Settings.",
        },
        { status: 400 },
      );
    }

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return Response.json({ error: "Messages array is required." }, { status: 400 });
    }

    const model = body.model?.trim() || defaultModel;
    const stream = body.stream ?? true;

    try {
      const upstream = await fetch(OPENROUTER_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": req.headers.get("origin") || "http://localhost:3000",
          "X-Title": "Reusable OpenRouter Chat",
        },
        body: JSON.stringify({
          model,
          messages: body.messages,
          stream,
          ...(Array.isArray(body.tools) && body.tools.length > 0 ? { tools: body.tools } : {}),
          ...(body.tool_choice !== undefined ? { tool_choice: body.tool_choice } : {}),
        }),
        signal: req.signal,
      });

      if (!upstream.ok) {
        const errorText = await upstream.text();
        let message = `OpenRouter error (${upstream.status})`;
        try {
          const parsed = JSON.parse(errorText);
          const baseMsg = parsed?.error?.message || parsed?.message || message;
          const rawDetail = parsed?.error?.metadata?.raw;
          const providerName = parsed?.error?.metadata?.provider_name;
          message = rawDetail
            ? `${baseMsg}${providerName ? ` (${providerName})` : ""}: ${rawDetail}`
            : providerName
              ? `${baseMsg} (${providerName})`
              : baseMsg;
        } catch {
          if (errorText) message = errorText;
        }
        return Response.json({ error: message }, { status: upstream.status });
      }

      if (stream && upstream.body) {
        return new Response(upstream.body, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
          },
        });
      }

      const data = await upstream.json();
      return Response.json(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return new Response(null, { status: 499 });
      }
      const message = err instanceof Error ? err.message : "Failed to reach OpenRouter.";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  return null;
}

