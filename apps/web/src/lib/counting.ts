import type { CountLineInput } from './api';
import type { MessageKey } from './i18n';
import { parseQuantity } from './quantity';

export type CountLinesOutcome =
  | { ok: true; lines: CountLineInput[] }
  | { ok: false; error: MessageKey };

/**
 * Turns what was typed on the counting form into exact lines. Keys are a medication's
 * id, or `medication:package` for one box. Blank rows are left alone; one unreadable row
 * refuses the whole submission, because a count that silently dropped a row would write
 * a reconciliation the user did not agree to.
 *
 * A correction passes the `seed` it was prefilled with. A row still holding the recorded
 * amount (compared exactly, so `0,5` matches `1/2`) is left out: the server measures each
 * line against the balance now, so sending it back would undo every dose recorded since
 * the count and add stock that is not there. The phone applies the same rule
 * (`apps/mobile/src/lib/commands.ts`).
 */
export function buildCountLines(
  entries: Record<string, string>,
  seed?: Record<string, string>,
): CountLinesOutcome {
  const lines: CountLineInput[] = [];

  for (const [key, raw] of Object.entries(entries)) {
    if (raw.trim() === '') {
      continue;
    }

    const parsed = parseQuantity(raw);
    if (!parsed || parsed.numerator < 0) {
      return { ok: false, error: 'countingInvalidAmount' };
    }

    const recorded = seed?.[key] === undefined ? null : parseQuantity(seed[key]);
    // Exact, by cross-multiplication: never through a float.
    if (recorded && recorded.numerator * parsed.denominator === parsed.numerator * recorded.denominator) {
      continue;
    }

    const [definitionId, packageId] = key.split(':');
    lines.push({
      medicationDefinitionId: definitionId,
      observedNumerator: parsed.numerator,
      observedDenominator: parsed.denominator,
      ...(packageId ? { packageId } : {}),
    });
  }

  if (lines.length === 0) {
    return { ok: false, error: seed ? 'countingNothingChanged' : 'countingNothingEntered' };
  }

  return { ok: true, lines };
}
