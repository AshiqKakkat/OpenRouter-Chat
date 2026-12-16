import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  useOpenRouterChat,
  type OpenRouterModel,
  type UseOpenRouterChatOptions,
} from "./useOpenRouterChat";

export type ModelOption = OpenRouterModel;

export const DEFAULT_OPENROUTER_MODELS: ModelOption[] = [
  { id: "openai/gpt-4o-mini", label: "GPT-4o Mini" },
  { id: "openai/gpt-4o", label: "GPT-4o" },
  { id: "anthropic/claude-3.5-sonnet", label: "Claude 3.5 Sonnet" },
  { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash" },
  { id: "meta-llama/llama-3.3-70b-instruct", label: "Llama 3.3 70B" },
  { id: "deepseek/deepseek-chat", label: "DeepSeek Chat" },
];

const STARTER_PROMPTS = [
  "Summarize the attached file",
  "Write a TypeScript debounce helper with types",
  "Give me 3 concise tips for clean React state",
];

export interface OpenRouterChatProps extends UseOpenRouterChatOptions {
  title?: string;
  models?: ModelOption[];
  placeholder?: string;
}

/**
 * Portable, reusable OpenRouter chat component with streaming, model switching,
 * settings, and local/project file reading.
 */
export function OpenRouterChat({
  title = "OpenRouter Chat",
  models = DEFAULT_OPENROUTER_MODELS,
  placeholder = "Ask anything… (Enter to send, Shift+Enter for new line)",
  ...hookOptions
}: OpenRouterChatProps) {
  const {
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
  } = useOpenRouterChat(hookOptions);

  const [input, setInput] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [showProjectFiles, setShowProjectFiles] = useState(false);
  const [selectedProjectFile, setSelectedProjectFile] = useState("");
  const [writePath, setWritePath] = useState("");
  const [writeContent, setWriteContent] = useState("");
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [customModel, setCustomModel] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const logEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const modelSelectId = useId();
  const modelFilterId = useId();
  const apiKeyInputId = useId();
  const systemPromptId = useId();
  const customModelId = useId();
  const projectFileSelectId = useId();
  const writePathId = useId();
  const writeContentId = useId();
  const fileToolsToggleId = useId();
  const autoApproveId = useId();

  const allModels = availableModels.length > 0 ? availableModels : models;
  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    const list = !q
      ? allModels
      : allModels.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            m.label.toLowerCase().includes(q) ||
            (q === "free" && m.isFree),
        );
    return [...list].sort((a, b) => {
      if (Boolean(a.isFree) !== Boolean(b.isFree)) return a.isFree ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [allModels, modelFilter]);

  const freeModels = useMemo(() => filteredModels.filter((m) => m.isFree), [filteredModels]);
  const paidModels = useMemo(() => filteredModels.filter((m) => !m.isFree), [filteredModels]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isStreaming]);

  useEffect(() => {
    if (hasEnvKey === false && !apiKey.trim()) {
      setShowSettings(true);
    }
  }, [hasEnvKey, apiKey]);

  const handleToggleProjectFiles = () => {
    const next = !showProjectFiles;
    setShowProjectFiles(next);
    if (next && projectFiles.length === 0) {
      void loadProjectFiles();
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void attachLocalFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if ((!input.trim() && attachments.length === 0) || isStreaming) return;
    const text = input;
    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    await sendMessage(text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleCopy = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const isKnownModel = allModels.some((m) => m.id === model);

  return (
    <section className="chat-shell" aria-label={title}>
      <header className="chat-header">
        <div className="chat-title-group">
          <h1 className="chat-title">{title}</h1>
          <span
            className={`status-pill ${isConfigured ? "status-ready" : "status-missing"}`}
            title={
              hasEnvKey
                ? "Using OPENROUTER_API_KEY from .env"
                : apiKey.trim()
                  ? "Using API key from browser settings"
                  : "No OpenRouter API key configured"
            }
          >
            {hasEnvKey ? ".env key active" : apiKey.trim() ? "Custom key active" : "Key required"}
          </span>
        </div>

        <div className="chat-controls">
          <label htmlFor={modelFilterId} className="sr-only">
            Filter models
          </label>
          <input
            id={modelFilterId}
            type="search"
            className="chat-input model-filter-input"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            placeholder={modelsLoading ? "Loading models…" : `Filter ${allModels.length} models…`}
          />
          <label htmlFor={modelSelectId} className="sr-only">
            Model
          </label>
          <select
            id={modelSelectId}
            className="chat-select model-select"
            value={isKnownModel ? model : "__custom__"}
            onChange={(e) => {
              if (e.target.value !== "__custom__") {
                setModel(e.target.value);
              } else {
                setShowSettings(true);
              }
            }}
          >
            {freeModels.length > 0 && (
              <optgroup label={`Free Models (${freeModels.length})`}>
                {freeModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} (free)
                  </option>
                ))}
              </optgroup>
            )}
            {paidModels.length > 0 && (
              <optgroup label={freeModels.length > 0 ? `Other Models (${paidModels.length})` : "Models"}>
                {paidModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </optgroup>
            )}
            {!isKnownModel && <option value="__custom__">Custom ({model})</option>}
            {filteredModels.length === 0 && (
              <option value="__custom__" disabled>
                No models match "{modelFilter}"
              </option>
            )}
          </select>

          <button
            type="button"
            className="chat-btn chat-btn-secondary"
            aria-expanded={showProjectFiles}
            onClick={handleToggleProjectFiles}
          >
            Files
          </button>

          <button
            type="button"
            className="chat-btn chat-btn-secondary"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((s) => !s)}
          >
            {showSettings ? "Hide Settings" : "Settings"}
          </button>

          <button
            type="button"
            className="chat-btn chat-btn-secondary"
            onClick={clearChat}
            disabled={messages.length === 0 && attachments.length === 0 && !error}
          >
            New Chat
          </button>
        </div>
      </header>

      {showProjectFiles && (
        <div className="chat-settings" role="region" aria-label="Read and write project files">
          <div className="setting-field">
            <label htmlFor={projectFileSelectId}>
              Read File from Project{" "}
              <span className="setting-hint">(attach to chat or load into editor below)</span>
            </label>
            <div className="key-input-row">
              <select
                id={projectFileSelectId}
                className="chat-select"
                style={{ flex: 1 }}
                value={selectedProjectFile}
                onChange={(e) => setSelectedProjectFile(e.target.value)}
              >
                <option value="">Select a project file…</option>
                {projectFiles.map((filePath) => (
                  <option key={filePath} value={filePath}>
                    {filePath}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="chat-btn chat-btn-secondary"
                onClick={() => void loadProjectFiles()}
              >
                Refresh
              </button>
              <button
                type="button"
                className="chat-btn chat-btn-secondary"
                disabled={!selectedProjectFile}
                onClick={() => {
                  if (selectedProjectFile) {
                    void readProjectFile(selectedProjectFile).then((res) => {
                      if (res) {
                        setWritePath(res.path);
                        setWriteContent(res.content);
                        setSaveNotice(null);
                      }
                    });
                  }
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="chat-btn chat-btn-primary"
                disabled={!selectedProjectFile}
                onClick={() => {
                  if (selectedProjectFile) {
                    void attachProjectFile(selectedProjectFile);
                  }
                }}
              >
                Attach
              </button>
            </div>
          </div>

          <div className="setting-field">
            <label htmlFor={writePathId}>
              Write File to Project{" "}
              <span className="setting-hint">(creates or overwrites file in project folder)</span>
            </label>
            <div className="key-input-row">
              <input
                id={writePathId}
                type="text"
                className="chat-input"
                value={writePath}
                onChange={(e) => {
                  setWritePath(e.target.value);
                  setSaveNotice(null);
                }}
                placeholder="e.g. src/notes.md"
              />
              <button
                type="button"
                className="chat-btn chat-btn-primary"
                disabled={!writePath.trim()}
                onClick={() => {
                  void writeProjectFile(writePath, writeContent).then((res) => {
                    if (res.ok && res.path) {
                      setSaveNotice(`Saved ${res.path}`);
                      setSelectedProjectFile(res.path);
                    }
                  });
                }}
              >
                Save File
              </button>
            </div>
            <label htmlFor={writeContentId} className="sr-only">
              File content
            </label>
            <textarea
              id={writeContentId}
              className="chat-input chat-system-input"
              rows={4}
              value={writeContent}
              onChange={(e) => {
                setWriteContent(e.target.value);
                setSaveNotice(null);
              }}
              placeholder="File content to write…"
            />
            {saveNotice && <span className="setting-hint">{saveNotice}</span>}
          </div>
        </div>
      )}

      {showSettings && (
        <div className="chat-settings" role="region" aria-label="Chat settings">
          <div className="setting-field">
            <label htmlFor={apiKeyInputId}>
              OpenRouter API Key{" "}
              <span className="setting-hint">
                {hasEnvKey
                  ? "(optional override — .env OPENROUTER_API_KEY is already loaded)"
                  : "(or set OPENROUTER_API_KEY in .env and restart server)"}
              </span>
            </label>
            <div className="key-input-row">
              <input
                id={apiKeyInputId}
                type={showKey ? "text" : "password"}
                className="chat-input"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-or-v1-..."
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="chat-btn chat-btn-secondary"
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <div className="setting-field">
            <label htmlFor={customModelId}>Custom Model ID</label>
            <div className="key-input-row">
              <input
                id={customModelId}
                type="text"
                className="chat-input"
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder={model}
              />
              <button
                type="button"
                className="chat-btn chat-btn-secondary"
                onClick={() => {
                  if (customModel.trim()) {
                    setModel(customModel.trim());
                    setCustomModel("");
                  }
                }}
              >
                Use Model
              </button>
            </div>
          </div>

          <div className="setting-field">
            <label htmlFor={systemPromptId}>System Prompt</label>
            <textarea
              id={systemPromptId}
              className="chat-input chat-system-input"
              rows={2}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="You are a helpful assistant..."
            />
          </div>

          <div className="setting-field">
            <label htmlFor={fileToolsToggleId} style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <input
                id={fileToolsToggleId}
                type="checkbox"
                checked={enableFileTools}
                onChange={(e) => setEnableFileTools(e.target.checked)}
              />
              <span>Allow chatbot to automatically list, read, write, and run commands</span>
            </label>
          </div>

          <div className="setting-field">
            <label htmlFor={autoApproveId} style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <input
                id={autoApproveId}
                type="checkbox"
                checked={autoApproveCommands}
                onChange={(e) => setAutoApproveCommands(e.target.checked)}
              />
              <span>Auto-approve terminal commands without asking</span>
            </label>
          </div>
        </div>
      )}

      <div className="chat-messages" role="log" aria-live="polite" aria-relevant="additions text">
        {messages.length === 0 ? (
          <div className="chat-empty">
            <p className="chat-empty-title">Ready to chat with {model}</p>
            <p className="chat-empty-sub">
              {isConfigured
                ? "Pick a prompt, attach a file, or type your own message."
                : "Add OPENROUTER_API_KEY to .env or paste your key in Settings above."}
            </p>
            <div className="starter-grid">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="starter-chip"
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <article key={msg.id} className={`message-row message-${msg.role}`}>
              <div className="message-meta">
                <span className="message-author">
                  {msg.role === "user" ? "You" : msg.model || "Assistant"}
                </span>
                {msg.content && (
                  <>
                    <button
                      type="button"
                      className="copy-btn"
                      onClick={() => void handleCopy(msg.id, msg.content)}
                    >
                      {copiedId === msg.id ? "Copied" : "Copy"}
                    </button>
                    {msg.role === "assistant" && (
                      <button
                        type="button"
                        className="copy-btn"
                        onClick={() => {
                          setWriteContent(msg.content);
                          setSaveNotice(null);
                          setShowProjectFiles(true);
                          if (projectFiles.length === 0) {
                            void loadProjectFiles();
                          }
                        }}
                      >
                        Save to File
                      </button>
                    )}
                  </>
                )}
              </div>
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="attachment-list">
                  {msg.attachments.map((att) => (
                    <span key={`${msg.id}-${att.name}`} className="attachment-pill">
                      {att.name}
                    </span>
                  ))}
                </div>
              )}
              {msg.toolEvents && msg.toolEvents.length > 0 && (
                <div className="attachment-list">
                  {msg.toolEvents.map((ev, idx) => (
                    <span key={`${msg.id}-tool-${idx}`} className="attachment-pill">
                      {ev.status === "error" ? "⚠ " : ""}
                      {ev.name}
                      {ev.target ? `: ${ev.target}` : ""}
                    </span>
                  ))}
                </div>
              )}
              <div className="message-bubble">
                {msg.content || (isStreaming && msg.role === "assistant" ? "Thinking…" : "")}
              </div>
            </article>
          ))
        )}
        <div ref={logEndRef} />
      </div>

      {switchNotice && (
        <div className="switch-popup" role="status" aria-live="polite">
          <div className="switch-popup-body">
            <strong>Model limit reached — switched automatically</strong>
            <span>
              <code>{switchNotice.from}</code> → <code>{switchNotice.to}</code>
            </span>
          </div>
          <button
            type="button"
            className="chat-btn chat-btn-secondary"
            onClick={dismissSwitchNotice}
            aria-label="Dismiss model switch notification"
          >
            OK
          </button>
        </div>
      )}

      {pendingPermission && (
        <div className="permission-banner" role="alertdialog" aria-label="Command permission request">
          <div className="permission-info">
            <span className="permission-title">Allow AI to run terminal command?</span>
            <code className="permission-cmd">{pendingPermission.command}</code>
          </div>
          <div className="permission-actions">
            <button
              type="button"
              className="chat-btn chat-btn-primary"
              onClick={() => resolvePermission("allow")}
            >
              Allow Once
            </button>
            <button
              type="button"
              className="chat-btn chat-btn-secondary"
              onClick={() => resolvePermission("always")}
            >
              Always Allow
            </button>
            <button
              type="button"
              className="chat-btn chat-btn-danger"
              onClick={() => resolvePermission("deny")}
            >
              Deny
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="chat-error" role="alert">
          {error}
        </div>
      )}

      {attachments.length > 0 && (
        <div className="composer-attachments" aria-label="Pending attachments">
          {attachments.map((att) => (
            <span key={att.id} className="attachment-pill">
              <span>{att.name}</span>
              <button
                type="button"
                className="attachment-remove"
                aria-label={`Remove ${att.name}`}
                onClick={() => removeAttachment(att.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <form className="chat-composer" onSubmit={handleSubmit}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="sr-only"
          onChange={handleFileInput}
          aria-label="Upload local files"
        />
        <button
          type="button"
          className="chat-btn chat-btn-secondary"
          onClick={() => fileInputRef.current?.click()}
          disabled={isStreaming}
          title="Attach a local file"
        >
          + File
        </button>
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Message input"
          disabled={isStreaming}
        />
        {isStreaming ? (
          <button type="button" className="chat-btn chat-btn-danger" onClick={stop}>
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="chat-btn chat-btn-primary"
            disabled={!input.trim() && attachments.length === 0}
          >
            Send
          </button>
        )}
      </form>
    </section>
  );
}

