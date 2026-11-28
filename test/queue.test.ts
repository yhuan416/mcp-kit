import { describe, expect, it } from "vitest";

import { keyedSerialQueue, serialQueue } from "../src/queue.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("serialQueue", () => {
  it("runs tasks strictly in order", async () => {
    const queue = serialQueue();
    const order: number[] = [];
    const gate = deferred();
    const first = queue.run(undefined, async () => {
      await gate.promise;
      order.push(1);
    });
    const second = queue.run(undefined, async () => {
      order.push(2);
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    gate.resolve();
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2]);
  });

  it("does not pass the previous value to the next task", async () => {
    const queue = serialQueue();
    let received: unknown = "sentinel";
    await queue.run(undefined, async () => 1);
    await queue.run(undefined, ((value?: unknown) => {
      received = value;
    }) as () => void);
    expect(received).toBeUndefined();
  });

  it("does not block after a rejection", async () => {
    const queue = serialQueue();
    const first = queue.run(undefined, async () => {
      throw new Error("boom");
    });
    await expect(first).rejects.toThrow("boom");
    await expect(queue.run(undefined, async () => 42)).resolves.toBe(42);
  });
});

describe("keyedSerialQueue", () => {
  it("serializes one key and allows different keys to run concurrently", async () => {
    const queue = keyedSerialQueue();
    const gate = deferred();
    const order: string[] = [];

    const a1 = queue.run("a", async () => {
      await gate.promise;
      order.push("a1");
    });
    const a2 = queue.run("a", async () => {
      order.push("a2");
    });
    const b1 = queue.run("b", async () => {
      order.push("b1");
    });

    await b1;
    expect(order).toEqual(["b1"]);
    gate.resolve();
    await Promise.all([a1, a2]);
    expect(order).toEqual(["b1", "a1", "a2"]);
  });

  it("cleans up empty lanes", async () => {
    const queue = keyedSerialQueue();
    await queue.run("x", async () => 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queue.size()).toBe(0);
  });
});
