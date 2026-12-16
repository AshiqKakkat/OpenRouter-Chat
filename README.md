# Portable OpenRouter Chat

Drop this `chat/` folder into **any** project—or even an **empty folder**—to get an AI coding chat with full project read/write/search/edit tools.

## Option A: Run standalone in an empty folder

1. Extract `openrouter-chat.zip` into your folder (creating `chat/`).
2. Install packages and start:
   ```sh
   cd chat
   bun install
   cp .env.example .env   # add your OPENROUTER_API_KEY
   bun run dev
   ```
3. Open the URL printed in the terminal and ask it anything (e.g. *"make a portfolio"* or *"index page line 45 has an error, find and fix it"*).

## Option B: Embed in an existing React + Bun/Next.js project

1. Run `bash src/chat/install.sh` (or `bash chat/install.sh`).
2. Add `OPENROUTER_API_KEY=sk-or-v1-...` to your root `.env`.
3. Forward `/api/chat`, `/api/chat/config`, `/api/chat/models`, `/api/chat/files`, and `/api/chat/search` to `handleChatRequest(req)` from `./chat/server`.
4. Render `<OpenRouterChat />` and import `./chat/chat.css`.

## AI Agent Tools Included
- `list_files` — inspect project structure
- `search_files` — grep/search across files
- `read_file` — read full files or specific line ranges (`startLine`, `endLine`)
- `edit_file` — surgical find-and-replace edits
- `write_file` — create or update files
- `delete_file` — remove files
