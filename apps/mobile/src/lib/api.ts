import type { Quantity } from './quantity';
import { exportFilename } from './reports';

/**
 * The server contract, as the device sees it.
 *
 * Every call carries the bearer token the mobile sign-in returns, plus the custom
 * client header the API requires on mutations.
 */

export const DEFAULT_API_URL =
  process.env.EXPO_PUBLIC_API_URL || 'https://medicationtracker.rapidconfigs.com';

/** A refusal the server expressed as a stable code the client can translate. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
  }

  /**
   * True when the server made a decision and will make the same one again.
   *
   * A refused command must leave the outbox — retrying it forever would be a queue
   * that never drains. A network failure or a server fault is the opposite: the
   * command has not been decided and must be retried.
   */
  get isFinal(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

/** The network itself failed, so the command's fate is unknown and it must be retried. */
export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super('network_unavailable');
    this.name = 'NetworkError';
    this.cause = cause;
  }
}

export type ApiQuantity = Quantity & { display: string };

export type SessionResponse = {
  accountId: string;
  households: { id: string; name: string }[];
};

export type AuthResponse = {
  accountId: string;
  householdId?: string;
  accessToken: string | null;
};

export type RecurrencePattern = 'Daily' | 'SelectedWeekdays' | 'EveryNDays' | 'DayOfMonth' | 'EveryNMonths';

/**
 * One "do not take with" warning on a dose row: the other medicine, the household's own
 * words that matched, and whose tag it came from. Never a block (ADR 0016).
 */
export type DoseConflict = {
  medicationDefinitionId: string;
  medicationName: string;
  matched: string[];
  notedOnMedicationDefinitionId: string;
  notedOn: string;
};

export type DueDose = {
  planId: string;
  planVersionId: string;
  personId: string;
  medicationDefinitionId: string;
  dose: ApiQuantity;
  kind: 'Scheduled' | 'AsNeeded';
  localTime: string | null;
  dayPeriod: string | null;
  mealRelation: string | null;
  scheduledFor: string | null;
  availableTotal: ApiQuantity;
  hasEnoughStock: boolean;
  recordedOutcome: 'Taken' | 'Skipped' | 'PartialDose' | 'ExtraDose' | null;
  recordedAdministrationId: string | null;
  /** Empty when nothing matched. Additive on the wire; an older server simply omits it. */
  conflicts?: DoseConflict[];
};

export type TodayResponse = {
  date: string;
  due: DueDose[];
};

export type WorkspacePackage = {
  id: string;
  ordinal: number;
  /** The household's own name for the box, shown instead of the ordinal when set. */
  label?: string | null;
  state: 'Sealed' | 'Opened' | 'Disposed' | 'Lost' | 'Archived';
  isEmpty: boolean;
  nominalCapacity: ApiQuantity;
  remaining: ApiQuantity;
  unit: string;
  expiresOn?: string | null;
  ownerPersonId: string | null;
  holderPersonId: string | null;
  isPinned: boolean;
  /** Overrides the medicine's coverage for this box; null inherits it. */
  coverage?: string | null;
  acquiredOn?: string | null;
  lotNumber?: string | null;
  barcode?: string | null;
  source?: string | null;
  storageLocation?: string | null;
  note?: string | null;
};

/** The edit sheet's request: the server replaces every detail, so all of them travel. */
export type UpdatePackageRequest = {
  label: string | null;
  coverage: string | null;
  expiresOn: string | null;
  acquiredOn: string | null;
  lotNumber: string | null;
  barcode: string | null;
  source: string | null;
  storageLocation: string | null;
  note: string | null;
};

/**
 * The three creates a phone may send twice. The id is the phone's own, so the provisional
 * row it shows offline is the row the server will keep; the key makes the second send
 * answer with the first create instead of a second person, medicine or plan.
 */
export type CreatePersonRequest = { id: string; name: string; idempotencyKey: string };

export type CreateMedicationRequest = {
  id: string;
  name: string;
  /** A `PharmaceuticalForm` name; the server derives the unit from it when none is sent. */
  form: string;
  unit?: string | null;
  strength?: string | null;
  defaultPackageCapacityNumerator?: number | null;
  defaultPackageCapacityDenominator?: number | null;
  coverage?: string | null;
  idempotencyKey: string;
};

/**
 * A medicine's whole definition, as the server's PUT replaces it: every detail at once.
 * The phone shows only the everyday fields and sends the rest back exactly as cached.
 * `unit` null asks the server to derive it from the form.
 */
export type UpdateMedicationRequest = {
  name: string;
  form: string;
  unit: string | null;
  strength: string | null;
  brand: string | null;
  manufacturer: string | null;
  activeIngredients: string[];
  defaultPackageCapacityNumerator: number | null;
  defaultPackageCapacityDenominator: number | null;
  category: string | null;
  tags: string[];
  notes: string | null;
  cautionDoNotTakeWith: string | null;
  cautionFoodsToAvoid: string | null;
  cautionThingsToDo: string | null;
  cautionThingsToAvoid: string | null;
  cautionWarning: string | null;
  coverage: string;
  doNotTakeWithTags: string[];
};

export type CreatePlanRequest = {
  id: string;
  personId: string;
  medicationDefinitionId: string;
  doseNumerator: number;
  doseDenominator: number;
  timeZoneId: string;
  kind: 'Scheduled' | 'AsNeeded';
  pattern: RecurrencePattern;
  weekdayMask: number | null;
  intervalDays: number | null;
  dayOfMonth: number | null;
  intervalMonths: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  /** `HH:mm:ss`, only for a schedule with no day period. */
  localTime: string | null;
  dayPeriod: string | null;
  mealRelation: string | null;
  idempotencyKey: string;
};

/**
 * A plan edit: the server's PUT replaces the whole version, so the minimum gap and the
 * instructions the phone does not show go back exactly as cached — an omitted one would
 * be dropped from the new version. No id and no key: an edit that changes nothing is a
 * no-op on the server, which is what makes a resend safe.
 */
export type UpdatePlanRequest = Omit<CreatePlanRequest, 'id' | 'idempotencyKey'> & {
  minimumIntervalMinutes: number | null;
  instructions: string | null;
};

/** What a create answers: the id (the phone's own) and whether this was the second send. */
export type CreatedResponse = { id: string; replayed: boolean };

/** One effective-dated version of a plan, as the workspace lists them under the plan. */
export type WorkspacePlanVersion = {
  versionId: string;
  versionNumber: number;
  dose: ApiQuantity;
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
  isPaused: boolean;
};

/** A medicine's caution notes, in the workspace's one wire shape. */
export type WorkspaceCautions = {
  doNotTakeWith: string | null;
  foodsToAvoid: string | null;
  thingsToDo: string | null;
  thingsToAvoid: string | null;
  warning: string | null;
};

export type WorkspaceResponse = {
  householdId: string;
  people: { id: string; name: string; isArchived: boolean }[];
  medications: {
    id: string;
    name: string;
    strength: string | null;
    unit: string;
    isArchived: boolean;
    total: ApiQuantity;
    packageCount: number;
    loose: ApiQuantity;
    /** 'InsuranceCovered', 'SelfPaid' or 'Unspecified' (treated as covered). */
    coverage?: string;
    /** The catalogue's usual box size; null when the household never said. */
    defaultPackageCapacity?: ApiQuantity | null;
    /**
     * The rest of the definition, read since schema v9 because the server replaces every
     * detail at once and the edit sheet must send back what it does not show. Additive:
     * an older server omits them, the phone caches no form, and the sheet refuses to edit.
     */
    form?: string;
    brand?: string | null;
    manufacturer?: string | null;
    activeIngredients?: string[] | null;
    category?: string | null;
    tags?: string[] | null;
    notes?: string | null;
    doNotTakeWithTags?: string[] | null;
    /** Null when the household recorded no caution, rather than five nulls. */
    cautions?: WorkspaceCautions | null;
    packages: { view: WorkspacePackage; activeLoanId: string | null }[];
  }[];
  plans: {
    id: string;
    versionId: string;
    personId: string;
    medicationDefinitionId: string;
    dose: ApiQuantity;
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
    /**
     * The latest version's details the phone does not show, read since schema v10 so the
     * edit sheet can send them back whole. Optional: an older server omits them, and the
     * row is then not editable until one sends them.
     */
    minimumIntervalMinutes?: number | null;
    instructions?: string | null;
    /** Set aside by the household. The server still lists it, so it can be resumed. */
    isPaused: boolean;
    /** The latest version's number. */
    versionNumber?: number;
    /**
     * Every version, oldest first, so the phone can apply the server's governing-version
     * rule to the days ahead. Additive: an older server omits it and the latest version
     * stands alone, as before.
     */
    versions?: WorkspacePlanVersion[];
  }[];
};

export type DoseSource = 'Automatic' | 'SpecificPackage' | 'LooseStock' | 'UntrackedExternal';

/** One active allocation of a recorded dose: a box (with its ordinal) or the loose stock. */
export type ActivityAllocation = {
  id: string;
  packageId: string | null;
  packageLabel: number | null;
  quantity: ApiQuantity;
};

/**
 * "I actually used Box 2": moves one allocation of a recorded dose to another source.
 * The server appends a reversal and a re-charge; the total does not change.
 */
export type CorrectAllocationRequest = {
  target: 'SpecificPackage' | 'LooseStock';
  packageId: string | null;
  reason: string | null;
};

/** The server's latest page of what happened: three streams, as the web shows them. */
export type ActivityResponse = {
  inventory: {
    id: string;
    medicationDefinitionId: string;
    entryType: string;
    packageLabel: number | null;
    quantity: ApiQuantity;
    occurredAt: string;
    recordedAt: string;
    reason: string | null;
  }[];
  administrations: {
    id: string;
    personId: string;
    medicationDefinitionId: string;
    outcome: string;
    stockSource: string;
    actualQuantity: ApiQuantity | null;
    scheduledFor: string | null;
    occurredAt: string;
    recordedAt: string;
    latenessMinutes: number | null;
    /**
     * Where the dose was drawn from: its active allocations, empty for a skipped or
     * untracked dose. Additive on the wire; an older server omits it, and then no dose
     * offers a correction.
     */
    allocations?: ActivityAllocation[];
  }[];
  allocationCorrections: {
    id: string;
    administrationEventId: string;
    fromPackageLabel: number | null;
    toPackageLabel: number | null;
    quantity: ApiQuantity;
    reason: string | null;
    recordedAt: string;
  }[];
};

export type RecordDoseRequest = {
  planVersionId?: string | null;
  personId?: string | null;
  medicationDefinitionId?: string | null;
  outcome?: string;
  source?: DoseSource;
  packageId?: string | null;
  actualQuantityNumerator?: number | null;
  actualQuantityDenominator?: number | null;
  scheduledFor?: string | null;
  occurredAt?: string | null;
  /** Written to the outbox before the request, so a replay returns the same event. */
  idempotencyKey: string;
  note?: string | null;
};

export type RecordedDoseResponse = {
  administrationEventId: string;
  replayed: boolean;
  stockSource: 'TrackedInventory' | 'UntrackedExternal' | 'NotApplicable';
  allocations: {
    allocationId: string;
    packageId: string | null;
    packageLabel: number | null;
    quantity: ApiQuantity;
  }[];
};

/** Pausing and resuming share one route; the body says which. */
export type SetPlanPausedRequest = { isPaused: boolean };

/**
 * Stock the household brought home: sealed boxes, opened boxes with what is left, or
 * a loose amount. Capacity is the box size; the server falls back to the catalogue's
 * default when it is omitted. The key makes a replay return the same boxes rather than
 * create them again.
 */
export type AddStockRequest = {
  idempotencyKey: string;
  capacityNumerator?: number | null;
  capacityDenominator?: number | null;
  fullPackages?: number;
  openedPackages?: { remainingNumerator: number; remainingDenominator?: number }[];
  looseNumerator?: number | null;
  looseDenominator?: number | null;
};

export type RetirePackageRequest = { state: 'Lost' | 'Disposed'; reason?: string | null };

/** One counted target: the whole medicine, or one box when `packageId` is set. */
export type CountLineInput = {
  medicationDefinitionId: string;
  observedNumerator: number;
  observedDenominator: number;
  packageId?: string;
};

/** A count session; the key makes a replay return the same batch rather than count twice. */
export type CountRequest = {
  idempotencyKey: string;
  lines: CountLineInput[];
  note?: string | null;
};

/**
 * One counted target inside an accepted count. `before` is what the ledger held when the
 * count was accepted, so a revision is measured against the balance then, not the original.
 */
export type CountSessionLine = {
  id: string;
  medicationDefinitionId: string;
  packageId: string | null;
  /** The box's ordinal, so the sheet can say "Kutu 3". */
  packageLabel: number | null;
  before: ApiQuantity;
  observed: ApiQuantity;
  adjustment: ApiQuantity;
};

/** An accepted count, newest first in the server's list — the web's shape. */
export type CountSession = {
  id: string;
  revisionNumber: number;
  previousBatchId: string | null;
  acceptedAt: string;
  accountId: string;
  /** False once a later revision superseded it: only the newest link may be corrected. */
  isRevisable: boolean;
  lines: CountSessionLine[];
};

/** What the server counted for one person and medicine over a period — the web's shape. */
export type AdherenceTally = {
  scheduledDoses: number;
  recordedSlots: number;
  onScheduleDoses: number;
  missedDoses: number;
  taken: number;
  skipped: number;
  partialDoses: number;
  extraDoses: number;
  recordedDoses: number;
  onScheduleRatio: { numerator: number; denominator: number } | null;
};

export type AdherenceReport = {
  from: string;
  to: string;
  timeZoneId: string;
  rows: { personId: string; medicationDefinitionId: string; tally: AdherenceTally }[];
  total: AdherenceTally;
  /** Non-empty only when a plan's stored time zone is missing from the server. */
  unknownTimeZoneIds: string[];
};

export type InventoryReportRow = {
  medicationDefinitionId: string;
  name: string;
  strength: string | null;
  unit: string;
  isArchived: boolean;
  total: ApiQuantity;
  packageCount: number;
  isForecastable: boolean;
  projectedDepletionOn: string | null;
  daysOfStockRemaining: number | null;
  isLowStock: boolean;
  hasRefillGap: boolean;
  refillGapDays: number | null;
};

export type InventoryReport = {
  asOf: string;
  rows: InventoryReportRow[];
  lowStockCount: number;
  refillGapCount: number;
};

export type ApiConfig = {
  apiUrl: string;
  accessToken: string;
};

const CLIENT_HEADER = 'X-Medication-Client';

async function request<T>(
  config: ApiConfig,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${config.apiUrl}/api${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        [CLIENT_HEADER]: '1',
        ...(init?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (caught) {
    // Reaching here means the request never got a verdict, so the caller must retry.
    throw new NetworkError(caught);
  }

  if (!response.ok) {
    throw new ApiError(response.status, await refusalCode(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

async function refusalCode(response: Response): Promise<string> {
  if (response.status === 401) {
    return 'unauthenticated';
  }

  if (response.status === 403) {
    return 'forbidden';
  }

  if (response.status === 404) {
    // The server answers a missing plan or box with a bare 404, no body.
    return 'not_found';
  }

  try {
    const body = (await response.json()) as {
      code?: string;
      error?: string;
      errors?: Record<string, string[]>;
    };

    if (body.code) {
      return body.code;
    }

    if (body.error) {
      return body.error;
    }

    if (body.errors) {
      const first = Object.values(body.errors)[0];
      if (first?.[0]) {
        return first[0];
      }
    }
  } catch {
    // A refusal with no JSON body still has its status.
  }

  return 'request_failed';
}

export const api = {
  /** Sign-in and registration need no bearer token, and ask for one back. */
  async authenticate(
    apiUrl: string,
    mode: 'login' | 'register',
    email: string,
    password: string,
    confirmPassword?: string,
  ): Promise<AuthResponse> {
    let response: Response;

    try {
      response = await fetch(`${apiUrl}/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CLIENT_HEADER]: '1' },
        body: JSON.stringify({
          email,
          password,
          // Asks the server to return a bearer token instead of only setting a cookie.
          mobile: true,
          ...(mode === 'register' ? { confirmPassword } : {}),
        }),
      });
    } catch (caught) {
      throw new NetworkError(caught);
    }

    if (!response.ok) {
      throw new ApiError(response.status, await refusalCode(response));
    }

    return (await response.json()) as AuthResponse;
  },

  session: (config: ApiConfig) => request<SessionResponse>(config, '/auth/session'),

  signOut: (config: ApiConfig) => request<void>(config, '/auth/logout', { method: 'POST' }),

  workspace: (config: ApiConfig, household: string) =>
    request<WorkspaceResponse>(config, `/households/${household}/workspace`),

  today: (config: ApiConfig, household: string, date?: string) =>
    request<TodayResponse>(config, `/households/${household}/today${date ? `?date=${date}` : ''}`),

  activity: (config: ApiConfig, household: string) =>
    request<ActivityResponse>(config, `/households/${household}/activity`),

  recordDose: (config: ApiConfig, household: string, body: RecordDoseRequest) =>
    request<RecordedDoseResponse>(config, `/households/${household}/administrations`, {
      method: 'POST',
      body,
    }),

  /**
   * Corrects a dose's stock source. A resend after a lost answer is answered as the
   * correction already made (`replayed`), not refused.
   */
  correctAllocation: (
    config: ApiConfig,
    household: string,
    administrationId: string,
    allocationId: string,
    body: CorrectAllocationRequest,
  ) =>
    request<{ allocationId: string; packageId: string | null; packageLabel: number | null; quantity: ApiQuantity; replayed?: boolean }>(
      config,
      `/households/${household}/administrations/${administrationId}/allocations/${allocationId}/correction`,
      { method: 'POST', body },
    ),

  setPlanPaused: (config: ApiConfig, household: string, planId: string, body: SetPlanPausedRequest) =>
    request<{ versionId: string; versionNumber: number; isPaused: boolean }>(
      config,
      `/households/${household}/plans/${planId}/paused`,
      { method: 'POST', body },
    ),

  addStock: (config: ApiConfig, household: string, medicationId: string, body: AddStockRequest) =>
    request<{ packages: unknown[]; replayed?: boolean }>(
      config,
      `/households/${household}/inventory/${medicationId}/stock`,
      { method: 'POST', body },
    ),

  pinPackage: (config: ApiConfig, household: string, packageId: string) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}/pin`, {
      method: 'POST',
    }),

  retirePackage: (config: ApiConfig, household: string, packageId: string, body: RetirePackageRequest) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}/retire`, {
      method: 'POST',
      body,
    }),

  endPlan: (config: ApiConfig, household: string, planId: string, body: { endsOn: string }) =>
    request<{ versionId: string; versionNumber: number; effectiveTo: string }>(
      config,
      `/households/${household}/plans/${planId}/end`,
      { method: 'POST', body },
    ),

  restartPlan: (config: ApiConfig, household: string, planId: string, body: { startsOn: string }) =>
    request<{ versionId: string; versionNumber: number; effectiveFrom: string }>(
      config,
      `/households/${household}/plans/${planId}/restart`,
      { method: 'POST', body },
    ),

  unpinPackage: (config: ApiConfig, household: string, packageId: string) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}/pin`, { method: 'DELETE' }),

  reinstatePackage: (config: ApiConfig, household: string, packageId: string) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}/reinstate`, {
      method: 'POST',
      body: {},
    }),

  updatePackage: (config: ApiConfig, household: string, packageId: string, body: UpdatePackageRequest) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}`, { method: 'PUT', body }),

  assignPackage: (config: ApiConfig, household: string, packageId: string, body: { personId: string | null }) =>
    request<void>(config, `/households/${household}/inventory/packages/${packageId}/owner`, {
      method: 'POST',
      body,
    }),

  lendPackage: (config: ApiConfig, household: string, packageId: string, body: { borrowerPersonId: string }) =>
    request<{ id: string; replayed?: boolean }>(config, `/households/${household}/inventory/packages/${packageId}/loans`, {
      method: 'POST',
      body,
    }),

  returnLoan: (config: ApiConfig, household: string, loanId: string) =>
    request<void>(config, `/households/${household}/inventory/loans/${loanId}/return`, { method: 'POST', body: {} }),

  createPerson: (config: ApiConfig, household: string, body: CreatePersonRequest) =>
    request<CreatedResponse>(config, `/households/${household}/people`, { method: 'POST', body }),

  createMedication: (config: ApiConfig, household: string, body: CreateMedicationRequest) =>
    request<CreatedResponse>(config, `/households/${household}/medication-definitions`, { method: 'POST', body }),

  renamePerson: (config: ApiConfig, household: string, personId: string, body: { name: string }) =>
    request<void>(config, `/households/${household}/people/${personId}`, { method: 'PUT', body }),

  /** Archives the person and pauses their plans; nothing is deleted. */
  archivePerson: (config: ApiConfig, household: string, personId: string) =>
    request<void>(config, `/households/${household}/people/${personId}`, { method: 'DELETE' }),

  restorePerson: (config: ApiConfig, household: string, personId: string) =>
    request<void>(config, `/households/${household}/people/${personId}/restore`, { method: 'POST', body: {} }),

  updateMedication: (config: ApiConfig, household: string, medicationId: string, body: UpdateMedicationRequest) =>
    request<void>(config, `/households/${household}/medication-definitions/${medicationId}`, { method: 'PUT', body }),

  /** Archives the medicine and pauses its plans; its stock and history stay. */
  archiveMedication: (config: ApiConfig, household: string, medicationId: string) =>
    request<void>(config, `/households/${household}/medication-definitions/${medicationId}`, { method: 'DELETE' }),

  restoreMedication: (config: ApiConfig, household: string, medicationId: string) =>
    request<void>(config, `/households/${household}/medication-definitions/${medicationId}/restore`, {
      method: 'POST',
      body: {},
    }),

  createPlan: (config: ApiConfig, household: string, body: CreatePlanRequest) =>
    request<CreatedResponse & { versionId: string | null }>(config, `/households/${household}/plans`, {
      method: 'POST',
      body,
    }),

  /** Appends a version to the plan; a body that changes nothing appends none. */
  updatePlan: (config: ApiConfig, household: string, planId: string, body: UpdatePlanRequest) =>
    request<{ versionId: string; versionNumber: number }>(config, `/households/${household}/plans/${planId}`, {
      method: 'PUT',
      body,
    }),

  /** For a plan made by mistake: the plan leaves every list, its recorded doses stay. */
  deletePlan: (config: ApiConfig, household: string, planId: string) =>
    request<void>(config, `/households/${household}/plans/${planId}`, { method: 'DELETE' }),

  countStock: (config: ApiConfig, household: string, body: CountRequest) =>
    request<{ batchId: string; replayed: boolean }>(config, `/households/${household}/inventory/count-sessions`, {
      method: 'POST',
      body,
    }),

  /** The newest accepted counts (the server's default page of 20), for the sheet's past counts. */
  countSessions: (config: ApiConfig, household: string) =>
    request<{ sessions: CountSession[] }>(config, `/households/${household}/inventory/count-sessions`),

  /**
   * Corrects an accepted count with a revision linked to it. The key in the body makes a
   * resend after a lost answer return the same revision; a replay omits the number.
   */
  reviseCount: (config: ApiConfig, household: string, batchId: string, body: CountRequest) =>
    request<{ batchId: string; revisionNumber?: number; replayed: boolean }>(
      config,
      `/households/${household}/inventory/count-sessions/${batchId}/revisions`,
      { method: 'POST', body },
    ),

  adherenceReport: (config: ApiConfig, household: string, from: string, to: string, timeZoneId: string) =>
    request<AdherenceReport>(
      config,
      `/households/${household}/reports/adherence?from=${from}&to=${to}&timeZoneId=${encodeURIComponent(timeZoneId)}`,
    ),

  inventoryReport: (config: ApiConfig, household: string) =>
    request<InventoryReport>(config, `/households/${household}/reports/inventory`),

  /**
   * The household's own data as the server's file: the text and the name it was given,
   * so the phone can hand the same file to the share sheet that the browser downloads.
   */
  async exportHousehold(config: ApiConfig, household: string): Promise<{ text: string; filename: string }> {
    let response: Response;

    try {
      response = await fetch(`${config.apiUrl}/api/households/${household}/export`, {
        headers: { Authorization: `Bearer ${config.accessToken}`, [CLIENT_HEADER]: '1' },
      });
    } catch (caught) {
      throw new NetworkError(caught);
    }

    if (!response.ok) {
      throw new ApiError(response.status, await refusalCode(response));
    }

    return {
      text: await response.text(),
      filename: exportFilename(response.headers.get('content-disposition'), 'medication-tracker-export.json'),
    };
  },
};
