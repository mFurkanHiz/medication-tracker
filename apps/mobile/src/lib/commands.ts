import type {
  AddStockRequest,
  CorrectAllocationRequest,
  CountLineInput,
  CountRequest,
  CountSession,
  CreateMedicationRequest,
  CreatePersonRequest,
  CreatePlanRequest,
  RecurrencePattern,
  RetirePackageRequest,
  SetPlanPausedRequest,
  UpdateMedicationRequest,
  UpdatePackageRequest,
  UpdatePlanRequest,
} from './api';
import type { MessageKey, Translate } from './i18n';
import { describeSchedule, type PlanShape } from './plans';
import { compareQuantities, formatQuantity, parseQuantity, reduce, type Quantity } from './quantity';

/**
 * The commands the phone can queue besides a dose, and the pure parts of handling them:
 * what each one is called, how the add-stock form becomes a request, and in which order
 * a mixed queue of doses and commands is sent. No SQLite or network here, so it is
 * unit-tested.
 */

export type CommandKind =
  | 'plan.pause'
  | 'plan.end'
  | 'plan.restart'
  | 'stock.add'
  | 'package.pin'
  | 'package.unpin'
  | 'package.retire'
  | 'package.reinstate'
  | 'package.update'
  | 'package.assign'
  | 'package.lend'
  | 'loan.return'
  | 'inventory.count'
  | 'inventory.revise'
  | 'person.create'
  | 'person.update'
  | 'person.archive'
  | 'person.restore'
  | 'medication.create'
  | 'medication.update'
  | 'medication.archive'
  | 'medication.restore'
  | 'plan.create'
  | 'plan.update'
  | 'plan.delete'
  | 'allocation.correct';

export type CommandPayload =
  | { kind: 'plan.pause'; body: SetPlanPausedRequest }
  | { kind: 'plan.end'; body: { endsOn: string } }
  | { kind: 'plan.restart'; body: { startsOn: string } }
  | { kind: 'stock.add'; body: AddStockRequest }
  | { kind: 'package.pin'; body: Record<string, never> }
  | { kind: 'package.unpin'; body: Record<string, never> }
  | { kind: 'package.retire'; body: RetirePackageRequest }
  | { kind: 'package.reinstate'; body: Record<string, never> }
  | { kind: 'package.update'; body: UpdatePackageRequest }
  | { kind: 'package.assign'; body: { personId: string | null } }
  | { kind: 'package.lend'; body: { borrowerPersonId: string } }
  /** `packageId` rides along so the phone can show the box again once the loan is back. */
  | { kind: 'loan.return'; body: { packageId: string } }
  | { kind: 'inventory.count'; body: CountRequest }
  /** A correction of an accepted count: a new revision linked to it, never an edit of it. */
  | { kind: 'inventory.revise'; body: CountRequest }
  | { kind: 'person.create'; body: CreatePersonRequest }
  | { kind: 'person.update'; body: { name: string } }
  | { kind: 'person.archive'; body: Record<string, never> }
  | { kind: 'person.restore'; body: Record<string, never> }
  | { kind: 'medication.create'; body: CreateMedicationRequest }
  | { kind: 'medication.update'; body: UpdateMedicationRequest }
  | { kind: 'medication.archive'; body: Record<string, never> }
  | { kind: 'medication.restore'; body: Record<string, never> }
  | { kind: 'plan.create'; body: CreatePlanRequest }
  | { kind: 'plan.update'; body: UpdatePlanRequest }
  | { kind: 'plan.delete'; body: Record<string, never> }
  | { kind: 'allocation.correct'; body: AllocationCorrectionBody };

/**
 * A stock-source correction as queued: the server's request, plus the dose it is for
 * (the route needs it) and the target box's ordinal (so the queue can name it). Both ride
 * along, like `loan.return`'s box, and are not sent in the body.
 */
export type AllocationCorrectionBody = CorrectAllocationRequest & {
  administrationId: string;
  packageLabel: number | null;
};

/** The kinds whose target is a box, for the queue's joins and the Stock screen's badges. */
export const PACKAGE_COMMAND_KINDS: readonly CommandKind[] = [
  'package.pin', 'package.unpin', 'package.retire', 'package.reinstate', 'package.update', 'package.assign', 'package.lend',
];

/**
 * The kinds whose key travels in the body as well as in the queue: the server cannot
 * tell a second send of these apart from a second decision on its own.
 */
export const KEYED_BODY_KINDS: readonly CommandKind[] = [
  'stock.add', 'inventory.count', 'inventory.revise', 'person.create', 'medication.create', 'plan.create',
];

export function carriesKeyInBody(kind: string): boolean {
  return (KEYED_BODY_KINDS as readonly string[]).includes(kind);
}

/** The command's name in the reader's words: "Şimdilik ara ver", "Stok ekle: 2 kutu". */
export function describeCommand(kind: string, payload: unknown, t: Translate): string {
  const body = (payload ?? {}) as Record<string, unknown>;

  switch (kind as CommandKind) {
    case 'plan.pause':
      return t(body.isPaused ? 'pausePlan' : 'resumePlan');
    case 'plan.end':
      return `${t('endPlan')} · ${String(body.endsOn ?? '')}`;
    case 'plan.restart':
      return `${t('restartPlan')} · ${String(body.startsOn ?? '')}`;
    case 'package.pin':
      return t('makeActive');
    case 'package.unpin':
      return t('unpin');
    case 'package.retire':
      return t(body.state === 'Disposed' ? 'markDisposed' : 'markLost');
    case 'package.reinstate':
      return t('reinstatePackage');
    case 'package.update':
      return t('editPackage');
    case 'package.assign':
      return body.personId ? t('assignTo') : t('noOwner');
    case 'package.lend':
      return t('lend');
    case 'loan.return':
      return t('returnLoan');
    case 'stock.add':
      return `${t('addStock')}: ${describeStock(body as Partial<AddStockRequest>, t)}`;
    case 'inventory.count': {
      const lines = Array.isArray(body.lines) ? body.lines.length : 0;
      return `${t('counting')}: ${lines} ${t('countLines')}`;
    }
    case 'inventory.revise': {
      const lines = Array.isArray(body.lines) ? body.lines.length : 0;
      return `${t('countingRevision')}: ${lines} ${t('countLines')}`;
    }
    // The name travels in the body, so a refused create still says who or what it was
    // once the provisional row is gone from the snapshot.
    case 'person.create':
      return `${t('addPerson')}: ${String(body.name ?? '')}`;
    case 'medication.create':
      return `${t('addMedication')}: ${String(body.name ?? '')}`;
    // The edits and archives name their target through the queue row's joins.
    case 'person.update':
      return `${t('rename')}: ${String(body.name ?? '')}`;
    case 'person.archive':
      return t('archivePerson');
    case 'person.restore':
      return t('restorePerson');
    case 'medication.update':
      return t('editMedication');
    case 'medication.archive':
      return t('archiveMedication');
    case 'medication.restore':
      return t('restoreMedication');
    case 'plan.create':
      return `${t('addPlan')} · ${describeSchedule(planShapeOf(body), t)}`;
    // The edit's new schedule travels in the body; the medicine is named by the queue's join.
    case 'plan.update':
      return `${t('editPlan')} · ${describeSchedule(planShapeOf(body), t)}`;
    case 'plan.delete':
      return t('deletePlan');
    // The medicine is named by the queue's join; the body says where the dose moves to.
    case 'allocation.correct':
      if (body.target === 'LooseStock') {
        return `${t('correctSource')} · ${t('looseStock')}`;
      }
      return typeof body.packageLabel === 'number'
        ? `${t('correctSource')} · ${t('packageOrdinal')} ${body.packageLabel}`
        : t('correctSource');
    default:
      return kind;
  }
}

/** The queued create's schedule as a plan shape, so it reads like the plan it will be. */
function planShapeOf(body: Record<string, unknown>): PlanShape {
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const count = (value: unknown) => (typeof value === 'number' ? value : null);

  return {
    kind: body.kind === 'AsNeeded' ? 'AsNeeded' : 'Scheduled',
    pattern: (text(body.pattern) ?? 'Daily') as PlanShape['pattern'],
    weekdayMask: count(body.weekdayMask),
    intervalDays: count(body.intervalDays),
    dayOfMonth: count(body.dayOfMonth),
    intervalMonths: count(body.intervalMonths),
    effectiveFrom: text(body.effectiveFrom),
    effectiveTo: text(body.effectiveTo),
    localTime: text(body.localTime),
    dayPeriod: text(body.dayPeriod),
    isPaused: false,
  };
}

function describeStock(body: Partial<AddStockRequest>, t: Translate): string {
  const parts: string[] = [];

  if (body.fullPackages) {
    parts.push(`${body.fullPackages} ${t('sealedBoxes')}`);
  }

  for (const opened of body.openedPackages ?? []) {
    const remaining = formatQuantity({
      numerator: opened.remainingNumerator,
      denominator: opened.remainingDenominator ?? 1,
    });
    parts.push(`${t('openedBox')} (${remaining})`);
  }

  if (body.looseNumerator) {
    parts.push(`${formatQuantity({ numerator: body.looseNumerator, denominator: body.looseDenominator ?? 1 })} ${t('looseLabel').toLowerCase()}`);
  }

  return parts.join(' + ');
}

export type AddStockForm = {
  fullPackages: string;
  openedRemaining: string;
  capacity: string;
  loose: string;
};

export type AddStockOutcome =
  | { ok: true; body: Omit<AddStockRequest, 'idempotencyKey'> }
  | { ok: false; error: MessageKey };

/**
 * Turns what was typed into the server's request, refusing what the server would refuse
 * so the user hears it now rather than from a rejection after the next sync.
 *
 * Capacity is required unless the catalogue has a default the server will use.
 */
export function buildAddStock(form: AddStockForm, defaultCapacity: Quantity | null): AddStockOutcome {
  const fullPackages = form.fullPackages.trim() === '' ? 0 : Number(form.fullPackages.trim());
  if (!Number.isInteger(fullPackages) || fullPackages < 0 || fullPackages > 100) {
    return { ok: false, error: 'stockAddInvalid' };
  }

  const opened = form.openedRemaining.trim() === '' ? null : parseQuantity(form.openedRemaining);
  if (form.openedRemaining.trim() !== '' && (!opened || opened.numerator < 0)) {
    return { ok: false, error: 'stockAddInvalid' };
  }

  const loose = form.loose.trim() === '' ? null : parseQuantity(form.loose);
  if (form.loose.trim() !== '' && (!loose || loose.numerator <= 0)) {
    return { ok: false, error: 'stockAddInvalid' };
  }

  if (fullPackages === 0 && opened === null && loose === null) {
    return { ok: false, error: 'stockAddInvalid' };
  }

  const typedCapacity = form.capacity.trim() === '' ? null : parseQuantity(form.capacity);
  if (form.capacity.trim() !== '' && (!typedCapacity || typedCapacity.numerator <= 0)) {
    return { ok: false, error: 'capacityRequired' };
  }

  const capacity = typedCapacity ?? defaultCapacity;
  const needsCapacity = fullPackages > 0 || opened !== null;
  if (needsCapacity && capacity === null) {
    return { ok: false, error: 'capacityRequired' };
  }

  if (opened && capacity && compareQuantities(opened, capacity) > 0) {
    return { ok: false, error: 'remainingExceedsCapacity' };
  }

  return {
    ok: true,
    body: {
      ...(typedCapacity
        ? { capacityNumerator: typedCapacity.numerator, capacityDenominator: typedCapacity.denominator }
        : {}),
      fullPackages,
      openedPackages: opened
        ? [{ remainingNumerator: opened.numerator, remainingDenominator: opened.denominator }]
        : [],
      ...(loose ? { looseNumerator: loose.numerator, looseDenominator: loose.denominator } : {}),
    },
  };
}

export type Queued<T> = { createdAt: string; item: T };

/** ISO timestamps compared as instants, not as text: "…:02.500Z" sorts after "…:02Z". */
function isNotAfter(left: string, right: string): boolean {
  const a = Date.parse(left);
  const b = Date.parse(right);
  return Number.isNaN(a) || Number.isNaN(b) ? left <= right : a <= b;
}

/**
 * One send order for two queues. Creation time decides; at the same instant a dose
 * goes first, because it is the record a household member cares most about reaching
 * the server, and a command rarely depends on a dose.
 */
export function interleave<D, C>(
  doses: readonly Queued<D>[],
  commands: readonly Queued<C>[],
): ({ kind: 'dose'; item: D } | { kind: 'command'; item: C })[] {
  const merged: ({ kind: 'dose'; item: D } | { kind: 'command'; item: C })[] = [];
  let d = 0;
  let c = 0;

  while (d < doses.length || c < commands.length) {
    const dose = doses[d];
    const command = commands[c];

    if (dose && (!command || isNotAfter(dose.createdAt, command.createdAt))) {
      merged.push({ kind: 'dose', item: dose.item });
      d += 1;
    } else if (command) {
      merged.push({ kind: 'command', item: command.item });
      c += 1;
    }
  }

  return merged;
}

/** "Parol · Ayşe" for a plan, "Parol · Kutu 3" for a box, "Parol" for added stock. */
export function describeTarget(
  row: { medicationName: string | null; personName: string | null; packageLabel: string | null; packageOrdinal: number | null },
  t: Translate,
): string {
  const parts: string[] = [];
  if (row.medicationName) {
    parts.push(row.medicationName);
  }
  if (row.personName) {
    parts.push(row.personName);
  }
  if (row.packageLabel) {
    parts.push(row.packageLabel);
  } else if (row.packageOrdinal !== null) {
    parts.push(`${t('packageOrdinal')} ${row.packageOrdinal}`);
  }
  return parts.join(' · ');
}

export type CountOutcome =
  | { ok: true; lines: CountLineInput[] }
  | { ok: false; error: 'countingInvalidAmount' | 'countingNothingEntered' | 'countingNothingChanged' };

/**
 * What was typed on the counting sheet, as the server's lines. Keys are a medicine's id,
 * or `medicine:box` for one box. Blank rows are left alone; one unreadable row refuses
 * the whole count, because a count that quietly dropped a row would write a
 * reconciliation the household did not agree to — the web's rule, kept.
 *
 * A correction passes the `seed` it was prefilled with ({@link revisionSeed}). A row still
 * holding the recorded amount (compared exactly, so `0,5` matches `1/2`) is left out: the
 * server measures each line against the balance now, so sending it back would undo every
 * dose recorded since the count and add stock that is not there.
 */
export function buildCountLines(entries: Record<string, string>, seed?: Record<string, string>): CountOutcome {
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
    if (recorded && compareQuantities(recorded, parsed) === 0) {
      continue;
    }

    const [medicationDefinitionId, packageId] = key.split(':');
    lines.push({
      medicationDefinitionId,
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

/** A medicine as the counting sheet shows it: its id and its boxes' states. */
export type CountableRow = { id: string; packages: readonly { id: string; state: string }[] };

export type RevisionSeed = {
  /** The sheet's entries, keyed as {@link buildCountLines} reads them. */
  entries: Record<string, string>;
  /** The medicines the correction counts box by box. */
  byPackage: Record<string, boolean>;
  /** How many of the count's rows cannot be counted any more, and were left out. */
  dropped: number;
};

/**
 * A correction's first state: the recorded count, prefilled as exact text (so 1/2 goes
 * back as 1/2), because a correction is usually a small change to it.
 *
 * Only what the sheet shows is prefilled, so no hidden number can be sent: a box line
 * only while the medicine is listed and the box is still sealed or opened, and a
 * whole-medicine line only when the same count holds no box line for that medicine (the
 * sheet then counts it box by box and hides the whole field). Everything else is
 * counted in `dropped` and the sheet says so.
 */
export function revisionSeed(session: Pick<CountSession, 'lines'>, rows: readonly CountableRow[]): RevisionSeed {
  const entries: Record<string, string> = {};
  const byPackage: Record<string, boolean> = {};
  let dropped = 0;

  const listed = new Map(rows.map((row) => [row.id, row]));

  for (const line of session.lines) {
    if (!line.packageId) {
      continue;
    }

    const box = listed.get(line.medicationDefinitionId)?.packages.find((candidate) => candidate.id === line.packageId);
    if (box && (box.state === 'Sealed' || box.state === 'Opened')) {
      entries[`${line.medicationDefinitionId}:${line.packageId}`] = quantityInputText(line.observed);
      byPackage[line.medicationDefinitionId] = true;
    } else {
      dropped += 1;
    }
  }

  for (const line of session.lines) {
    if (line.packageId) {
      continue;
    }

    if (listed.has(line.medicationDefinitionId) && byPackage[line.medicationDefinitionId] !== true) {
      entries[line.medicationDefinitionId] = quantityInputText(line.observed);
    } else {
      dropped += 1;
    }
  }

  return { entries, byPackage, dropped };
}

/**
 * The counting form as "Cancel the correction" leaves it: nothing typed, no box-by-box
 * switch, nothing prefilled, and no note — a note written for a correction must not end up
 * as the reason on an ordinary count's ledger entries. The web's reset clears the same.
 */
export function clearedCountForm(): {
  entries: Record<string, string>;
  byPackage: Record<string, boolean>;
  seed: Record<string, string>;
  dropped: number;
  note: string;
} {
  return { entries: {}, byPackage: {}, seed: {}, dropped: 0, note: '' };
}

/** How a counted row differed from the record: "matched", or the signed difference, in the web's tones. */
export function describeDelta(
  adjustment: Quantity,
  t: Translate,
): { tone: 'positive' | 'warning'; text: string } {
  if (adjustment.numerator === 0) {
    return { tone: 'positive', text: t('countingMatched') };
  }

  return adjustment.numerator > 0
    ? { tone: 'positive', text: `${t('countingDelta')}: +${formatQuantity(adjustment)}` }
    : { tone: 'warning', text: `${t('countingDelta')}: ${formatQuantity(adjustment)}` };
}

/** A calendar day typed as `YYYY-MM-DD` and real: 2026-02-30 is not a day. */
export function isValidDay(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) {
    return false;
  }

  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * A refusal that says the command's goal is already reached: a box the server says is
 * not retired is back, a loan it says is already returned is home. The web shows these
 * as errors for a double click; the phone, replaying a command whose answer never
 * arrived, treats them as done rather than as a failure to show.
 */
export function alreadyDone(kind: string, code: string): boolean {
  return (
    (kind === 'package.reinstate' && code === 'package_not_retired') ||
    (kind === 'loan.return' && code === 'already_returned')
  );
}

/**
 * The allocations of a dose that a correction may move: those drawn from the loose stock
 * or from a box still sealed or opened. One from a box disposed, lost or archived since is
 * left out, as the server refuses it (`source_retired`) — so the phone never queues a
 * correction whose local effect it would have to skip.
 */
export function correctableAllocations<T extends { sourceInUse: boolean }>(allocations: readonly T[]): T[] {
  return allocations.filter((allocation) => allocation.sourceInUse);
}

/**
 * Whether History offers to correct where a recorded dose was drawn from: a dose that drew
 * on tracked stock and has an allocation listed that may still be moved
 * ({@link correctableAllocations}), with no correction of it waiting to sync (a pending
 * allocation has no server id to correct yet).
 */
export function canCorrectSource(row: {
  stockSource: string;
  outcome: string;
  medicationId: string | null;
  allocations: readonly { id: string; sourceInUse: boolean }[];
  correctionPending: boolean;
}): boolean {
  return (
    row.stockSource === 'TrackedInventory' &&
    row.outcome !== 'Skipped' &&
    row.medicationId !== null &&
    correctableAllocations(row.allocations).length > 0 &&
    !row.correctionPending &&
    row.allocations.every((allocation) => !allocation.id.startsWith('pending:'))
  );
}

/**
 * The ledger's reason column: the server writes a correction's reason and a count's note
 * to it, and refuses either when longer.
 */
export const LEDGER_REASON_MAX = 200;

export type CorrectionChoice = 'SpecificPackage' | 'LooseStock';

export type CorrectionOutcome =
  | { ok: true; body: CorrectAllocationRequest }
  | { ok: false; error: MessageKey };

/**
 * The correction sheet as the server's request, refusing what the server would refuse so
 * the person hears it now: a box must be chosen and be one the dose may draw from, the
 * source must change, and the target must hold the whole amount (compared exactly) — a
 * correction never makes stock negative. The reason is trimmed and sent blank as null.
 */
export function buildCorrection(
  allocation: { packageId: string | null; quantity: Quantity },
  choice: CorrectionChoice,
  packageId: string | null,
  reason: string,
  targets: { boxes: readonly { id: string; remaining: Quantity }[]; loose: Quantity },
): CorrectionOutcome {
  if (choice === 'SpecificPackage' && packageId === null) {
    return { ok: false, error: 'errorPackageNotFound' };
  }

  const to = choice === 'LooseStock' ? null : packageId;
  if (to === allocation.packageId) {
    return { ok: false, error: 'errorSameSource' };
  }

  const box = to === null ? null : targets.boxes.find((candidate) => candidate.id === to);
  if (to !== null && !box) {
    return { ok: false, error: 'errorTargetNotEligible' };
  }

  const balance = box ? box.remaining : targets.loose;
  if (compareQuantities(balance, allocation.quantity) < 0) {
    return { ok: false, error: 'errorTargetInsufficientStock' };
  }

  const trimmed = reason.trim().slice(0, LEDGER_REASON_MAX).trim();
  return { ok: true, body: { target: choice, packageId: to, reason: trimmed === '' ? null : trimmed } };
}

/** The server's `PharmaceuticalForm` names, in the web's order. */
export const FORMS = [
  'Tablet', 'Capsule', 'OralLiquid', 'Drops', 'Sachet', 'Suppository', 'Injection',
  'Cream', 'Ointment', 'Gel', 'Patch', 'InhalerSpray', 'NasalSpray', 'EyeDrops', 'EarDrops', 'Other',
] as const;

export type PharmaceuticalForm = (typeof FORMS)[number];

export const FORM_KEYS: Record<PharmaceuticalForm, MessageKey> = {
  Tablet: 'formTablet',
  Capsule: 'formCapsule',
  OralLiquid: 'formOralLiquid',
  Drops: 'formDrops',
  Sachet: 'formSachet',
  Suppository: 'formSuppository',
  Injection: 'formInjection',
  Cream: 'formCream',
  Ointment: 'formOintment',
  Gel: 'formGel',
  Patch: 'formPatch',
  InhalerSpray: 'formInhalerSpray',
  NasalSpray: 'formNasalSpray',
  EyeDrops: 'formEyeDrops',
  EarDrops: 'formEarDrops',
  Other: 'formOther',
};

/**
 * The unit the server gives a medicine whose form is known and whose unit was not
 * named — its `FormDefaults.DefaultUnitFor`, kept in step by a contract test. The phone
 * shows it on the provisional row and never sends it, so the server's rule stays the
 * only rule.
 */
export function defaultUnitFor(form: string): string {
  switch (form) {
    case 'Tablet':
      return 'Tablet';
    case 'Capsule':
      return 'Capsule';
    case 'OralLiquid':
      return 'Milliliter';
    case 'Drops':
    case 'EyeDrops':
    case 'EarDrops':
      return 'Drop';
    case 'Sachet':
      return 'Sachet';
    case 'Suppository':
      return 'Suppository';
    case 'Injection':
      return 'Ampoule';
    case 'Cream':
    case 'Ointment':
    case 'Gel':
      return 'Gram';
    case 'Patch':
      return 'Patch';
    case 'InhalerSpray':
    case 'NasalSpray':
      return 'Puff';
    default:
      return 'Dose';
  }
}

export type PersonOutcome = { ok: true; body: { name: string } } | { ok: false; error: MessageKey };

/** A person's name as the server takes it: trimmed, present, at most 160 characters. */
export function buildPerson(name: string): PersonOutcome {
  const trimmed = name.trim();
  if (trimmed === '' || trimmed.length > 160) {
    return { ok: false, error: 'personNameRequired' };
  }

  return { ok: true, body: { name: trimmed } };
}

export type MedicationForm = {
  name: string;
  form: string;
  strength: string;
  capacity: string;
  coverage: string;
};

export type MedicationOutcome =
  | { ok: true; body: Omit<CreateMedicationRequest, 'id' | 'idempotencyKey'> }
  | { ok: false; error: MessageKey };

const COVERAGES: readonly string[] = ['Unspecified', 'InsuranceCovered', 'SelfPaid'];

/**
 * What the medication sheet asks, as the server's request: the web's everyday fields
 * with the same limits, the box size exact, blanks sent as null rather than "".
 */
export function buildMedication(form: MedicationForm): MedicationOutcome {
  const name = form.name.trim();
  if (name === '' || name.length > 200) {
    return { ok: false, error: 'medicationNameRequired' };
  }

  if (!(FORMS as readonly string[]).includes(form.form) || !COVERAGES.includes(form.coverage)) {
    return { ok: false, error: 'errorGeneric' };
  }

  const strength = form.strength.trim();
  if (strength.length > 100) {
    return { ok: false, error: 'errorGeneric' };
  }

  const capacity = form.capacity.trim() === '' ? null : parseQuantity(form.capacity);
  if (form.capacity.trim() !== '' && (!capacity || capacity.numerator <= 0)) {
    return { ok: false, error: 'invalidAmount' };
  }

  return {
    ok: true,
    body: {
      name,
      form: form.form,
      strength: strength === '' ? null : strength,
      defaultPackageCapacityNumerator: capacity?.numerator ?? null,
      defaultPackageCapacityDenominator: capacity?.denominator ?? null,
      coverage: form.coverage,
    },
  };
}

/**
 * An exact amount as a person would type it back: `20`, `1/2`, `1 2/5`. Every sheet that
 * seeds an amount field uses this rather than {@link formatQuantity}, whose `½` a person
 * cannot type back on a phone keyboard and {@link parseQuantity} does not read.
 */
export function quantityInputText(value: Quantity): string {
  // Reduced first, as the web's copy does: 4/2 would otherwise be written `2 0/2`.
  const { numerator, denominator } = reduce(value.numerator, value.denominator);
  if (denominator === 1) {
    return String(numerator);
  }

  const sign = numerator < 0 ? '-' : '';
  const magnitude = Math.abs(numerator);
  const whole = Math.floor(magnitude / denominator);
  const remainder = magnitude % denominator;

  return whole === 0 ? `${sign}${remainder}/${denominator}` : `${sign}${whole} ${remainder}/${denominator}`;
}

/**
 * A medicine as the phone cached it, every detail the server's PUT replaces. `form` is
 * null on a row cached before schema v9 and not refreshed since: the server never stores
 * a medicine without one, so the details are not on the phone yet and nothing may be
 * sent back in their place.
 */
export type MedicationDetails = {
  id: string;
  name: string;
  form: string | null;
  unit: string;
  strength: string | null;
  brand: string | null;
  manufacturer: string | null;
  activeIngredients: string[];
  defaultCapacity: Quantity | null;
  category: string | null;
  tags: string[];
  notes: string | null;
  cautionDoNotTakeWith: string | null;
  cautionFoodsToAvoid: string | null;
  cautionThingsToDo: string | null;
  cautionThingsToAvoid: string | null;
  cautionWarning: string | null;
  coverage: string | null;
  doNotTakeWithTags: string[];
  /** False until the first sync after the upgrade brings the details. */
  detailsCached: boolean;
};

export type MedicationUpdateOutcome =
  | { ok: true; body: UpdateMedicationRequest }
  | { ok: false; error: MessageKey };

/**
 * The edit sheet as the server's whole-definition PUT: the shown fields by the add
 * sheet's rules and limits, every other detail exactly as cached, never blanked.
 *
 * The unit stays as cached while the form does; a new form sends none, so the server
 * derives it as it does on create. The web follows the same rule
 * (`apps/web/src/lib/medication-definition.ts`): both clients send the unit and the
 * manufacturer back rather than resetting them.
 */
export function buildMedicationUpdate(cached: MedicationDetails, form: MedicationForm): MedicationUpdateOutcome {
  if (!cached.detailsCached || cached.form === null) {
    return { ok: false, error: 'medicationDetailsNotSynced' };
  }

  const shown = buildMedication(form);
  if (!shown.ok) {
    return shown;
  }

  const typed =
    shown.body.defaultPackageCapacityNumerator == null
      ? null
      : { numerator: shown.body.defaultPackageCapacityNumerator, denominator: shown.body.defaultPackageCapacityDenominator ?? 1 };
  // An untouched box size goes back as the very pair the server sent.
  const capacity =
    typed && cached.defaultCapacity && compareQuantities(typed, cached.defaultCapacity) === 0 ? cached.defaultCapacity : typed;

  return {
    ok: true,
    body: {
      name: shown.body.name,
      form: shown.body.form,
      unit: shown.body.form === cached.form ? cached.unit : null,
      strength: shown.body.strength ?? null,
      brand: cached.brand,
      manufacturer: cached.manufacturer,
      activeIngredients: [...cached.activeIngredients],
      defaultPackageCapacityNumerator: capacity?.numerator ?? null,
      defaultPackageCapacityDenominator: capacity?.denominator ?? null,
      category: cached.category,
      tags: [...cached.tags],
      notes: cached.notes,
      cautionDoNotTakeWith: cached.cautionDoNotTakeWith,
      cautionFoodsToAvoid: cached.cautionFoodsToAvoid,
      cautionThingsToDo: cached.cautionThingsToDo,
      cautionThingsToAvoid: cached.cautionThingsToAvoid,
      cautionWarning: cached.cautionWarning,
      coverage: shown.body.coverage ?? 'Unspecified',
      doNotTakeWithTags: [...cached.doNotTakeWithTags],
    },
  };
}

/**
 * What archiving keeps and what it pauses, in the web dialog's words and order, as one
 * text for the phone's confirmation. `standingPlans` counts the plans not already paused.
 */
export function archiveMessage(kind: 'person' | 'medication', standingPlans: number, t: Translate): string {
  const parts =
    kind === 'person'
      ? [
          t('archivePersonKeeps'),
          standingPlans > 0
            ? `${t('archivePersonPausesPlansBefore')} ${standingPlans} ${t('archivePersonPausesPlansAfter')}`
            : t('archivePersonNoPlans'),
        ]
      : [
          t('archiveKeeps'),
          standingPlans > 0
            ? `${t('archiveStopsPlansBefore')} ${standingPlans} ${t('archiveStopsPlansAfter')}`
            : t('archiveNoPlans'),
          t('archiveReversible'),
        ];

  return parts.join('\n\n');
}

/** The later of two `YYYY-MM-DD` days; a missing second day yields the first. The web's `laterOf`. */
export function laterOf(day: string, other: string | null | undefined): string {
  return other && other > day ? other : day;
}

/**
 * The id a version appended on the phone goes by until the server names it, one per
 * version number. The number matters: the reminder query leaves out the history row whose
 * id is the plan's current one, so two queued appends under one id (an edit after an
 * edit, or after a restart) would hide the version between them, and the wrong version
 * would remind.
 */
export function pendingVersionId(planId: string, versionNumber: number): string {
  return `pending:${planId}:${versionNumber}`;
}

/**
 * A plan as the phone cached it: every detail the server's PUT replaces. The Plans
 * screen's row is one. `detailsCached` is false on a row cached before schema v10 and
 * not refreshed since, whose minimum gap and instructions are not on the phone yet.
 */
export type PlanDetails = {
  id: string;
  personId: string;
  medicationId: string;
  dose: Quantity;
  kind: 'Scheduled' | 'AsNeeded';
  pattern: RecurrencePattern;
  weekdayMask: number | null;
  intervalDays: number | null;
  dayOfMonth: number | null;
  intervalMonths: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  localTime: string | null;
  timeZoneId: string;
  dayPeriod: string | null;
  mealRelation: string | null;
  minimumIntervalMinutes: number | null;
  instructions: string | null;
  detailsCached: boolean;
};

/**
 * The edit sheet's first state: the cached version as the add sheet's fields, the dose
 * as exact text (so 1/2 goes back as 1/2), and a start that is today unless the version
 * starts later — the web's default, so the edit reaches no day before it is made.
 */
export function planEditSeed(row: PlanDetails, today: string): PlanForm {
  return {
    personId: row.personId,
    medicationId: row.medicationId,
    dose: quantityInputText(row.dose),
    schedule: row.kind === 'AsNeeded' ? 'AsNeeded' : row.pattern,
    weekdayMask: row.weekdayMask ?? 0,
    intervalDays: row.intervalDays === null ? '2' : String(row.intervalDays),
    dayOfMonth: row.dayOfMonth === null ? '1' : String(row.dayOfMonth),
    intervalMonths: row.intervalMonths === null ? '1' : String(row.intervalMonths),
    localTime: row.localTime?.slice(0, 5) ?? '08:00',
    dayPeriod: row.dayPeriod ?? '',
    mealRelation: row.mealRelation ?? '',
    effectiveFrom: laterOf(today, row.effectiveFrom),
    effectiveTo: row.effectiveTo ?? '',
  };
}

export type PlanUpdateOutcome = { ok: true; body: UpdatePlanRequest } | { ok: false; error: MessageKey };

/**
 * The edit sheet as the server's whole-version PUT: the shown fields by the add sheet's
 * rules, the person and medicine always the cached ones, and the minimum gap and the
 * instructions exactly as cached, null included — the server drops what is omitted.
 *
 * Stricter than the web in one place: the start may not be cleared. A version with no
 * start has always started, so it would govern every past day and rewrite history.
 */
export function buildPlanUpdate(cached: PlanDetails, form: PlanForm, timeZoneId: string): PlanUpdateOutcome {
  if (!cached.detailsCached) {
    return { ok: false, error: 'planDetailsNotSynced' };
  }

  const from = form.effectiveFrom.trim();
  if (from === '') {
    return { ok: false, error: 'invalidDate' };
  }

  // The server's only date rule for an edit, heard now rather than after the next sync.
  if (isValidDay(from) && cached.effectiveFrom !== null && from < cached.effectiveFrom) {
    return { ok: false, error: 'errorBeforeCurrentVersion' };
  }

  const shown = buildPlan({ ...form, personId: cached.personId, medicationId: cached.medicationId }, timeZoneId);
  if (!shown.ok) {
    return shown;
  }

  return {
    ok: true,
    body: { ...shown.body, minimumIntervalMinutes: cached.minimumIntervalMinutes, instructions: cached.instructions },
  };
}

/** A cached version in the columns a phone edit compares, as the queue's SQL reads them. */
export type PlanVersionFields = {
  doseNumerator: number;
  doseDenominator: number;
  kind: string;
  pattern: string;
  weekdayMask: number | null;
  intervalDays: number | null;
  dayOfMonth: number | null;
  intervalMonths: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  localTime: string | null;
  timeZoneId: string;
  dayPeriod: string | null;
  mealRelation: string | null;
  minimumIntervalMinutes: number | null;
  instructions: string | null;
};

/**
 * Whether a queued edit would change nothing about the cached version — the server's
 * no-op rule. Re-applied after a refresh that already lists the version the server
 * appended for it, the edit must not stack a second one on the phone.
 */
export function planUpdateIsNoOp(current: PlanVersionFields, body: UpdatePlanRequest): boolean {
  const same = <T>(a: T | null | undefined, b: T | null | undefined) => (a ?? null) === (b ?? null);
  const instructions = (value: string | null | undefined) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

  return (
    compareQuantities(
      { numerator: current.doseNumerator, denominator: current.doseDenominator },
      { numerator: body.doseNumerator, denominator: body.doseDenominator },
    ) === 0 &&
    current.kind === body.kind &&
    current.pattern === body.pattern &&
    same(current.weekdayMask, body.weekdayMask) &&
    same(current.intervalDays, body.intervalDays) &&
    same(current.dayOfMonth, body.dayOfMonth) &&
    same(current.intervalMonths, body.intervalMonths) &&
    same(current.effectiveFrom, body.effectiveFrom) &&
    same(current.effectiveTo, body.effectiveTo) &&
    same(current.localTime, body.localTime) &&
    current.timeZoneId === body.timeZoneId &&
    same(current.dayPeriod, body.dayPeriod) &&
    same(current.mealRelation, body.mealRelation) &&
    same(current.minimumIntervalMinutes, body.minimumIntervalMinutes) &&
    instructions(current.instructions) === instructions(body.instructions)
  );
}

/** A cached plan in the columns {@link planUpdateIsNoOp} compares. */
export function planDetailsAsVersion(row: PlanDetails): PlanVersionFields {
  return {
    doseNumerator: row.dose.numerator,
    doseDenominator: row.dose.denominator,
    kind: row.kind,
    pattern: row.pattern,
    weekdayMask: row.weekdayMask,
    intervalDays: row.intervalDays,
    dayOfMonth: row.dayOfMonth,
    intervalMonths: row.intervalMonths,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    localTime: row.localTime,
    timeZoneId: row.timeZoneId,
    dayPeriod: row.dayPeriod,
    mealRelation: row.mealRelation,
    minimumIntervalMinutes: row.minimumIntervalMinutes,
    instructions: row.instructions,
  };
}

/**
 * Whether an edit changes nothing but its start. The seed starts today, so an untouched
 * Save of a plan that started earlier differs from the cached version in the start
 * alone — and the server, which counts the start, would append a version from today.
 * That version would hide today's doses until the next sync and then list a slot already
 * recorded under the old version as due again. Such an edit is not queued: a version
 * that only restarts the same schedule changes nothing about any day.
 */
export function planEditChangesNothing(cached: PlanDetails, body: UpdatePlanRequest): boolean {
  return planUpdateIsNoOp(planDetailsAsVersion(cached), { ...body, effectiveFrom: cached.effectiveFrom });
}

/** The web's schedule choices: the five patterns, and "as needed" standing in for a kind. */
export const SCHEDULES = ['Daily', 'SelectedWeekdays', 'EveryNDays', 'DayOfMonth', 'EveryNMonths', 'AsNeeded'] as const;

export type ScheduleChoice = (typeof SCHEDULES)[number];

export const SCHEDULE_KEYS: Record<ScheduleChoice, MessageKey> = {
  Daily: 'scheduleDaily',
  SelectedWeekdays: 'scheduleWeekdays',
  EveryNDays: 'scheduleInterval',
  DayOfMonth: 'patternDayOfMonth',
  EveryNMonths: 'patternEveryNMonths',
  AsNeeded: 'scheduleAsNeeded',
};

export const DAY_PERIODS = ['Morning', 'Noon', 'Afternoon', 'Evening', 'Night', 'Bedtime'] as const;

// "Aç karnına" and "tok karnına" lead, as on the web: the two a Turkish prescription
// gives most often, and opposites. The three meal-relative ones follow.
export const MEAL_RELATIONS = ['Fasting', 'FullStomach', 'BeforeFood', 'WithFood', 'AfterFood'] as const;

export type PlanForm = {
  personId: string;
  medicationId: string;
  dose: string;
  schedule: ScheduleChoice;
  weekdayMask: number;
  intervalDays: string;
  dayOfMonth: string;
  intervalMonths: string;
  /** `HH:MM`; read only by a schedule with no day period. */
  localTime: string;
  /** A `DayPeriod` name, or '' for an exact time (scheduled) or no preference (as needed). */
  dayPeriod: string;
  /** A `MealRelation` name, or '' for none. */
  mealRelation: string;
  effectiveFrom: string;
  effectiveTo: string;
};

export type PlanOutcome =
  | { ok: true; body: Omit<CreatePlanRequest, 'id' | 'idempotencyKey'> }
  | { ok: false; error: MessageKey };

/**
 * The plan sheet as the server's request, by the web form's rules and the server's: each
 * pattern owns exactly its fields; a schedule is pinned to a clock time or a part of the
 * day, never both; an as-needed plan is sent as daily with no clock and may keep a
 * preference; the two patterns anchored on the start need one. Refused here so the
 * person hears it now rather than from a rejection after the next sync.
 */
export function buildPlan(form: PlanForm, timeZoneId: string): PlanOutcome {
  if (form.personId === '' || form.medicationId === '') {
    return { ok: false, error: 'planNeedsPersonAndMedication' };
  }

  const dose = parseQuantity(form.dose);
  if (!dose || dose.numerator <= 0) {
    return { ok: false, error: 'invalidAmount' };
  }

  const scheduled = form.schedule !== 'AsNeeded';
  const pattern: RecurrencePattern = form.schedule === 'AsNeeded' ? 'Daily' : form.schedule;

  let weekdayMask: number | null = null;
  let intervalDays: number | null = null;
  let dayOfMonth: number | null = null;
  let intervalMonths: number | null = null;

  if (pattern === 'SelectedWeekdays') {
    if (form.weekdayMask < 1 || form.weekdayMask > 127) {
      return { ok: false, error: 'weekdaysRequired' };
    }
    weekdayMask = form.weekdayMask;
  } else if (pattern === 'EveryNDays') {
    intervalDays = wholeNumber(form.intervalDays, 1, 3650);
    if (intervalDays === null) {
      return { ok: false, error: 'intervalDaysInvalid' };
    }
  } else if (pattern === 'DayOfMonth') {
    dayOfMonth = wholeNumber(form.dayOfMonth, 1, 31);
    if (dayOfMonth === null) {
      return { ok: false, error: 'dayOfMonthInvalid' };
    }
  } else if (pattern === 'EveryNMonths') {
    intervalMonths = wholeNumber(form.intervalMonths, 1, 120);
    if (intervalMonths === null) {
      return { ok: false, error: 'intervalMonthsInvalid' };
    }
  }

  const effectiveFrom = form.effectiveFrom.trim() === '' ? null : form.effectiveFrom.trim();
  const effectiveTo = form.effectiveTo.trim() === '' ? null : form.effectiveTo.trim();
  if ((effectiveFrom !== null && !isValidDay(effectiveFrom)) || (effectiveTo !== null && !isValidDay(effectiveTo))) {
    return { ok: false, error: 'invalidDate' };
  }

  if (effectiveFrom !== null && effectiveTo !== null && effectiveTo < effectiveFrom) {
    return { ok: false, error: 'endBeforeStart' };
  }

  if ((pattern === 'EveryNDays' || pattern === 'EveryNMonths') && effectiveFrom === null) {
    return { ok: false, error: 'startRequired' };
  }

  const dayPeriod = form.dayPeriod === '' ? null : form.dayPeriod;
  const mealRelation = form.mealRelation === '' ? null : form.mealRelation;
  if (
    (dayPeriod !== null && !(DAY_PERIODS as readonly string[]).includes(dayPeriod)) ||
    (mealRelation !== null && !(MEAL_RELATIONS as readonly string[]).includes(mealRelation))
  ) {
    return { ok: false, error: 'errorGeneric' };
  }

  let localTime: string | null = null;
  if (scheduled && dayPeriod === null) {
    if (!isValidTime(form.localTime)) {
      return { ok: false, error: 'timeInvalid' };
    }
    localTime = `${form.localTime.trim()}:00`;
  }

  return {
    ok: true,
    body: {
      personId: form.personId,
      medicationDefinitionId: form.medicationId,
      doseNumerator: dose.numerator,
      doseDenominator: dose.denominator,
      timeZoneId,
      kind: scheduled ? 'Scheduled' : 'AsNeeded',
      pattern,
      weekdayMask,
      intervalDays,
      dayOfMonth,
      intervalMonths,
      effectiveFrom,
      effectiveTo,
      localTime,
      dayPeriod,
      mealRelation,
    },
  };
}

function wholeNumber(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }

  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

/** A clock time typed as `HH:MM`, 24-hour. */
export function isValidTime(text: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text.trim());
}
