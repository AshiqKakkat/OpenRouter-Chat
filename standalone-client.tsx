import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OpenRouterChat } from "./OpenRouterChat";
import "./chat.css";

const style = `
  body { margin: 0; background: var(--chat-bg, #0f1115); color: var(--chat-text, #eef1f6); font-family: Inter, system-ui, sans-serif; }
  .standalone-wrap { min-height: 100dvh; display: flex; justify-content: center; padding: 1rem; box-sizing: border-box; }
`;

const rootEl = document.getElementById("root")!;
createRoot(rootEl).render(
  <StrictMode>
    <style>{style}</style>
    <main className="standalone-wrap">
      <OpenRouterChat title="OpenRouter Coding Chat" storageKey="standalone-openrouter-chat" />
    </main>
  </StrictMode>,
);

