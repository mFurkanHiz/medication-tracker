import { describe, expect, it } from 'vitest';
import { serialized } from './serial';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('serialized work', () => {
  it('never lets two calls overlap', async () => {
    const events: string[] = [];
    const run = serialized(async (name: string) => {
      events.push(`start ${name}`);
      await tick();
      await tick();
      events.push(`end ${name}`);
      return name;
    });

    const results = await Promise.all([run('a'), run('b'), run('c')]);

    expect(results).toEqual(['a', 'b', 'c']);
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('lets the next call see what the previous one wrote', async () => {
    let armedAt: number | null = null;
    let rebuilds = 0;
    const reconcile = serialized(async (now: number) => {
      const seen = armedAt;
      await tick();
      if (seen === null) {
        rebuilds += 1;
        armedAt = now;
      }
    });

    await Promise.all([reconcile(1), reconcile(2)]);

    expect(rebuilds).toBe(1);
  });

  it('keeps going after a failed call', async () => {
    const run = serialized(async (fail: boolean) => {
      if (fail) {
        throw new Error('boom');
      }
      return 'ok';
    });

    await expect(run(true)).rejects.toThrow('boom');
    await expect(run(false)).resolves.toBe('ok');
  });
});
