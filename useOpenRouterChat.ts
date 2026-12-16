import { useCallback, useEffect, useRef, useState } from "react";

export type ChatRole = "user" | "assistant";

export interface ChatAttachment {
  id: string;
  name: string;
  content: string;
  source: "upload" | "project";
}

export interface ToolEvent {
  name: string;
  target?: string;
  status: "ok" | "error";
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  attachments?: Array<{ name: string; source: "upload" | "project" }>;
  toolEvents?: ToolEvent[];
  model?: string;
  createdAt: number;
}

export interface OpenRouterModel {
  id: string;
  label: string;
  contextLength?: number;
  isFree?: boolean;
}

export interface PendingCommandPermission {
  id: string;
  command: string;
}

export interface ModelSwitchNotice {
  from: string;
  to: string;
  reason: string;
}

export interface UseOpenRouterChatOptions {
  apiEndpoint?: string;
  configEndpoint?: string;
  modelsEndpoint?: string;
  filesEndpoint?: string;
  searchEndpoint?: string;
  execEndpoint?: string;
  storageKey?: string;
  defaultModel?: string;
  defaultSystemPrompt?: string;
}

interface ApiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type ApiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ApiToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const DEFAULT_STORAGE_KEY = "openrouter-chat-v1";
const MAX_LOCAL_FILE_BYTES = 1_000_000;
const MAX_TOOL_ROUNDS = 20;
const MAX_MODEL_FALLBACKS = 4;

const FALLBACK_FREE_MODELS = [
  "openrouter/free",
  "google/gemini-2.0-flash-exp:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "deepseek/deepseek-chat-v3-0324:free",
  "qwen/qwen-2.5-coder-32b-instruct:free",
];

function isRateLimitError(status: number, message: string): boolean {
  return (
    status === 429 ||
    /rate[- ]?limit|too many requests|temporarily unavailable|quota exceeded/i.test(message)
  );
}

const FILE_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List all files in the current project folder.",
      parameters: {
        type: "object",
        properties: {
          prefix: {
            type: "string",
            description: "Optional folder prefix to filter results (e.g. 'src/').",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Search for text or code patterns across all files in the project folder.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Text or identifier to search for (case-insensitive).",
          },
          prefix: {
            type: "string",
            description: "Optional folder prefix to limit search.",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a file in the project folder. Optionally pass startLine and endLine to inspect specific lines.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file in the project folder.",
          },
          startLine: {
            type: "number",
            description: "Optional 1-based starting line number.",
          },
          endLine: {
            type: "number",
            description: "Optional 1-based ending line number.",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Surgically replace an exact target string inside an existing project file.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the existing file.",
          },
          target: {
            type: "string",
            description: "Exact existing text to replace.",
          },
          replacement: {
            type: "string",
            description: "New text to replace the target with.",
          },
        },
        required: ["path", "target", "replacement"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file or overwrite an existing file in the project folder.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file in the project folder.",
          },
          content: {
            type: "string",
            description: "Complete file content to write.",
          },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete a file from the project folder.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file to delete.",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "Run a shell command in the project root directory (e.g. bun test, bun install, ls, mkdir). Requires user permission.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Shell command to execute in the project root.",
          },
        },
        required: ["command"],
      },
    },
  },
];

function readStorage<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function formatMessageWithAttachments(
  text: string,
  attachments: ChatAttachment[],
): string {
  if (attachments.length === 0) return text;
  const fileBlocks = attachments
    .map((file) => `--- File: ${file.name} ---\n\`\`\`\n${file.content}\n\`\`\``)
    .join("\n\n");
  return `${fileBlocks}\n\n${text}`;
}

/**
 * Reusable React hook for streaming multi-turn OpenRouter chat with AI project file read/write tools.
 */
export function useOpenRouterChat(options: UseOpenRouterChatOptions = {}) {
  const {
    apiEndpoint = "/api/chat",
    configEndpoint = "/api/chat/config",
    modelsEndpoint = "/api/chat/models",
    filesEndpoint = "/api/chat/files",
    searchEndpoint = "/api/chat/search",
    execEndpoint = "/api/chat/exec",
    storageKey = DEFAULT_STORAGE_KEY,
    defaultModel = "openai/gpt-4o-mini",
    defaultSystemPrompt = "You are an autonomous coding assistant with full read/write access to the project folder and terminal via list_files, search_files, read_file, edit_file, write_file, delete_file, and run_command. When the user reports an error (such as a specific file and line), research the codebase, fix it with edit_file or write_file, and verify with run_command if helpful. When asked to create a project in an empty folder (such as a portfolio), create all needed files directly with write_file.",
  } = options;

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    readStorage<ChatMessage[]>(`${storageKey}:messages`, []),
  );
  const [model, setModel] = useState<string>(() =>
    readStorage<string>(`${storageKey}:model`, defaultModel),
  );
  const [systemPrompt, setSystemPrompt] = useState<string>(() =>
    readStorage<string>(`${storageKey}:systemPrompt`, defaultSystemPrompt),
  );
  const [apiKey, setApiKey] = useState<string>(() =>
    readStorage<string>(`${storageKey}:apiKey`, ""),
  );
  const [enableFileTools, setEnableFileTools] = useState<boolean>(() =>
    readStorage<boolean>(`${storageKey}:enableFileTools`, true),
  );
  const [autoApproveCommands, setAutoApproveCommands] = useState<boolean>(() =>
    readStorage<boolean>(`${storageKey}:autoApproveCommands`, false),
  );
  const [pendingPermission, setPendingPermission] = useState<PendingCommandPermission | null>(null);
  const [switchNotice, setSwitchNotice] = useState<ModelSwitchNotice | null>(null);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [availableModels, setAvailableModels] = useState<OpenRouterModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [hasEnvKey, setHasEnvKey] = useState<boolean | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const attachmentsRef = useRef<ChatAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const autoApproveRef = useRef<boolean>(autoApproveCommands);
  autoApproveRef.current = autoApproveCommands;
  const permissionResolverRef = useRef<((decision: "allow" | "always" | "deny") => void) | null>(
    null,
  );
  const availableModelsRef = useRef<OpenRouterModel[]>(availableModels);
  availableModelsRef.current = availableModels;

  const pickFallbackModel = useCallback((currentModel: string, tried: Set<string>): string | null => {
    const preferFree = currentModel.endsWith(":free") || currentModel === "openrouter/free";
    const catalog = availableModelsRef.current;

    if (preferFree) {
      for (const candidate of FALLBACK_FREE_MODELS) {
        if (!tried.has(candidate) && (catalog.length === 0 || catalog.some((m) => m.id === candidate))) {
          return candidate;
        }
      }
      const anyFree = catalog.find((m) => m.isFree && !tried.has(m.id));
      if (anyFree) return anyFree.id;
    }

    const anyModel = catalog.find((m) => !tried.has(m.id));
    if (anyModel) return anyModel.id;

    for (const candidate of FALLBACK_FREE_MODELS) {
      if (!tried.has(candidate)) return candidate;
    }
    return null;
  }, []);

  useEffect(() => {
    writeStorage(`${storageKey}:messages`, messages);
  }, [messages, storageKey]);

  useEffect(() => {
    writeStorage(`${storageKey}:model`, model);
  }, [model, storageKey]);

  useEffect(() => {
    writeStorage(`${storageKey}:systemPrompt`, systemPrompt);
  }, [systemPrompt, storageKey]);

  useEffect(() => {
    writeStorage(`${storageKey}:apiKey`, apiKey);
  }, [apiKey, storageKey]);

  useEffect(() => {
    writeStorage(`${storageKey}:enableFileTools`, enableFileTools);
  }, [enableFileTools, storageKey]);

  useEffect(() => {
    writeStorage(`${storageKey}:autoApproveCommands`, autoApproveCommands);
  }, [autoApproveCommands, storageKey]);

  const resolvePermission = useCallback((decision: "allow" | "always" | "deny") => {
    if (decision === "always") {
      autoApproveRef.current = true;
      setAutoApproveCommands(true);
    }
    const resolver = permissionResolverRef.current;
    permissionResolverRef.current = null;
    setPendingPermission(null);
    resolver?.(decision);
  }, []);

  useEffect(() => {
    let active = true;
    fetch(configEndpoint)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { hasEnvKey?: boolean; defaultModel?: string } | null) => {
        if (!active || !data) return;
        setHasEnvKey(Boolean(data.hasEnvKey));
        if (data.defaultModel && !window.localStorage.getItem(`${storageKey}:model`)) {
          setModel(data.defaultModel);
        }
      })
      .catch(() => {
        if (active) setHasEnvKey(false);
      });
    return () => {
      active = false;
    };
  }, [configEndpoint, storageKey]);

  const refreshModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const headers: Record<string, string> = {};
      if (apiKey.trim()) {
        headers["x-openrouter-key"] = apiKey.trim();
      }
      const res = await fetch(modelsEndpoint, { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { models?: OpenRouterModel[] };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setAvailableModels(data.models);
      }
    } catch {
      // Keep fallback models if offline or endpoint not mounted
    } finally {
      setModelsLoading(false);
    }
  }, [apiKey, modelsEndpoint]);

  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);

  const loadProjectFiles = useCallback(async () => {
    try {
      const res = await fetch(filesEndpoint);
      if (!res.ok) return;
      const data = (await res.json()) as { files?: string[] };
      if (Array.isArray(data.files)) {
        setProjectFiles(data.files);
      }
    } catch {
      // Host may not expose /api/chat/files
    }
  }, [filesEndpoint]);

  const readProjectFile = useCallback(
    async (filePath: string): Promise<{ path: string; content: string } | null> => {
      const target = filePath.trim();
      if (!target) return null;
      setError(null);
      try {
        const res = await fetch(`${filesEndpoint}?path=${encodeURIComponent(target)}`);
        const data = (await res.json()) as { path?: string; content?: string; error?: string };
        if (!res.ok || typeof data.content !== "string") {
          throw new Error(data.error || `Could not read ${target}`);
        }
        return { path: data.path || target, content: data.content };
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to read project file.");
        return null;
      }
    },
    [filesEndpoint],
  );

  const attachProjectFile = useCallback(
    async (filePath: string) => {
      const result = await readProjectFile(filePath);
      if (!result) return;
      setAttachments((prev) => [
        ...prev.filter((a) => !(a.source === "project" && a.name === result.path)),
        {
          id: createId(),
          name: result.path,
          content: result.content,
          source: "project",
        },
      ]);
    },
    [readProjectFile],
  );

  const writeProjectFile = useCallback(
    async (
      filePath: string,
      content: string,
    ): Promise<{ ok: boolean; path?: string; error?: string }> => {
      const target = filePath.trim();
      if (!target) {
        const msg = "File path is required.";
        setError(msg);
        return { ok: false, error: msg };
      }
      setError(null);
      try {
        const res = await fetch(filesEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: target, content }),
        });
        const data = (await res.json()) as { path?: string; error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Could not write ${target}`);
        }
        await loadProjectFiles();
        return { ok: true, path: data.path || target };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to write project file.";
        setError(msg);
        return { ok: false, error: msg };
      }
    },
    [filesEndpoint, loadProjectFiles],
  );

  const attachLocalFiles = useCallback(async (fileList: FileList | File[]) => {
    setError(null);
    const files = Array.from(fileList);
    for (const file of files) {
      if (file.size > MAX_LOCAL_FILE_BYTES) {
        setError(`"${file.name}" exceeds ${MAX_LOCAL_FILE_BYTES / 1000} KB limit.`);
        continue;
      }
      try {
        const content = await file.text();
        setAttachments((prev) => [
          ...prev,
          {
            id: createId(),
            name: file.name,
            content,
            source: "upload",
          },
        ]);
      } catch {
        setError(`Could not read "${file.name}".`);
      }
    }
  }, []);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const stop = useCallback(() => {
    if (permissionResolverRef.current) {
      permissionResolverRef.current("deny");
      permissionResolverRef.current = null;
      setPendingPermission(null);
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  }, []);

  const clearChat = useCallback(() => {
    stop();
    setMessages([]);
    setAttachments([]);
    setError(null);
  }, [stop]);

  const executeFileTool = useCallback(
    async (
      name: string,
      rawArgs: string,
    ): Promise<{ output: string; event: ToolEvent }> => {
      let args: Record<string, unknown> = {};
      try {
        args = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
      } catch {
        return {
          output: JSON.stringify({ error: "Invalid tool arguments JSON." }),
          event: { name, status: "error" },
        };
      }

      if (name === "list_files") {
        const prefix = typeof args.prefix === "string" ? args.prefix.trim() : "";
        const res = await fetch(filesEndpoint);
        const data = (await res.json()) as { files?: string[]; error?: string };
        if (!res.ok || !Array.isArray(data.files)) {
          return {
            output: JSON.stringify({ error: data.error || "Failed to list files." }),
            event: { name, target: prefix || ".", status: "error" },
          };
        }
        const files = prefix ? data.files.filter((f) => f.startsWith(prefix)) : data.files;
        setProjectFiles(data.files);
        return {
          output: JSON.stringify({ files }),
          event: { name, target: `${files.length} files`, status: "ok" },
        };
      }

      if (name === "search_files") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        const prefix = typeof args.prefix === "string" ? args.prefix.trim() : "";
        const params = new URLSearchParams({ q: query });
        if (prefix) params.set("prefix", prefix);
        const res = await fetch(`${searchEndpoint}?${params.toString()}`);
        const data = (await res.json()) as {
          matches?: Array<{ path: string; line: number; text: string }>;
          error?: string;
        };
        if (!res.ok || !Array.isArray(data.matches)) {
          return {
            output: JSON.stringify({ error: data.error || "Search failed." }),
            event: { name, target: query, status: "error" },
          };
        }
        return {
          output: JSON.stringify({ matches: data.matches }),
          event: { name, target: `${query} (${data.matches.length})`, status: "ok" },
        };
      }

      if (name === "read_file") {
        const filePath = typeof args.path === "string" ? args.path.trim() : "";
        const params = new URLSearchParams({ path: filePath });
        if (typeof args.startLine === "number" && args.startLine > 0) {
          params.set("startLine", String(args.startLine));
        }
        if (typeof args.endLine === "number" && args.endLine > 0) {
          params.set("endLine", String(args.endLine));
        }
        const res = await fetch(`${filesEndpoint}?${params.toString()}`);
        const data = (await res.json()) as { path?: string; content?: string; error?: string };
        if (!res.ok || typeof data.content !== "string") {
          return {
            output: JSON.stringify({ error: data.error || `Failed to read ${filePath}` }),
            event: { name, target: filePath, status: "error" },
          };
        }
        return {
          output: JSON.stringify({ path: data.path || filePath, content: data.content }),
          event: { name, target: data.path || filePath, status: "ok" },
        };
      }

      if (name === "edit_file") {
        const filePath = typeof args.path === "string" ? args.path.trim() : "";
        const target = typeof args.target === "string" ? args.target : "";
        const replacement = typeof args.replacement === "string" ? args.replacement : "";
        const res = await fetch(filesEndpoint, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: filePath, target, replacement }),
        });
        const data = (await res.json()) as { path?: string; size?: number; error?: string };
        if (!res.ok) {
          return {
            output: JSON.stringify({ error: data.error || `Failed to edit ${filePath}` }),
            event: { name, target: filePath, status: "error" },
          };
        }
        void loadProjectFiles();
        return {
          output: JSON.stringify({ ok: true, path: data.path || filePath, size: data.size }),
          event: { name, target: data.path || filePath, status: "ok" },
        };
      }

      if (name === "write_file") {
        const filePath = typeof args.path === "string" ? args.path.trim() : "";
        const content = typeof args.content === "string" ? args.content : "";
        const res = await fetch(filesEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: filePath, content }),
        });
        const data = (await res.json()) as { path?: string; size?: number; error?: string };
        if (!res.ok) {
          return {
            output: JSON.stringify({ error: data.error || `Failed to write ${filePath}` }),
            event: { name, target: filePath, status: "error" },
          };
        }
        void loadProjectFiles();
        return {
          output: JSON.stringify({ ok: true, path: data.path || filePath, size: data.size }),
          event: { name, target: data.path || filePath, status: "ok" },
        };
      }

      if (name === "delete_file") {
        const filePath = typeof args.path === "string" ? args.path.trim() : "";
        const res = await fetch(`${filesEndpoint}?path=${encodeURIComponent(filePath)}`, {
          method: "DELETE",
        });
        const data = (await res.json()) as { deleted?: string; error?: string };
        if (!res.ok) {
          return {
            output: JSON.stringify({ error: data.error || `Failed to delete ${filePath}` }),
            event: { name, target: filePath, status: "error" },
          };
        }
        void loadProjectFiles();
        return {
          output: JSON.stringify({ ok: true, deleted: data.deleted || filePath }),
          event: { name, target: data.deleted || filePath, status: "ok" },
        };
      }

      if (name === "run_command") {
        const command = typeof args.command === "string" ? args.command.trim() : "";
        if (!command) {
          return {
            output: JSON.stringify({ error: "Command string is required." }),
            event: { name, status: "error" },
          };
        }

        if (!autoApproveRef.current) {
          const decision = await new Promise<"allow" | "always" | "deny">((resolve) => {
            permissionResolverRef.current = resolve;
            setPendingPermission({ id: createId(), command });
          });
          if (decision === "deny") {
            return {
              output: JSON.stringify({ error: "User denied permission to run this command." }),
              event: { name, target: `${command} (denied)`, status: "error" },
            };
          }
        }

        const res = await fetch(execEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command }),
        });
        const data = (await res.json()) as {
          exitCode?: number | null;
          stdout?: string;
          stderr?: string;
          timedOut?: boolean;
          error?: string;
        };
        if (!res.ok) {
          return {
            output: JSON.stringify({ error: data.error || "Command execution failed." }),
            event: { name, target: command, status: "error" },
          };
        }
        void loadProjectFiles();
        return {
          output: JSON.stringify(data),
          event: {
            name,
            target: `${command} (exit ${data.exitCode ?? "?"})`,
            status: data.exitCode === 0 ? "ok" : "error",
          },
        };
      }

      return {
        output: JSON.stringify({ error: `Unknown tool: ${name}` }),
        event: { name, status: "error" },
      };
    },
    [execEndpoint, filesEndpoint, loadProjectFiles, searchEndpoint],
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const content = rawText.trim();
      const pendingAttachments = attachmentsRef.current;
      if ((!content && pendingAttachments.length === 0) || isStreaming) return;

      setError(null);
      const displayText = content || "Please review the attached file(s).";
      const apiContent = formatMessageWithAttachments(displayText, pendingAttachments);

      const userMessage: ChatMessage = {
        id: createId(),
        role: "user",
        content: displayText,
        attachments: pendingAttachments.map((a) => ({ name: a.name, source: a.source })),
        createdAt: Date.now(),
      };
      const assistantId = createId();
      const assistantPlaceholder: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        toolEvents: [],
        model,
        createdAt: Date.now(),
      };

      const apiMessages: ApiMessage[] = [
        ...(systemPrompt.trim() ? [{ role: "system" as const, content: systemPrompt.trim() }] : []),
        ...messagesRef.current.map((m) => ({ role: m.role, content: m.content })),
        { role: "user" as const, content: apiContent },
      ];

      setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);
      setAttachments([]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        let activeModel = model;
        let allowTools = enableFileTools;
        const triedModels = new Set<string>([activeModel]);

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const res = await fetch(apiEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              messages: apiMessages,
              model: activeModel,
              apiKey: apiKey.trim() || undefined,
              stream: true,
              ...(allowTools ? { tools: FILE_TOOLS, tool_choice: "auto" } : {}),
            }),
            signal: controller.signal,
          });

          if (!res.ok) {
            let errMsg = `Request failed (${res.status})`;
            try {
              const errJson = (await res.json()) as { error?: string };
              if (errJson?.error) errMsg = errJson.error;
            } catch {
              // keep default status message
            }
            if (isRateLimitError(res.status, errMsg) && triedModels.size < MAX_MODEL_FALLBACKS) {
              const nextModel = pickFallbackModel(activeModel, triedModels);
              if (nextModel) {
                triedModels.add(nextModel);
                setSwitchNotice({ from: activeModel, to: nextModel, reason: errMsg });
                activeModel = nextModel;
                setModel(nextModel);
                setMessages((prev) =>
                  prev.map((m) => (m.id === assistantId ? { ...m, model: nextModel } : m)),
                );
                continue;
              }
            }
            if (
              allowTools &&
              (res.status === 400 ||
                res.status === 404 ||
                res.status === 422 ||
                /tool|function|support|provider returned error/i.test(errMsg))
            ) {
              allowTools = false;
              continue;
            }
            throw new Error(errMsg);
          }

          if (!res.body) {
            throw new Error("Empty response stream from server.");
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let roundContent = "";
          const toolCallMap = new Map<
            number,
            { id: string; name: string; arguments: string }
          >();

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line || !line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (payload === "[DONE]") continue;

              try {
                const parsed = JSON.parse(payload) as {
                  choices?: Array<{
                    delta?: {
                      content?: string;
                      tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        function?: { name?: string; arguments?: string };
                      }>;
                    };
                  }>;
                  error?: { message?: string; metadata?: { raw?: string; provider_name?: string } };
                };
                if (parsed.error?.message) {
                  const raw = parsed.error.metadata?.raw;
                  const provider = parsed.error.metadata?.provider_name;
                  const detail = raw
                    ? `${parsed.error.message}${provider ? ` (${provider})` : ""}: ${raw}`
                    : parsed.error.message;
                  throw new Error(detail);
                }

                const delta = parsed.choices?.[0]?.delta;
                if (delta?.content) {
                  roundContent += delta.content;
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId ? { ...m, content: m.content + delta.content } : m,
                    ),
                  );
                }

                if (Array.isArray(delta?.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    const idx = tc.index ?? 0;
                    const existing = toolCallMap.get(idx) ?? {
                      id: tc.id || `call_${idx}_${Date.now()}`,
                      name: "",
                      arguments: "",
                    };
                    if (tc.id) existing.id = tc.id;
                    if (tc.function?.name) existing.name += tc.function.name;
                    if (tc.function?.arguments) existing.arguments += tc.function.arguments;
                    toolCallMap.set(idx, existing);
                  }
                }
              } catch (parseErr) {
                if (parseErr instanceof Error && payload.includes('"error"')) {
                  throw parseErr;
                }
              }
            }
          }

          if (toolCallMap.size === 0) {
            break;
          }

          const toolCalls: ApiToolCall[] = Array.from(toolCallMap.entries())
            .sort(([a], [b]) => a - b)
            .map(([, tc]) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: tc.arguments },
            }));

          apiMessages.push({
            role: "assistant",
            content: roundContent || null,
            tool_calls: toolCalls,
          });

          for (const tc of toolCalls) {
            const { output, event } = await executeFileTool(tc.function.name, tc.function.arguments);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolEvents: [...(m.toolEvents ?? []), event] }
                  : m,
              ),
            );
            apiMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: output,
            });
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const message = err instanceof Error ? err.message : "Something went wrong.";
        setError(message);
        setMessages((prev) =>
          prev.filter(
            (m) =>
              !(
                m.id === assistantId &&
                m.content.trim() === "" &&
                (!m.toolEvents || m.toolEvents.length === 0)
              ),
          ),
        );
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [apiEndpoint, apiKey, enableFileTools, executeFileTool, isStreaming, model, pickFallbackModel, systemPrompt],
  );

  const dismissSwitchNotice = useCallback(() => setSwitchNotice(null), []);

  const isConfigured = Boolean(hasEnvKey || apiKey.trim());

  return {
    messages,
    model,
    setModel,
    systemPrompt,
    setSystemPrompt,
    apiKey,
    setApiKey,
    enableFileTools,
    setEnableFileTools,
    autoApproveCommands,
    setAutoApproveCommands,
    pendingPermission,
    resolvePermission,
    switchNotice,
    dismissSwitchNotice,
    attachments,
    projectFiles,
    availableModels,
    modelsLoading,
    refreshModels,
    loadProjectFiles,
    readProjectFile,
    attachProjectFile,
    writeProjectFile,
    attachLocalFiles,
    removeAttachment,
    hasEnvKey,
    isConfigured,
    isStreaming,
    error,
    sendMessage,
    stop,
    clearChat,
  };
}
