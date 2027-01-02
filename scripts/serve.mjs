#!/usr/bin/env node
/**
 * Serve the static export produced by `npm run build`.
 *
 * `next start` cannot serve this project because next.config.mjs uses
 * output: "export". This small Node server keeps the same npm start contract
 * without downloading a separate static-server package at deploy time.
 */
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".webmanifest", "application/manifest+json"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".xml", "application/xml; charset=utf-8"],
]);

function sendText(res, status, body, method = "GET", headers = {}) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...headers,
  });
  res.end(method === "HEAD" ? undefined : body);
}

async function resolveFile(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { error: 400 };
  }
  if (decoded.includes("\0")) return { error: 400 };

  const relative = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return { error: 403 };
  }

  const possibilities = decoded.endsWith("/")
    ? [path.join(candidate, "index.html")]
    : [candidate, path.join(candidate, "index.html"), `${candidate}.html`];
  for (const possibility of possibilities) {
    try {
      const info = await stat(possibility);
      if (info.isFile()) return { file: possibility, size: info.size };
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
  }
  return { error: 404 };
}

/** Create a server for an existing Next.js static export. */
export function createStaticServer({ root, basePath = "" } = {}) {
  const exportRoot = path.resolve(root ?? path.join(process.cwd(), "out"));
  const prefix = basePath && basePath !== "/" ? `/${basePath.replace(/^\/+|\/+$/g, "")}` : "";

  return createServer(async (req, res) => {
    const method = req.method ?? "GET";
    if (!["GET", "HEAD"].includes(method)) {
      sendText(res, 405, "Method not allowed\n", method, { allow: "GET, HEAD" });
      return;
    }

    let url;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendText(res, 400, "Bad request\n", method);
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, "Bad request\n", method);
      return;
    }
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
    if (["/health", "/healthz", `${prefix}/health`, `${prefix}/healthz`].includes(normalized)) {
      const body = JSON.stringify({ status: "ok" }) + "\n";
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
      });
      res.end(method === "HEAD" ? undefined : body);
      return;
    }

    if (prefix && normalized !== prefix && !pathname.startsWith(prefix + "/")) {
      sendText(res, 404, "Not found\n", method);
      return;
    }
    const appPath = prefix ? pathname.slice(prefix.length) || "/" : pathname;

    try {
      const result = await resolveFile(exportRoot, appPath);
      if (result.error) {
        sendText(res, result.error, result.error === 404 ? "Not found\n" : "Bad request\n", method);
        return;
      }
      const extension = path.extname(result.file).toLowerCase();
      res.writeHead(200, {
        "content-type": MIME_TYPES.get(extension) ?? "application/octet-stream",
        "content-length": result.size,
        "cache-control": extension === ".html" ? "no-cache" : "public, max-age=3600",
        "x-content-type-options": "nosniff",
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(result.file);
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) sendText(res, 500, "Internal server error\n", method);
      else res.destroy();
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(process.env.PHAROS_OUT_DIR ?? "out");
  if (!existsSync(path.join(root, "index.html"))) {
    console.error(`Static export not found at ${root}. Run npm run build first.`);
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Invalid PORT: ${process.env.PORT}`);
    process.exit(1);
  }
  const server = createStaticServer({ root, basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "" });
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  server.listen(port, process.env.HOST ?? "0.0.0.0", () => {
    const address = server.address();
    console.log(`Pharos static export listening on http://${process.env.HOST ?? "0.0.0.0"}:${address.port}`);
    console.log("Health check: /health");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
