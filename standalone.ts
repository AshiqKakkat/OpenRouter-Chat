import path from "node:path";
import { serve } from "bun";
import standaloneHtml from "./standalone.html";
import { handleChatRequest } from "./server";

// Operate on the parent folder where `chat/` was extracted (e.g. an empty project folder)
const projectRoot = path.resolve(import.meta.dir, "..");

const server = serve({
  routes: {
    "/*": standaloneHtml,
    "/api/chat/config": {
      GET: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
    "/api/chat/models": {
      GET: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
    "/api/chat/search": {
      GET: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
    "/api/chat/exec": {
      POST: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
    "/api/chat/files": {
      GET: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
      POST: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
      PUT: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
      PATCH: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
      DELETE: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
    "/api/chat": {
      POST: async (req) =>
        (await handleChatRequest(req, { projectRoot })) ?? new Response("Not Found", { status: 404 }),
    },
  },
  development: process.env.NODE_ENV !== "production" && {
    hmr: true,
    console: true,
  },
});

console.log(`🚀 Standalone OpenRouter Chat running at ${server.url} (root: ${projectRoot})`);

