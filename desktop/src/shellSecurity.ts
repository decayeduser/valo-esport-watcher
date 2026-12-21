import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function getAllowedDevUrl(
  env: NodeJS.ProcessEnv = process.env,
  isPackaged = false,
): string | null {
  if (isPackaged) {
    return null;
  }
  const raw = (env.VALO_UNIVR_DEV_URL ?? "").trim();
  if (!raw) {
    return null;
  }
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported VALO_UNIVR_DEV_URL protocol: ${parsed.protocol}`);
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `VALO_UNIVR_DEV_URL must target a loopback host, got: ${parsed.hostname}`,
    );
  }
  return parsed.toString();
}

export interface NavigationContext {
  uiOrigin: string | null;
  allowedDevOrigin: string | null;
  activeErrorPageUrl: string | null;
}

export function isAllowedNavigationUrl(
  targetUrl: string,
  ctx: NavigationContext,
): boolean {
  if (ctx.activeErrorPageUrl !== null && targetUrl === ctx.activeErrorPageUrl) {
    return true;
  }
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return (
      (ctx.uiOrigin !== null && parsed.origin === ctx.uiOrigin) ||
      (ctx.allowedDevOrigin !== null && parsed.origin === ctx.allowedDevOrigin)
    );
  } catch {
    return false;
  }
}

export interface UiSenderContext {
  uiOrigin: string | null;
  allowedDevOrigin: string | null;
}

export function isTrustedUiSender(
  senderUrl: string | undefined,
  ctx: UiSenderContext,
): boolean {
  if (!senderUrl) {
    return false;
  }
  try {
    const parsed = new URL(senderUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return (
      (ctx.uiOrigin !== null && parsed.origin === ctx.uiOrigin) ||
      (ctx.allowedDevOrigin !== null && parsed.origin === ctx.allowedDevOrigin)
    );
  } catch {
    return false;
  }
}

export function isTrustedErrorSender(
  senderUrl: string | undefined,
  activeErrorPageUrl: string | null,
): boolean {
  return (
    activeErrorPageUrl !== null &&
    typeof senderUrl === "string" &&
    senderUrl === activeErrorPageUrl
  );
}

export interface StaticServerHandle {
  server: http.Server;
  origin: string;
}

export async function createUiStaticServer(
  distDir: string,
): Promise<StaticServerHandle> {
  const indexPath = path.join(distDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`UI build output not found at ${indexPath}.`);
  }

  const resolvedRoot = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    let requestUrl: URL;
    let pathname: string;
    try {
      requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (pathname.includes("\0")) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    const relative =
      pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const targetPath = path.resolve(resolvedRoot, relative);
    if (targetPath.includes("\0")) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (
      targetPath !== resolvedRoot &&
      !targetPath.startsWith(resolvedRoot + path.sep)
    ) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    try {
      fs.stat(targetPath, (statErr, stat) => {
        const extRaw = path.extname(targetPath);
        const hasStaticExt = extRaw !== "" && extRaw.toLowerCase() !== ".html";
        if ((statErr || !stat.isFile()) && hasStaticExt) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
        const filePath =
          !statErr && stat.isFile()
            ? targetPath
            : path.join(resolvedRoot, "index.html");

        fs.readFile(filePath, (readErr, data) => {
          if (readErr) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not Found");
            return;
          }
          const ext = path.extname(filePath).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
          res.writeHead(200, {
            "Content-Type": contentType,
            "Cache-Control":
              ext === ".html"
                ? "no-cache"
                : "public, max-age=31536000, immutable",
          });
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          res.end(data);
        });
      });
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("Unable to determine local UI server address.");
  }

  return { server, origin: `http://127.0.0.1:${addr.port}` };
}
