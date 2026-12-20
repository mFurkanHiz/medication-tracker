/**
 * Runs async work one call at a time, in the order the calls were made.
 *
 * Reminder reconciliation reads what was last armed and then rewrites it. Two overlapping
 * runs (a foreground sync and a tap on "Taken" at the same moment) both read the old state,
 * both rebuild, and every reminder ends up armed twice. Serialising them means the second
 * run sees what the first one wrote. A failed run does not block the next one.
 */
export function serialized<Args extends unknown[], Result>(
  work: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  let tail: Promise<unknown> = Promise.resolve();

  return (...args: Args) => {
    const run = tail.then(() => work(...args));
    tail = run.catch(() => undefined);
    return run;
  };
}
