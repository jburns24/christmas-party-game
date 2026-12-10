import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import QRCode from "qrcode";
import type { AppConfig } from "./config.js";
import type { RoomManager } from "./roomManager.js";
import type { HostAuthService } from "./wsHandler.js";

function resolvePublicDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, "../public"),
    path.resolve(process.cwd(), "dist/public"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export function createHttpApp(
  config: AppConfig,
  roomManager: RoomManager,
  hostAuth: HostAuthService,
): Hono {
  const app = new Hono();
  const startedAt = Date.now();

  app.get("/healthz", (c) => {
    return c.json({
      status: "ok",
      version: config.appVersion,
      rooms: roomManager.getRoomCount(),
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    });
  });

  app.get("/api/config", (c) => {
    return c.json({
      hostAuthRequired: hostAuth.isAuthRequired(),
      version: config.appVersion,
      defaultTimerSeconds: config.defaultTimerSeconds,
      scoring: config.scoring,
    });
  });

  app.post("/api/host/login", async (c) => {
    let body: { password?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body." }, 400);
    }

    const password = typeof body.password === "string" ? body.password : "";
    const token = hostAuth.login(password);
    if (!token) {
      return c.json({ error: "Incorrect host password." }, 401);
    }
    return c.json({ token });
  });

  app.get("/api/qr", async (c) => {
    const rawUrl = c.req.query("url") ?? "";
    if (rawUrl.length === 0 || rawUrl.length > 512) {
      return c.json({ error: "Missing or invalid url parameter." }, 400);
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return c.json({ error: "Invalid URL." }, 400);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return c.json({ error: "Only http/https URLs are allowed." }, 400);
    }

    const svg = await QRCode.toString(parsed.toString(), {
      type: "svg",
      margin: 2,
      width: 280,
      color: {
        dark: "#0f2e1f",
        light: "#fffdf7",
      },
    });
    return c.body(svg, 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    });
  });

  // Static client bundle (built by Vite to dist/public)
  const publicDir = resolvePublicDir();
  const relPublicDir = path.relative(process.cwd(), publicDir) || ".";
  const indexHtmlPath = path.join(publicDir, "index.html");

  app.use("/assets/*", serveStatic({ root: relPublicDir }));
  app.use("/favicon.svg", serveStatic({ root: relPublicDir }));

  // SPA fallback for /, /host, /play, etc.
  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/") || c.req.path === "/ws") {
      return c.json({ error: "Not found" }, 404);
    }
    if (fs.existsSync(indexHtmlPath)) {
      const html = fs.readFileSync(indexHtmlPath, "utf-8");
      return c.html(html);
    }
    return c.text(
      "Client bundle not built yet. Run `npm run build` or use `npm run dev:client` alongside `npm run dev:server`.",
      503,
    );
  });

  return app;
}
