import type { Logger } from "./types.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

export interface LoggerOptions {
  name?: string;
  level?: Level;
  bindings?: Record<string, unknown>;
  /** Override for tests; defaults to stderr. */
  sink?: (line: string) => void;
}

function format(level: Level, message: string, record: Record<string, unknown>): string {
  return JSON.stringify({
    time: new Date().toISOString(),
    level,
    ...record,
    msg: message,
  });
}

/** Structured logger. Always writes to stderr unless a sink is supplied. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const min = LEVELS[options.level ?? "info"];
  const base = {
    ...(options.name ? { name: options.name } : {}),
    ...(options.bindings ?? {}),
  };
  const sink = options.sink ?? ((line: string) => process.stderr.write(`${line}\n`));

  const emit = (level: Level, message: string, fields?: Record<string, unknown>) => {
    if (LEVELS[level] < min) return;
    sink(format(level, message, { ...base, ...(fields ?? {}) }));
  };

  const logger: Logger = {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (bindings) =>
      createLogger({
        level: options.level,
        bindings: { ...base, ...bindings },
        sink,
      }),
  };

  return logger;
}

export const defaultLogger = createLogger({ name: "mcp-kit" });
