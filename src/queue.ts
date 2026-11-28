import type { Queue } from "./types.js";

/** Process-wide serial queue. */
export function serialQueue(): Queue & { size(): number } {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;

  return {
    run<T>(_key: string | undefined, fn: () => Promise<T> | T): Promise<T> {
      pending += 1;
      const next = tail.then(
        () => fn(),
        () => fn(),
      );
      tail = next.catch(() => undefined);
      return next.finally(() => {
        pending -= 1;
      });
    },
    size() {
      return pending;
    },
  };
}

/**
 * Per-key serial queue: calls with the same key run in order, calls with
 * different keys run concurrently. Empty keys share one global lane.
 */
export function keyedSerialQueue(): Queue & { size(): number } {
  const tails = new Map<string, Promise<unknown>>();

  return {
    run<T>(key: string | undefined, fn: () => Promise<T> | T): Promise<T> {
      const lane = key === undefined || key === "" ? "__global__" : String(key);
      const previous = tails.get(lane) ?? Promise.resolve();
      const next = previous.then(
        () => fn(),
        () => fn(),
      );
      const tail = next.catch(() => undefined);
      tails.set(lane, tail);
      void tail.finally(() => {
        if (tails.get(lane) === tail) tails.delete(lane);
      });
      return next;
    },
    size() {
      return tails.size;
    },
  };
}
