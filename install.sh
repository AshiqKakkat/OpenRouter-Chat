#!/usr/bin/env bash
set -euo pipefail

# Install required packages for the portable OpenRouter chat folder.
if command -v bun >/dev/null 2>&1; then
  bun add react react-dom
  bun add -d @types/react @types/react-dom @types/bun
elif command -v pnpm >/dev/null 2>&1; then
  pnpm add react react-dom
  pnpm add -D @types/react @types/react-dom @types/bun
elif command -v npm >/dev/null 2>&1; then
  npm install react react-dom
  npm install -D @types/react @types/react-dom @types/bun
else
  echo "No package manager found (bun, pnpm, or npm)." >&2
  exit 1
fi

if [ ! -f .env ] && [ -f chat/.env.example ]; then
  cp chat/.env.example .env
  echo "Created .env from chat/.env.example — add your OPENROUTER_API_KEY."
elif [ ! -f .env ] && [ -f src/chat/.env.example ]; then
  cp src/chat/.env.example .env
  echo "Created .env from src/chat/.env.example — add your OPENROUTER_API_KEY."
fi

echo "OpenRouter chat packages installed."

