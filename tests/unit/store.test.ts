import { beforeEach, describe, expect, it } from "vitest";
import { mutate, read, withLock } from "../../src/lib/store";
import { installFakeChromeStorage } from "./helpers";

describe("store.mutate", () => {
  let fake: ReturnType<typeof installFakeChromeStorage>;
  beforeEach(() => { fake = installFakeChromeStorage(); });

  it("serializes overlapping read-modify-write cycles (no lost updates)", async () => {
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => mutate<number[]>("list", [], cur => [...cur, i])),
    );
    const list = await read<number[]>("list", []);
    expect(list).toHaveLength(25);
    expect([...list].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i));
  });

  it("without the lock the same pattern loses updates (the bug this guards against)", async () => {
    const unsafe = async (i: number) => {
      const { list = [] } = (await fake.local.get({ list: [] })) as { list: number[] };
      await fake.local.set({ list: [...list, i] });
    };
    await Promise.all(Array.from({ length: 25 }, (_, i) => unsafe(i)));
    expect(((await fake.local.get({ list: [] })) as any).list.length).toBeLessThan(25);
  });

  it("always hands the callback the current value, not a stale snapshot", async () => {
    await mutate<{ n: number }>("obj", { n: 0 }, () => ({ n: 1 }));
    const slow = mutate<{ n: number }>("obj", { n: 0 }, async cur => {
      await new Promise(r => setTimeout(r, 15));
      return { n: cur.n + 10 };
    });
    const fast = mutate<{ n: number }>("obj", { n: 0 }, cur => ({ n: cur.n + 100 }));
    await Promise.all([slow, fast]);
    expect(await read("obj", { n: 0 })).toEqual({ n: 111 });
  });

  it("supports in-place mutation and keeps going after a failed update", async () => {
    await mutate<string[]>("k", [], cur => { cur.push("a"); });
    await expect(mutate<string[]>("k", [], () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await mutate<string[]>("k", [], cur => { cur.push("b"); });
    expect(await read<string[]>("k", [])).toEqual(["a", "b"]);
  });

  it("locks are per key", async () => {
    const order: string[] = [];
    const a = withLock("a", async () => { await new Promise(r => setTimeout(r, 20)); order.push("a"); });
    const b = withLock("b", async () => { order.push("b"); });
    await Promise.all([a, b]);
    expect(order).toEqual(["b", "a"]);
  });
});
