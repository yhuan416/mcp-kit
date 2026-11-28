import { describe, expect, it } from "vitest";

import { createLogger } from "../src/logger.js";

describe("logger", () => {
  it("writes structured JSON lines", () => {
    const lines: string[] = [];
    const logger = createLogger({ name: "test", sink: (line) => lines.push(line) });
    logger.info("hello", { requestId: "1" });
    const record = JSON.parse(lines[0]!);
    expect(record).toMatchObject({ name: "test", level: "info", msg: "hello", requestId: "1" });
  });

  it("never throws on circular or BigInt fields", () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line) });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => logger.error("circular", { circular })).not.toThrow();
    expect(() => logger.info("bigint", { value: 1n })).not.toThrow();
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).logError).toBe("unserializable fields");
    expect(JSON.parse(lines[1]!).logError).toBe("unserializable fields");
  });

  it("respects the level threshold", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "warn", sink: (line) => lines.push(line) });
    logger.debug("no");
    logger.info("no");
    logger.warn("yes");
    expect(lines).toHaveLength(1);
  });
});
