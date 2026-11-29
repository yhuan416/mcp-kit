import { createReadStream, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".h264": "video/h264",
  ".h265": "video/h265",
  ".hevc": "video/h265",
  ".bin": "application/octet-stream",
};

export function mimeType(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function isInside(base: string, target: string): boolean {
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target === base || target.startsWith(prefix);
}

/**
 * Resolve a relative path inside a real root. Symlinks that point outside the
 * root are rejected. Missing targets are returned so the caller can answer 404.
 */
export function resolveInside(root: string, relative: string): string | undefined {
  let base: string;
  try {
    base = realpathSync(root);
  } catch {
    return undefined;
  }
  const target = resolve(base, relative);
  if (!isInside(base, target)) return undefined;
  try {
    const real = realpathSync(target);
    return isInside(base, real) ? real : undefined;
  } catch {
    return target;
  }
}

function pipeFile(
  res: import("node:http").ServerResponse,
  stream: ReturnType<typeof createReadStream>,
): void {
  // The response head is written before piping begins, so a read failure can
  // no longer produce a clean 500. On stream error the semantic is "only
  // destroy": terminate the stream and the response. The client observes a
  // truncated response or a closed connection instead of a hanging request,
  // and no `error` event escapes the pipe.
  stream.on("error", () => {
    stream.destroy();
    res.destroy();
  });
  // The client went away (or the response closed for any other reason):
  // stop reading the file.
  res.on("close", () => {
    stream.destroy();
  });
  stream.pipe(res);
}

export interface SendFileOptions {
  /** Send as an attachment with this filename. */
  downloadName?: string;
  cacheControl?: string;
  contentType?: string;
}

function contentDisposition(name: string): string {
  const safe = name.replace(/[\r\n"]/g, "").replaceAll("\\", "");
  return `attachment; filename="${safe}"`;
}

/**
 * Stream a file with single-range support. The caller is responsible for
 * authorization and for resolving the path safely.
 */
export function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  options: SendFileOptions = {},
): void {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }));
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }));
    return;
  }

  const size = stat.size;
  const type = options.contentType ?? mimeType(file);
  const headers: Record<string, string | number> = {
    "content-type": type,
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    ...(options.cacheControl ? { "cache-control": options.cacheControl } : {}),
    ...(options.downloadName
      ? { "content-disposition": contentDisposition(options.downloadName) }
      : {}),
  };

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match || (match[1] === "" && match[2] === "")) {
      res.writeHead(416, {
        "content-range": `bytes */${size}`,
        "x-content-type-options": "nosniff",
      });
      res.end();
      return;
    }

    let start = match[1] === "" ? undefined : Number(match[1]);
    let end = match[2] === "" ? undefined : Number(match[2]);

    if (start === undefined) {
      const suffix = end ?? 0;
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else if (end === undefined || end >= size) {
      end = size - 1;
    }

    if (start < 0 || start >= size || start > end) {
      res.writeHead(416, {
        "content-range": `bytes */${size}`,
        "x-content-type-options": "nosniff",
      });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...headers,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${size}`,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    pipeFile(res, createReadStream(file, { start, end }));
    return;
  }

  res.writeHead(200, { ...headers, "content-length": size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  pipeFile(res, createReadStream(file));
}
