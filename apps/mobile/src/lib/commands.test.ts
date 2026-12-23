import { describe, expect, it } from 'vitest';
import {
  alreadyDone,
  archiveMessage,
  buildAddStock,
  buildCorrection,
  buildCountLines,
  buildMedication,
  buildMedicationUpdate,
  buildPerson,
  buildPlan,
  buildPlanUpdate,
  canCorrectSource,
  carriesKeyInBody,
  clearedCountForm,
  correctableAllocations,
  LEDGER_REASON_MAX,
  defaultUnitFor,
  describeCommand,
  describeDelta,
  describeTarget,
  interleave,
  isValidDay,
  isValidTime,
  laterOf,
  pendingVersionId,
  planDetailsAsVersion,
  planEditChangesNothing,
  planEditSeed,
  planUpdateIsNoOp,
  quantityInputText,
  revisionSeed,
  type CountableRow,
  type MedicationDetails,
  type MedicationForm,
  type PlanDetails,
  type PlanForm,
  type PlanVersionFields,
} from './commands';
import type { CountSession, CountSessionLine } from './api';
import { dictionaries, errorKey, type MessageKey } from './i18n';
import { formatQuantity, parseQuantity } from './quantity';

const t = (key: MessageKey) => dictionaries.tr[key];

describe('describeCommand', () => {
  it('names each command in the web\'s words', () => {
    expect(describeCommand('plan.pause', { isPaused: true }, t)).toBe('Şimdilik ara ver');
    expect(describeCommand('plan.pause', { isPaused: false }, t)).toBe('Yeniden başla');
    expect(describeCommand('package.pin', {}, t)).toBe('Etkin kutu yap');
    expect(describeCommand('package.retire', { state: 'Lost' }, t)).toBe('Kayıp olarak işaretle');
    expect(describeCommand('package.retire', { state: 'Disposed' }, t)).toBe('Atıldı olarak işaretle');
  });

  it('spells out what stock is being added', () => {
    expect(
      describeCommand(
        'stock.add',
        { fullPackages: 2, openedPackages: [{ remainingNumerator: 8, remainingDenominator: 1 }], looseNumerator: 1, looseDenominator: 2 },
        t,
      ),
    ).toBe('Stok ekle: 2 kapalı kutu + açık kutu (8) + ½ kutusuz miktar');
    expect(describeCommand('stock.add', { fullPackages: 1, openedPackages: [] }, t)).toBe('Stok ekle: 1 kapalı kutu');
  });

  it('names the box and plan decisions that came later', () => {
    expect(describeCommand('plan.end', { endsOn: '2026-10-12' }, t)).toBe('Planı sonlandır · 2026-10-12');
    expect(describeCommand('plan.restart', { startsOn: '2026-11-01' }, t)).toBe('Yeniden başlat · 2026-11-01');
    expect(describeCommand('package.unpin', {}, t)).toBe('Etkin kutudan çıkar');
    expect(describeCommand('package.reinstate', {}, t)).toBe('Kutuyu geri getir');
    expect(describeCommand('package.update', { label: 'x' }, t)).toBe('Kutuyu düzenle');
    expect(describeCommand('package.assign', { personId: 'p1' }, t)).toBe('Kişiye ata');
    expect(describeCommand('package.assign', { personId: null }, t)).toBe('Kimseye ait değil');
    expect(describeCommand('package.lend', { borrowerPersonId: 'p2' }, t)).toBe('Ödünç ver');
    expect(describeCommand('loan.return', { packageId: 'b1' }, t)).toBe('Geri alındı');
  });

  it('says how many rows a count carries', () => {
    expect(describeCommand('inventory.count', { lines: [{}, {}, {}] }, t)).toBe('Sayım: 3 satır');
    expect(describeCommand('inventory.count', {}, t)).toBe('Sayım: 0 satır');
  });

  it('shows an unknown kind by its name rather than crashing', () => {
    expect(describeCommand('something.new', null, t)).toBe('something.new');
  });
});

describe('buildAddStock', () => {
  const twenty = { numerator: 20, denominator: 1 };

  it('builds sealed boxes, an opened box and loose stock exactly', () => {
    const outcome = buildAddStock(
      { fullPackages: '2', openedRemaining: '7,5', capacity: '', loose: '1/2' },
      twenty,
    );

    expect(outcome).toEqual({
      ok: true,
      body: {
        fullPackages: 2,
        openedPackages: [{ remainingNumerator: 15, remainingDenominator: 2 }],
        looseNumerator: 1,
        looseDenominator: 2,
      },
    });
  });

  it('sends a typed capacity and leaves it out when the catalogue default is used', () => {
    const typed = buildAddStock({ fullPackages: '1', openedRemaining: '', capacity: '28', loose: '' }, null);
    expect(typed.ok && typed.body.capacityNumerator).toBe(28);

    const defaulted = buildAddStock({ fullPackages: '1', openedRemaining: '', capacity: '', loose: '' }, twenty);
    expect(defaulted.ok && 'capacityNumerator' in defaulted.body).toBe(false);
  });

  it('refuses an empty form', () => {
    expect(buildAddStock({ fullPackages: '', openedRemaining: '', capacity: '', loose: '' }, twenty)).toEqual({
      ok: false,
      error: 'stockAddInvalid',
    });
    expect(buildAddStock({ fullPackages: '0', openedRemaining: '', capacity: '20', loose: '' }, twenty)).toEqual({
      ok: false,
      error: 'stockAddInvalid',
    });
  });

  it('requires a capacity for boxes when the catalogue has none, but not for loose stock', () => {
    expect(buildAddStock({ fullPackages: '1', openedRemaining: '', capacity: '', loose: '' }, null)).toEqual({
      ok: false,
      error: 'capacityRequired',
    });
    expect(buildAddStock({ fullPackages: '', openedRemaining: '', capacity: '', loose: '3' }, null).ok).toBe(true);
  });

  it('refuses an opened box holding more than its capacity', () => {
    expect(buildAddStock({ fullPackages: '', openedRemaining: '21', capacity: '', loose: '' }, twenty)).toEqual({
      ok: false,
      error: 'remainingExceedsCapacity',
    });
    expect(buildAddStock({ fullPackages: '', openedRemaining: '20', capacity: '', loose: '' }, twenty).ok).toBe(true);
  });

  it('refuses what is not a number', () => {
    expect(buildAddStock({ fullPackages: 'iki', openedRemaining: '', capacity: '', loose: '' }, twenty).ok).toBe(false);
    expect(buildAddStock({ fullPackages: '1.5', openedRemaining: '', capacity: '', loose: '' }, twenty).ok).toBe(false);
    expect(buildAddStock({ fullPackages: '', openedRemaining: 'x', capacity: '', loose: '' }, twenty).ok).toBe(false);
    expect(buildAddStock({ fullPackages: '', openedRemaining: '', capacity: '', loose: '0' }, twenty).ok).toBe(false);
  });
});

describe('interleave', () => {
  it('sends doses and commands in creation order, a dose first on a tie', () => {
    const merged = interleave(
      [
        { createdAt: '2026-10-08T10:00:00Z', item: 'dose-1' },
        { createdAt: '2026-10-08T10:05:00Z', item: 'dose-2' },
      ],
      [
        { createdAt: '2026-10-08T09:59:00Z', item: 'pause' },
        { createdAt: '2026-10-08T10:05:00Z', item: 'pin' },
        { createdAt: '2026-10-08T10:06:00Z', item: 'stock' },
      ],
    );

    expect(merged.map((entry) => entry.item)).toEqual(['pause', 'dose-1', 'dose-2', 'pin', 'stock']);
    expect(merged.map((entry) => entry.kind)).toEqual(['command', 'dose', 'dose', 'command', 'command']);
  });

  it('orders by the instant, so a time with milliseconds is not sorted as text', () => {
    const merged = interleave(
      [{ createdAt: '2026-10-08T10:00:02.500Z', item: 'dose' }],
      [{ createdAt: '2026-10-08T10:00:02Z', item: 'command' }],
    );

    expect(merged.map((entry) => entry.item)).toEqual(['command', 'dose']);
  });

  it('copes with either queue being empty', () => {
    expect(interleave([], [{ createdAt: 'a', item: 1 }]).map((e) => e.item)).toEqual([1]);
    expect(interleave([{ createdAt: 'a', item: 1 }], []).map((e) => e.item)).toEqual([1]);
    expect(interleave([], [])).toEqual([]);
  });
});

describe('describeTarget', () => {
  it('names the plan, the box or the medicine', () => {
    expect(describeTarget({ medicationName: 'Parol', personName: 'Ayşe', packageLabel: null, packageOrdinal: null }, t)).toBe('Parol · Ayşe');
    expect(describeTarget({ medicationName: 'Parol', personName: null, packageLabel: null, packageOrdinal: 3 }, t)).toBe('Parol · Kutu 3');
    expect(describeTarget({ medicationName: 'Parol', personName: null, packageLabel: 'Yatak odası', packageOrdinal: 3 }, t)).toBe('Parol · Yatak odası');
    expect(describeTarget({ medicationName: 'Parol', personName: null, packageLabel: null, packageOrdinal: null }, t)).toBe('Parol');
    expect(describeTarget({ medicationName: null, personName: null, packageLabel: null, packageOrdinal: null }, t)).toBe('');
  });
});

describe('buildCountLines', () => {
  it('turns the rows that were filled in into exact lines, a box when the key names one', () => {
    expect(buildCountLines({ m1: '12', 'm2:b7': '7,5', m3: '' })).toEqual({
      ok: true,
      lines: [
        { medicationDefinitionId: 'm1', observedNumerator: 12, observedDenominator: 1 },
        { medicationDefinitionId: 'm2', observedNumerator: 15, observedDenominator: 2, packageId: 'b7' },
      ],
    });
  });

  it('accepts a count of nothing left, but not a negative one', () => {
    expect(buildCountLines({ m1: '0' })).toEqual({
      ok: true,
      lines: [{ medicationDefinitionId: 'm1', observedNumerator: 0, observedDenominator: 1 }],
    });
    expect(buildCountLines({ m1: '-1' })).toEqual({ ok: false, error: 'countingInvalidAmount' });
  });

  it('refuses the whole count when one row cannot be read, and an empty count', () => {
    expect(buildCountLines({ m1: '12', m2: 'on iki' })).toEqual({ ok: false, error: 'countingInvalidAmount' });
    expect(buildCountLines({ m1: '', m2: '  ' })).toEqual({ ok: false, error: 'countingNothingEntered' });
    expect(buildCountLines({})).toEqual({ ok: false, error: 'countingNothingEntered' });
  });

  it('sends only the rows a correction changed from the recorded count', () => {
    // Monday: A counted 30, B counted 10; doses of A recorded since. Correcting B alone
    // must not send A's prefilled 30 back, which would undo those doses.
    const seed = { mA: '30', mB: '10', 'mC:b1': '1/2' };

    expect(buildCountLines({ mA: '30', mB: '12', 'mC:b1': '0,5' }, seed)).toEqual({
      ok: true,
      lines: [{ medicationDefinitionId: 'mB', observedNumerator: 12, observedDenominator: 1 }],
    });
    // A row the correction added is sent; a row cleared is left alone.
    expect(buildCountLines({ mA: '', 'mA:b2': '4' }, { mA: '30' })).toEqual({
      ok: true,
      lines: [{ medicationDefinitionId: 'mA', observedNumerator: 4, observedDenominator: 1, packageId: 'b2' }],
    });
  });

  it('says nothing changed when a correction is sent as it was prefilled', () => {
    expect(buildCountLines({ mA: '30', mB: '10' }, { mA: '30', mB: '10' })).toEqual({
      ok: false,
      error: 'countingNothingChanged',
    });
    expect(dictionaries.en.countingNothingChanged).not.toBe(dictionaries.tr.countingNothingChanged);
  });
});

describe('clearedCountForm', () => {
  it('clears the note with the rest, so a correction\'s note never lands on an ordinary count', () => {
    expect(clearedCountForm()).toEqual({ entries: {}, byPackage: {}, seed: {}, dropped: 0, note: '' });
  });
});

describe('isValidDay', () => {
  it('accepts a real calendar day and nothing else', () => {
    expect(isValidDay('2026-10-09')).toBe(true);
    expect(isValidDay(' 2026-02-28 ')).toBe(true);
    expect(isValidDay('2028-02-29')).toBe(true);
    expect(isValidDay('2026-02-29')).toBe(false);
    expect(isValidDay('2026-13-01')).toBe(false);
    expect(isValidDay('2026-10-9')).toBe(false);
    expect(isValidDay('09.10.2026')).toBe(false);
    expect(isValidDay('')).toBe(false);
  });
});

describe('alreadyDone', () => {
  it('reads the two refusals that mean the goal is already reached, and nothing else', () => {
    expect(alreadyDone('package.reinstate', 'package_not_retired')).toBe(true);
    expect(alreadyDone('loan.return', 'already_returned')).toBe(true);
    expect(alreadyDone('package.pin', 'package_not_available')).toBe(false);
    expect(alreadyDone('package.lend', 'already_on_loan')).toBe(false);
    expect(alreadyDone('loan.return', 'not_found')).toBe(false);
  });
});

describe('the creates', () => {
  it('names a queued create by what it creates, so a refused one still says who or what', () => {
    expect(describeCommand('person.create', { id: 'p9', name: 'Zeynep' }, t)).toBe('Kişi ekle: Zeynep');
    expect(describeCommand('medication.create', { id: 'm9', name: 'Şurup', form: 'OralLiquid' }, t)).toBe('İlaç tanımla: Şurup');
    expect(
      describeCommand('plan.create', { kind: 'Scheduled', pattern: 'SelectedWeekdays', weekdayMask: 5, localTime: '08:30:00' }, t),
    ).toBe('Plan ekle · Pzt, Çar · 08:30');
    expect(describeCommand('plan.create', { kind: 'AsNeeded', pattern: 'Daily', dayPeriod: 'Evening' }, t)).toBe(
      'Plan ekle · Gerektiğinde · tercihen Akşam',
    );
  });

  it('carries the key in the body only for the kinds the server cannot tell apart alone', () => {
    for (const kind of ['stock.add', 'inventory.count', 'inventory.revise', 'person.create', 'medication.create', 'plan.create']) {
      expect(carriesKeyInBody(kind)).toBe(true);
    }
    for (const kind of ['plan.pause', 'plan.end', 'package.pin', 'package.update', 'loan.return']) {
      expect(carriesKeyInBody(kind)).toBe(false);
    }
  });

  it("derives the unit from the form by the server's rule", () => {
    expect(defaultUnitFor('Tablet')).toBe('Tablet');
    expect(defaultUnitFor('Capsule')).toBe('Capsule');
    expect(defaultUnitFor('OralLiquid')).toBe('Milliliter');
    expect(defaultUnitFor('EyeDrops')).toBe('Drop');
    expect(defaultUnitFor('Injection')).toBe('Ampoule');
    expect(defaultUnitFor('Gel')).toBe('Gram');
    expect(defaultUnitFor('NasalSpray')).toBe('Puff');
    expect(defaultUnitFor('Patch')).toBe('Patch');
    expect(defaultUnitFor('Other')).toBe('Dose');
    expect(defaultUnitFor('Nonsense')).toBe('Dose');
  });
});

describe('buildPerson', () => {
  it('trims the name and refuses a blank or over-long one', () => {
    expect(buildPerson('  Ayşe ')).toEqual({ ok: true, body: { name: 'Ayşe' } });
    expect(buildPerson('   ')).toEqual({ ok: false, error: 'personNameRequired' });
    expect(buildPerson('x'.repeat(161))).toEqual({ ok: false, error: 'personNameRequired' });
  });
});

describe('buildMedication', () => {
  it('builds the server request with the default box size exact', () => {
    expect(
      buildMedication({ name: ' Parol ', form: 'Tablet', strength: ' 500 mg ', capacity: '20', coverage: 'Unspecified' }),
    ).toEqual({
      ok: true,
      body: {
        name: 'Parol',
        form: 'Tablet',
        strength: '500 mg',
        defaultPackageCapacityNumerator: 20,
        defaultPackageCapacityDenominator: 1,
        coverage: 'Unspecified',
      },
    });
    expect(
      buildMedication({ name: 'Şurup', form: 'OralLiquid', strength: '', capacity: '2,5', coverage: 'SelfPaid' }),
    ).toMatchObject({ ok: true, body: { strength: null, defaultPackageCapacityNumerator: 5, defaultPackageCapacityDenominator: 2 } });
  });

  it('leaves blanks out and refuses what the server would', () => {
    expect(buildMedication({ name: 'Şurup', form: 'OralLiquid', strength: '', capacity: '', coverage: 'SelfPaid' })).toEqual({
      ok: true,
      body: {
        name: 'Şurup',
        form: 'OralLiquid',
        strength: null,
        defaultPackageCapacityNumerator: null,
        defaultPackageCapacityDenominator: null,
        coverage: 'SelfPaid',
      },
    });
    const blank = { form: 'Tablet', strength: '', capacity: '', coverage: 'Unspecified' };
    expect(buildMedication({ ...blank, name: ' ' })).toEqual({ ok: false, error: 'medicationNameRequired' });
    expect(buildMedication({ ...blank, name: 'x'.repeat(201) })).toEqual({ ok: false, error: 'medicationNameRequired' });
    expect(buildMedication({ ...blank, name: 'x', capacity: '0' })).toEqual({ ok: false, error: 'invalidAmount' });
    expect(buildMedication({ ...blank, name: 'x', capacity: 'abc' })).toEqual({ ok: false, error: 'invalidAmount' });
    expect(buildMedication({ ...blank, name: 'x', form: 'Pill' })).toEqual({ ok: false, error: 'errorGeneric' });
    expect(buildMedication({ ...blank, name: 'x', coverage: 'Free' })).toEqual({ ok: false, error: 'errorGeneric' });
  });
});

describe('buildPlan', () => {
  const base: PlanForm = {
    personId: 'p1',
    medicationId: 'm1',
    dose: '1/2',
    schedule: 'Daily',
    weekdayMask: 0,
    intervalDays: '2',
    dayOfMonth: '1',
    intervalMonths: '1',
    localTime: '08:30',
    dayPeriod: '',
    mealRelation: '',
    effectiveFrom: '2026-10-09',
    effectiveTo: '',
  };

  it('builds a daily schedule at a clock time, the fraction exact', () => {
    expect(buildPlan(base, 'Europe/Istanbul')).toEqual({
      ok: true,
      body: {
        personId: 'p1',
        medicationDefinitionId: 'm1',
        doseNumerator: 1,
        doseDenominator: 2,
        timeZoneId: 'Europe/Istanbul',
        kind: 'Scheduled',
        pattern: 'Daily',
        weekdayMask: null,
        intervalDays: null,
        dayOfMonth: null,
        intervalMonths: null,
        effectiveFrom: '2026-10-09',
        effectiveTo: null,
        localTime: '08:30:00',
        dayPeriod: null,
        mealRelation: null,
      },
    });
  });

  it('gives each pattern exactly its own fields, and a day period instead of a clock', () => {
    expect(
      buildPlan({ ...base, schedule: 'SelectedWeekdays', weekdayMask: 5, dayPeriod: 'Morning', mealRelation: 'AfterFood' }, 'UTC'),
    ).toMatchObject({
      ok: true,
      body: { pattern: 'SelectedWeekdays', weekdayMask: 5, intervalDays: null, localTime: null, dayPeriod: 'Morning', mealRelation: 'AfterFood' },
    });
    expect(buildPlan({ ...base, schedule: 'EveryNDays', intervalDays: '3' }, 'UTC')).toMatchObject({
      ok: true,
      body: { pattern: 'EveryNDays', intervalDays: 3, weekdayMask: null, localTime: '08:30:00' },
    });
    expect(buildPlan({ ...base, schedule: 'DayOfMonth', dayOfMonth: '31' }, 'UTC')).toMatchObject({
      ok: true,
      body: { pattern: 'DayOfMonth', dayOfMonth: 31, intervalMonths: null },
    });
    expect(buildPlan({ ...base, schedule: 'EveryNMonths', intervalMonths: '2', effectiveTo: '2027-10-09' }, 'UTC')).toMatchObject({
      ok: true,
      body: { pattern: 'EveryNMonths', intervalMonths: 2, dayOfMonth: null, effectiveTo: '2027-10-09' },
    });
  });

  it('sends an as-needed plan as daily with no clock, keeping the preference', () => {
    expect(buildPlan({ ...base, schedule: 'AsNeeded', weekdayMask: 5, dayPeriod: 'Evening' }, 'UTC')).toMatchObject({
      ok: true,
      body: { kind: 'AsNeeded', pattern: 'Daily', weekdayMask: null, intervalDays: null, localTime: null, dayPeriod: 'Evening' },
    });
  });

  it('refuses what the server would, naming the field', () => {
    expect(buildPlan({ ...base, personId: '' }, 'UTC')).toEqual({ ok: false, error: 'planNeedsPersonAndMedication' });
    expect(buildPlan({ ...base, dose: '0' }, 'UTC')).toEqual({ ok: false, error: 'invalidAmount' });
    expect(buildPlan({ ...base, dose: 'bir' }, 'UTC')).toEqual({ ok: false, error: 'invalidAmount' });
    expect(buildPlan({ ...base, schedule: 'SelectedWeekdays', weekdayMask: 0 }, 'UTC')).toEqual({ ok: false, error: 'weekdaysRequired' });
    expect(buildPlan({ ...base, schedule: 'EveryNDays', intervalDays: '0' }, 'UTC')).toEqual({ ok: false, error: 'intervalDaysInvalid' });
    expect(buildPlan({ ...base, schedule: 'EveryNDays', intervalDays: '3651' }, 'UTC')).toEqual({ ok: false, error: 'intervalDaysInvalid' });
    expect(buildPlan({ ...base, schedule: 'EveryNDays', effectiveFrom: '' }, 'UTC')).toEqual({ ok: false, error: 'startRequired' });
    expect(buildPlan({ ...base, schedule: 'DayOfMonth', dayOfMonth: '32' }, 'UTC')).toEqual({ ok: false, error: 'dayOfMonthInvalid' });
    expect(buildPlan({ ...base, schedule: 'EveryNMonths', intervalMonths: '121' }, 'UTC')).toEqual({ ok: false, error: 'intervalMonthsInvalid' });
    expect(buildPlan({ ...base, schedule: 'EveryNMonths', effectiveFrom: ' ' }, 'UTC')).toEqual({ ok: false, error: 'startRequired' });
    expect(buildPlan({ ...base, localTime: '8:30' }, 'UTC')).toEqual({ ok: false, error: 'timeInvalid' });
    expect(buildPlan({ ...base, localTime: '24:00' }, 'UTC')).toEqual({ ok: false, error: 'timeInvalid' });
    expect(buildPlan({ ...base, effectiveTo: '2026-02-30' }, 'UTC')).toEqual({ ok: false, error: 'invalidDate' });
    expect(buildPlan({ ...base, effectiveTo: '2026-10-01' }, 'UTC')).toEqual({ ok: false, error: 'endBeforeStart' });
    expect(buildPlan({ ...base, dayPeriod: 'Dawn' }, 'UTC')).toEqual({ ok: false, error: 'errorGeneric' });
  });
});

describe('isValidTime', () => {
  it('accepts a 24-hour HH:MM and nothing else', () => {
    expect(isValidTime('08:30')).toBe(true);
    expect(isValidTime('23:59')).toBe(true);
    expect(isValidTime(' 00:00 ')).toBe(true);
    expect(isValidTime('8:30')).toBe(false);
    expect(isValidTime('24:00')).toBe(false);
    expect(isValidTime('08:60')).toBe(false);
    expect(isValidTime('08:30:00')).toBe(false);
  });
});

describe('the edits and archives', () => {
  it("names each one in the web's words, a rename with the new name", () => {
    expect(describeCommand('person.update', { name: 'Zeynep' }, t)).toBe('Adı değiştir: Zeynep');
    expect(describeCommand('person.archive', {}, t)).toBe('Kişiyi arşivle');
    expect(describeCommand('person.restore', {}, t)).toBe('Geri getir');
    expect(describeCommand('medication.update', { name: 'Parol' }, t)).toBe('İlaç tanımını düzenle');
    expect(describeCommand('medication.archive', {}, t)).toBe('İlacı arşivle');
    expect(describeCommand('medication.restore', {}, t)).toBe('Arşivden çıkar');
  });

  it('keeps the key in the queue row only: a second send lands on the same state', () => {
    for (const kind of [
      'person.update', 'person.archive', 'person.restore', 'medication.update', 'medication.archive', 'medication.restore',
    ]) {
      expect(carriesKeyInBody(kind)).toBe(false);
    }
  });

  it('treats a missing person or medicine as a refusal to show, not as done', () => {
    expect(alreadyDone('person.archive', 'not_found')).toBe(false);
    expect(alreadyDone('medication.archive', 'not_found')).toBe(false);
  });

  it('refuses a rename the server would refuse, by the same rule as a new person', () => {
    expect(buildPerson(' Zeynep ')).toEqual({ ok: true, body: { name: 'Zeynep' } });
    expect(buildPerson('')).toEqual({ ok: false, error: 'personNameRequired' });
    expect(buildPerson('x'.repeat(160))).toMatchObject({ ok: true });
    expect(buildPerson('x'.repeat(161))).toEqual({ ok: false, error: 'personNameRequired' });
  });
});

describe('quantityInputText', () => {
  it('reads back through parseQuantity as exactly the same amount', () => {
    for (const value of [
      { numerator: 20, denominator: 1 },
      { numerator: 1, denominator: 2 },
      { numerator: 3, denominator: 4 },
      { numerator: 7, denominator: 5 },
      { numerator: 15, denominator: 2 },
    ]) {
      expect(parseQuantity(quantityInputText(value))).toEqual(value);
    }
  });

  it('writes what a person would type, never the display form', () => {
    expect(quantityInputText({ numerator: 20, denominator: 1 })).toBe('20');
    expect(quantityInputText({ numerator: 1, denominator: 2 })).toBe('1/2');
    expect(quantityInputText({ numerator: 7, denominator: 5 })).toBe('1 2/5');
    // The trap it avoids: the display form does not read back as the same amount.
    expect(parseQuantity(formatQuantity({ numerator: 1, denominator: 2 }))).toBeNull();
    expect(parseQuantity(formatQuantity({ numerator: 7, denominator: 5 }))).toEqual({ numerator: 12, denominator: 5 });
  });
});

describe('buildMedicationUpdate', () => {
  const cached: MedicationDetails = {
    id: 'm1',
    name: 'Parol',
    form: 'Tablet',
    unit: 'Tablet',
    strength: '500 mg',
    brand: 'Sentetik Marka',
    manufacturer: 'Sentetik İlaç A.Ş.',
    activeIngredients: ['parasetamol'],
    defaultCapacity: { numerator: 1, denominator: 2 },
    category: 'Ağrı kesici',
    tags: ['ağrı', 'ateş'],
    notes: 'Mutfak dolabında',
    cautionDoNotTakeWith: 'Başka parasetamol',
    cautionFoodsToAvoid: 'Alkol',
    cautionThingsToDo: 'Bol su için',
    cautionThingsToAvoid: 'Aç karnına',
    cautionWarning: 'Günde 4 g geçmeyin',
    coverage: 'SelfPaid',
    doNotTakeWithTags: ['parasetamol'],
    detailsCached: true,
  };

  const shown = (details: MedicationDetails): MedicationForm => ({
    name: details.name,
    form: details.form ?? 'Tablet',
    strength: details.strength ?? '',
    capacity: details.defaultCapacity ? quantityInputText(details.defaultCapacity) : '',
    coverage: details.coverage ?? 'Unspecified',
  });

  it('sends an untouched sheet back as the cached definition, whole', () => {
    expect(buildMedicationUpdate(cached, shown(cached))).toEqual({
      ok: true,
      body: {
        name: 'Parol',
        form: 'Tablet',
        unit: 'Tablet',
        strength: '500 mg',
        brand: 'Sentetik Marka',
        manufacturer: 'Sentetik İlaç A.Ş.',
        activeIngredients: ['parasetamol'],
        defaultPackageCapacityNumerator: 1,
        defaultPackageCapacityDenominator: 2,
        category: 'Ağrı kesici',
        tags: ['ağrı', 'ateş'],
        notes: 'Mutfak dolabında',
        cautionDoNotTakeWith: 'Başka parasetamol',
        cautionFoodsToAvoid: 'Alkol',
        cautionThingsToDo: 'Bol su için',
        cautionThingsToAvoid: 'Aç karnına',
        cautionWarning: 'Günde 4 g geçmeyin',
        coverage: 'SelfPaid',
        doNotTakeWithTags: ['parasetamol'],
      },
    });
  });

  it('carries the hidden details verbatim when the shown fields change', () => {
    const outcome = buildMedicationUpdate(cached, { ...shown(cached), name: ' Parol Forte ', strength: '1 g', capacity: '1 2/5' });
    expect(outcome).toMatchObject({
      ok: true,
      body: {
        name: 'Parol Forte',
        strength: '1 g',
        defaultPackageCapacityNumerator: 7,
        defaultPackageCapacityDenominator: 5,
        brand: 'Sentetik Marka',
        manufacturer: 'Sentetik İlaç A.Ş.',
        tags: ['ağrı', 'ateş'],
        cautionWarning: 'Günde 4 g geçmeyin',
        doNotTakeWithTags: ['parasetamol'],
      },
    });
  });

  it('sends a medicine with no cautions back as five nulls', () => {
    const plain: MedicationDetails = {
      ...cached,
      cautionDoNotTakeWith: null,
      cautionFoodsToAvoid: null,
      cautionThingsToDo: null,
      cautionThingsToAvoid: null,
      cautionWarning: null,
    };
    expect(buildMedicationUpdate(plain, shown(plain))).toMatchObject({
      ok: true,
      body: {
        cautionDoNotTakeWith: null,
        cautionFoodsToAvoid: null,
        cautionThingsToDo: null,
        cautionThingsToAvoid: null,
        cautionWarning: null,
      },
    });
  });

  it('keeps the unit while the form stays, and lets the server derive it when the form changes', () => {
    const liquid: MedicationDetails = { ...cached, form: 'OralLiquid', unit: 'Dose' };
    expect(buildMedicationUpdate(liquid, shown(liquid))).toMatchObject({ ok: true, body: { form: 'OralLiquid', unit: 'Dose' } });
    expect(buildMedicationUpdate(liquid, { ...shown(liquid), form: 'Drops' })).toMatchObject({
      ok: true,
      body: { form: 'Drops', unit: null },
    });
  });

  it('sends blank shown fields as null', () => {
    expect(buildMedicationUpdate(cached, { ...shown(cached), strength: '  ', capacity: '' })).toMatchObject({
      ok: true,
      body: { strength: null, defaultPackageCapacityNumerator: null, defaultPackageCapacityDenominator: null },
    });
  });

  it('refuses exactly as the add sheet does', () => {
    expect(buildMedicationUpdate(cached, { ...shown(cached), name: ' ' })).toEqual({ ok: false, error: 'medicationNameRequired' });
    expect(buildMedicationUpdate(cached, { ...shown(cached), strength: 'x'.repeat(101) })).toEqual({
      ok: false,
      error: 'errorGeneric',
    });
    expect(buildMedicationUpdate(cached, { ...shown(cached), capacity: '0' })).toEqual({ ok: false, error: 'invalidAmount' });
  });

  it('sends nothing for a medicine whose details have not reached the phone', () => {
    const unsynced: MedicationDetails = { ...cached, form: null, detailsCached: false };
    expect(buildMedicationUpdate(unsynced, shown(unsynced))).toEqual({ ok: false, error: 'medicationDetailsNotSynced' });
  });
});

describe('archiveMessage', () => {
  it('says what archiving a person keeps and how many plans it pauses', () => {
    expect(archiveMessage('person', 2, t)).toBe(
      [dictionaries.tr.archivePersonKeeps, `Bu kişinin 2 ${dictionaries.tr.archivePersonPausesPlansAfter}`].join('\n\n'),
    );
    expect(archiveMessage('person', 0, t)).toBe(
      [dictionaries.tr.archivePersonKeeps, dictionaries.tr.archivePersonNoPlans].join('\n\n'),
    );
  });

  it('says the same for a medicine, and that it can be restored', () => {
    expect(archiveMessage('medication', 3, t)).toBe(
      [
        dictionaries.tr.archiveKeeps,
        `Bu ilaç için duran 3 ${dictionaries.tr.archiveStopsPlansAfter}`,
        dictionaries.tr.archiveReversible,
      ].join('\n\n'),
    );
    expect(archiveMessage('medication', 0, t)).toBe(
      [dictionaries.tr.archiveKeeps, dictionaries.tr.archiveNoPlans, dictionaries.tr.archiveReversible].join('\n\n'),
    );
  });
});

describe('the plan edit and delete', () => {
  // A synthetic plan as the phone caches it: half a tablet at 08:00, every other day,
  // with a minimum gap and an instruction the edit sheet does not show.
  const cached: PlanDetails = {
    id: 'plan-1',
    personId: 'person-1',
    medicationId: 'medication-1',
    dose: { numerator: 1, denominator: 2 },
    kind: 'Scheduled',
    pattern: 'EveryNDays',
    weekdayMask: null,
    intervalDays: 2,
    dayOfMonth: null,
    intervalMonths: null,
    effectiveFrom: '2026-10-01',
    effectiveTo: '2027-03-31',
    localTime: '08:00:00',
    timeZoneId: 'Europe/Istanbul',
    dayPeriod: null,
    mealRelation: 'AfterFood',
    minimumIntervalMinutes: 360,
    instructions: 'Synthetic instruction',
    detailsCached: true,
  };
  const today = '2026-12-23';

  it('are named in the web\'s words', () => {
    expect(describeCommand('plan.delete', {}, t)).toBe('Planı sil');
    const body = { kind: 'Scheduled', pattern: 'Daily', localTime: '09:00:00', effectiveFrom: today };
    expect(describeCommand('plan.update', body, t).startsWith('Planı düzenle · ')).toBe(true);
    expect(describeCommand('plan.update', body, t)).toContain('09:00');
  });

  it('carry no key in the body, and a missing plan is shown rather than swallowed', () => {
    expect(carriesKeyInBody('plan.update')).toBe(false);
    expect(carriesKeyInBody('plan.delete')).toBe(false);
    expect(alreadyDone('plan.delete', 'not_found')).toBe(false);
    expect(alreadyDone('plan.update', 'not_found')).toBe(false);
  });

  it('gives each version appended on the phone its own pending id', () => {
    expect(pendingVersionId('plan-1', 2)).toBe('pending:plan-1:2');
    expect(pendingVersionId('plan-1', 3)).not.toBe(pendingVersionId('plan-1', 2));
    expect(pendingVersionId('plan-1', 2)).not.toBe('pending:plan-1');
  });

  it('starts an edit today unless the version starts later', () => {
    expect(laterOf(today, '2026-10-01')).toBe(today);
    expect(laterOf(today, '2027-01-15')).toBe('2027-01-15');
    expect(laterOf(today, null)).toBe(today);
  });

  describe('planEditSeed', () => {
    it('seeds the dose as exact text that reads back as the same amount', () => {
      expect(planEditSeed(cached, today).dose).toBe('1/2');
      expect(parseQuantity(planEditSeed(cached, today).dose)).toEqual({ numerator: 1, denominator: 2 });

      const threeHalves = planEditSeed({ ...cached, dose: { numerator: 3, denominator: 2 } }, today);
      expect(threeHalves.dose).toBe('1 1/2');
      expect(parseQuantity(threeHalves.dose)).toEqual({ numerator: 3, denominator: 2 });
    });

    it('maps the schedule, the time and the dates', () => {
      expect(planEditSeed(cached, today)).toEqual({
        personId: 'person-1',
        medicationId: 'medication-1',
        dose: '1/2',
        schedule: 'EveryNDays',
        weekdayMask: 0,
        intervalDays: '2',
        dayOfMonth: '1',
        intervalMonths: '1',
        localTime: '08:00',
        dayPeriod: '',
        mealRelation: 'AfterFood',
        effectiveFrom: today,
        effectiveTo: '2027-03-31',
      });
    });

    it('maps an as-needed plan and a part of the day', () => {
      const asNeeded = planEditSeed(
        { ...cached, kind: 'AsNeeded', pattern: 'Daily', intervalDays: null, localTime: null, dayPeriod: 'Evening', effectiveTo: null },
        today,
      );
      expect(asNeeded.schedule).toBe('AsNeeded');
      expect(asNeeded.dayPeriod).toBe('Evening');
      expect(asNeeded.localTime).toBe('08:00');
      expect(asNeeded.effectiveTo).toBe('');
    });
  });

  describe('buildPlanUpdate', () => {
    const fromCache = planDetailsAsVersion;

    it('sends an untouched seed back as the cached version, from today', () => {
      const outcome = buildPlanUpdate(cached, planEditSeed(cached, today), cached.timeZoneId);
      expect(outcome).toEqual({
        ok: true,
        body: {
          personId: 'person-1',
          medicationDefinitionId: 'medication-1',
          doseNumerator: 1,
          doseDenominator: 2,
          timeZoneId: 'Europe/Istanbul',
          kind: 'Scheduled',
          pattern: 'EveryNDays',
          weekdayMask: null,
          intervalDays: 2,
          dayOfMonth: null,
          intervalMonths: null,
          effectiveFrom: today,
          effectiveTo: '2027-03-31',
          localTime: '08:00:00',
          dayPeriod: null,
          mealRelation: 'AfterFood',
          minimumIntervalMinutes: 360,
          instructions: 'Synthetic instruction',
        },
      });

      // Apart from the start, it is the cached version: the server's no-op rule would
      // see no change once the start is the same.
      if (outcome.ok) {
        expect(planUpdateIsNoOp(fromCache(cached), outcome.body)).toBe(false);
        expect(planUpdateIsNoOp({ ...fromCache(cached), effectiveFrom: today }, outcome.body)).toBe(true);
      }
    });

    it('queues nothing for an untouched seed of a plan that started in the past', () => {
      // The seed starts today, after the cached 2026-10-01: the body differs in the start
      // alone, which the server would count as a new version from today.
      const outcome = buildPlanUpdate(cached, planEditSeed(cached, today), cached.timeZoneId);
      expect(outcome.ok && outcome.body.effectiveFrom).toBe(today);
      expect(outcome.ok && planEditChangesNothing(cached, outcome.body)).toBe(true);

      // A start moved later, nothing else changed, is still nothing.
      const later = buildPlanUpdate(cached, { ...planEditSeed(cached, today), effectiveFrom: '2027-01-10' }, cached.timeZoneId);
      expect(later.ok && planEditChangesNothing(cached, later.body)).toBe(true);

      // An untouched seed of a plan that starts later is its own version exactly.
      const future = { ...cached, effectiveFrom: '2027-01-15' };
      const untouchedFuture = buildPlanUpdate(future, planEditSeed(future, today), future.timeZoneId);
      expect(untouchedFuture.ok && untouchedFuture.body.effectiveFrom).toBe('2027-01-15');
      expect(untouchedFuture.ok && planEditChangesNothing(future, untouchedFuture.body)).toBe(true);
    });

    it('queues an edit that changes anything shown, or the zone it is sent in', () => {
      const seed = planEditSeed(cached, today);
      const changed = (form: typeof seed, zone = cached.timeZoneId) => {
        const outcome = buildPlanUpdate(cached, form, zone);
        return outcome.ok && !planEditChangesNothing(cached, outcome.body);
      };
      expect(changed({ ...seed, dose: '1' })).toBe(true);
      expect(changed({ ...seed, localTime: '09:00' })).toBe(true);
      expect(changed({ ...seed, mealRelation: '' })).toBe(true);
      expect(changed({ ...seed, effectiveTo: '' })).toBe(true);
      expect(changed({ ...seed, intervalDays: '3' })).toBe(true);
      expect(changed({ ...seed, schedule: 'AsNeeded' })).toBe(true);
      expect(changed(seed, 'UTC')).toBe(true);
    });

    it('carries the hidden minimum gap and instructions verbatim, null included', () => {
      const bare = { ...cached, minimumIntervalMinutes: null, instructions: null };
      const outcome = buildPlanUpdate(bare, { ...planEditSeed(bare, today), dose: '1' }, bare.timeZoneId);
      expect(outcome.ok && outcome.body.minimumIntervalMinutes).toBe(null);
      expect(outcome.ok && outcome.body.instructions).toBe(null);
      expect(outcome.ok && outcome.body.doseNumerator).toBe(1);
    });

    it('keeps the cached person and medicine whatever the form says', () => {
      const outcome = buildPlanUpdate(
        cached,
        { ...planEditSeed(cached, today), personId: 'someone-else', medicationId: 'another-medicine' },
        cached.timeZoneId,
      );
      expect(outcome.ok && outcome.body.personId).toBe('person-1');
      expect(outcome.ok && outcome.body.medicationDefinitionId).toBe('medication-1');
    });

    it('sends nothing for a plan whose details have not reached the phone', () => {
      const unsynced = { ...cached, detailsCached: false };
      expect(buildPlanUpdate(unsynced, planEditSeed(unsynced, today), 'UTC')).toEqual({
        ok: false,
        error: 'planDetailsNotSynced',
      });
    });

    it('refuses an empty start, which would rewrite every past day', () => {
      expect(buildPlanUpdate(cached, { ...planEditSeed(cached, today), effectiveFrom: '  ' }, 'UTC')).toEqual({
        ok: false,
        error: 'invalidDate',
      });
    });

    it('refuses a start before the current version\'s, as the server does', () => {
      expect(buildPlanUpdate(cached, { ...planEditSeed(cached, today), effectiveFrom: '2026-09-30' }, 'UTC')).toEqual({
        ok: false,
        error: 'errorBeforeCurrentVersion',
      });
      // The same day as the current start is not before it.
      expect(buildPlanUpdate(cached, { ...planEditSeed(cached, today), effectiveFrom: '2026-10-01' }, 'UTC').ok).toBe(true);
    });

    it('refuses everything the add sheet refuses', () => {
      const seed = planEditSeed(cached, today);
      expect(buildPlanUpdate(cached, { ...seed, dose: '0' }, 'UTC')).toEqual({ ok: false, error: 'invalidAmount' });
      expect(buildPlanUpdate(cached, { ...seed, effectiveFrom: '2026-02-30' }, 'UTC')).toEqual({ ok: false, error: 'invalidDate' });
      expect(buildPlanUpdate(cached, { ...seed, effectiveTo: '2026-12-01' }, 'UTC')).toEqual({ ok: false, error: 'endBeforeStart' });
      expect(buildPlanUpdate(cached, { ...seed, localTime: '25:00' }, 'UTC')).toEqual({ ok: false, error: 'timeInvalid' });
      expect(buildPlanUpdate(cached, { ...seed, intervalDays: '0' }, 'UTC')).toEqual({ ok: false, error: 'intervalDaysInvalid' });
      expect(buildPlanUpdate(cached, { ...seed, schedule: 'SelectedWeekdays', weekdayMask: 0 }, 'UTC')).toEqual({
        ok: false,
        error: 'weekdaysRequired',
      });
    });
  });

  describe('planUpdateIsNoOp', () => {
    const current: PlanVersionFields = {
      doseNumerator: 1,
      doseDenominator: 2,
      kind: 'Scheduled',
      pattern: 'Daily',
      weekdayMask: null,
      intervalDays: null,
      dayOfMonth: null,
      intervalMonths: null,
      effectiveFrom: today,
      effectiveTo: null,
      localTime: '08:00:00',
      timeZoneId: 'Europe/Istanbul',
      dayPeriod: null,
      mealRelation: null,
      minimumIntervalMinutes: 360,
      instructions: 'Synthetic instruction',
    };
    const body = {
      personId: 'person-1',
      medicationDefinitionId: 'medication-1',
      doseNumerator: 1,
      doseDenominator: 2,
      timeZoneId: 'Europe/Istanbul',
      kind: 'Scheduled' as const,
      pattern: 'Daily' as const,
      weekdayMask: null,
      intervalDays: null,
      dayOfMonth: null,
      intervalMonths: null,
      effectiveFrom: today,
      effectiveTo: null,
      localTime: '08:00:00',
      dayPeriod: null,
      mealRelation: null,
      minimumIntervalMinutes: 360,
      instructions: '  Synthetic instruction  ',
    };

    it('sees the version the edit already appended as no change, instructions trimmed as the server stores them', () => {
      expect(planUpdateIsNoOp(current, body)).toBe(true);
      expect(planUpdateIsNoOp(current, { ...body, doseNumerator: 2, doseDenominator: 4 })).toBe(true);
    });

    it('sees any real change', () => {
      expect(planUpdateIsNoOp(current, { ...body, doseNumerator: 1, doseDenominator: 1 })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, localTime: '09:00:00' })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, timeZoneId: 'UTC' })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, minimumIntervalMinutes: null })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, instructions: null })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, effectiveTo: '2027-01-31' })).toBe(false);
      expect(planUpdateIsNoOp(current, { ...body, mealRelation: 'WithFood' })).toBe(false);
    });
  });
});

describe('correcting a count', () => {
  const q = (numerator: number, denominator = 1) => ({ numerator, denominator, display: `${numerator}/${denominator}` });
  const line = (over: Partial<CountSessionLine>): CountSessionLine => ({
    id: 'line',
    medicationDefinitionId: 'm1',
    packageId: null,
    packageLabel: null,
    before: q(0),
    observed: q(0),
    adjustment: q(0),
    ...over,
  });
  const session = (lines: CountSessionLine[]): Pick<CountSession, 'lines'> => ({ lines });
  const rows: CountableRow[] = [
    { id: 'm1', packages: [{ id: 'b1', state: 'Opened' }, { id: 'b2', state: 'Sealed' }, { id: 'b3', state: 'Lost' }] },
    { id: 'm2', packages: [] },
  ];

  it("names a queued correction in the web's word, with its rows", () => {
    expect(describeCommand('inventory.revise', { lines: [{}, {}] }, t)).toBe('Düzeltme: 2 satır');
    expect(describeCommand('inventory.revise', {}, t)).toBe('Düzeltme: 0 satır');
    expect(describeCommand('inventory.revise', { lines: [{}, {}] }, (key) => dictionaries.en[key])).toBe('Correction: 2 rows');
  });

  it('shows a stale or missing count as a refusal, never swallowed as done', () => {
    expect(alreadyDone('inventory.revise', 'stale_revision')).toBe(false);
    expect(alreadyDone('inventory.revise', 'not_found')).toBe(false);
    expect(errorKey('stale_revision')).toBe('errorStaleRevision');
    expect(dictionaries.tr[errorKey('stale_revision')]).toBe('Daha yeni bir sayım var. Önce onu görüntüleyin.');
  });

  it('prefills a whole-medicine line as exact text', () => {
    expect(revisionSeed(session([line({ observed: q(1, 2) }), line({ id: 'l2', medicationDefinitionId: 'm2', observed: q(3, 2) })]), rows)).toEqual({
      entries: { m1: '1/2', m2: '1 1/2' },
      byPackage: {},
      dropped: 0,
    });
  });

  it('counts box by box when the count did and the box is still in use', () => {
    expect(revisionSeed(session([line({ packageId: 'b1', observed: q(7, 2) }), line({ id: 'l2', packageId: 'b2', observed: q(20) })]), rows)).toEqual({
      entries: { 'm1:b1': '3 1/2', 'm1:b2': '20' },
      byPackage: { m1: true },
      dropped: 0,
    });
  });

  it('leaves out a box that is retired or gone, and a medicine that is archived or gone', () => {
    const seed = revisionSeed(
      session([
        line({ packageId: 'b3', observed: q(4) }),
        line({ id: 'l2', packageId: 'b9', observed: q(4) }),
        line({ id: 'l3', medicationDefinitionId: 'archived', observed: q(4) }),
        line({ id: 'l4', medicationDefinitionId: 'archived', packageId: 'b1', observed: q(4) }),
      ]),
      rows,
    );
    expect(seed).toEqual({ entries: {}, byPackage: {}, dropped: 4 });
  });

  it('keeps box mode and drops the whole line the sheet would hide', () => {
    expect(revisionSeed(session([line({ observed: q(30) }), line({ id: 'l2', packageId: 'b1', observed: q(10) })]), rows)).toEqual({
      entries: { 'm1:b1': '10' },
      byPackage: { m1: true },
      dropped: 1,
    });
  });

  it('sends the seeded rows back as the very same exact lines', () => {
    const seed = revisionSeed(
      session([line({ packageId: 'b1', observed: q(7, 3) }), line({ id: 'l2', medicationDefinitionId: 'm2', observed: q(1, 2) })]),
      rows,
    );
    expect(buildCountLines(seed.entries)).toEqual({
      ok: true,
      lines: [
        { medicationDefinitionId: 'm1', observedNumerator: 7, observedDenominator: 3, packageId: 'b1' },
        { medicationDefinitionId: 'm2', observedNumerator: 1, observedDenominator: 2 },
      ],
    });
  });

  it('says a count matched, or by how much it differed, exactly', () => {
    expect(describeDelta({ numerator: 0, denominator: 1 }, t)).toEqual({ tone: 'positive', text: 'Sayım tuttu' });
    expect(describeDelta({ numerator: 3, denominator: 2 }, t)).toEqual({ tone: 'positive', text: 'Fark: +1½' });
    expect(describeDelta({ numerator: -1, denominator: 3 }, t)).toEqual({ tone: 'warning', text: 'Fark: -⅓' });
  });
});

describe("correcting a dose's stock source", () => {
  const en = (key: MessageKey) => dictionaries.en[key];
  const one = { numerator: 1, denominator: 1 };
  const half = { numerator: 1, denominator: 2 };
  const third = { numerator: 1, denominator: 3 };
  const targets = {
    boxes: [
      { id: 'b2', remaining: { numerator: 20, denominator: 1 } },
      { id: 'b3', remaining: third },
    ],
    loose: half,
  };
  const fromBox1 = { packageId: 'b1', quantity: one };

  it("names a queued correction in the web's words, with where the dose moves to", () => {
    expect(describeCommand('allocation.correct', { target: 'SpecificPackage', packageId: 'b2', packageLabel: 2 }, t)).toBe(
      'Stok kaynağını düzelt · Kutu 2',
    );
    expect(describeCommand('allocation.correct', { target: 'LooseStock', packageId: null, packageLabel: null }, t)).toBe(
      'Stok kaynağını düzelt · Kutusuz stok',
    );
    expect(describeCommand('allocation.correct', { target: 'SpecificPackage', packageId: 'b2' }, en)).toBe('Correct the stock source');
    expect(describeCommand('allocation.correct', { target: 'LooseStock' }, en)).toBe('Correct the stock source · Loose stock');
  });

  it('carries no key in the body, and shows a correction made elsewhere rather than swallowing it', () => {
    expect(carriesKeyInBody('allocation.correct')).toBe(false);
    expect(alreadyDone('allocation.correct', 'allocation_not_active')).toBe(false);
    expect(alreadyDone('allocation.correct', 'target_insufficient_stock')).toBe(false);
  });

  it("translates the server's refusals of a correction", () => {
    expect(errorKey('target_insufficient_stock')).toBe('errorTargetInsufficientStock');
    expect(errorKey('target_not_eligible')).toBe('errorTargetNotEligible');
    expect(errorKey('same_source')).toBe('errorSameSource');
    expect(errorKey('allocation_not_active')).toBe('errorAllocationNotActive');
    expect(errorKey('administration_untracked')).toBe('errorAdministrationUntracked');
    expect(errorKey('source_retired')).toBe('errorSourceRetired');
    expect(alreadyDone('allocation.correct', 'source_retired')).toBe(false);
    expect(dictionaries.tr.errorAllocationNotActive).toBe('Bu kayıt daha önce düzeltilmiş.');
  });

  it('builds the request for another box or the loose stock, the reason trimmed and blank as null', () => {
    expect(buildCorrection(fromBox1, 'SpecificPackage', 'b2', '  used the other box ', targets)).toEqual({
      ok: true,
      body: { target: 'SpecificPackage', packageId: 'b2', reason: 'used the other box' },
    });
    expect(buildCorrection({ packageId: 'b1', quantity: half }, 'LooseStock', null, '   ', targets)).toEqual({
      ok: true,
      body: { target: 'LooseStock', packageId: null, reason: null },
    });
  });

  it('caps the reason at what the ledger holds', () => {
    const outcome = buildCorrection(fromBox1, 'SpecificPackage', 'b2', 'x'.repeat(LEDGER_REASON_MAX + 50), targets);
    expect(outcome.ok && outcome.body.reason?.length).toBe(LEDGER_REASON_MAX);
  });

  it('refuses what the server would refuse, in words the person can act on', () => {
    expect(buildCorrection(fromBox1, 'SpecificPackage', null, '', targets)).toEqual({ ok: false, error: 'errorPackageNotFound' });
    expect(buildCorrection(fromBox1, 'SpecificPackage', 'b1', '', targets)).toEqual({ ok: false, error: 'errorSameSource' });
    expect(buildCorrection({ packageId: null, quantity: half }, 'LooseStock', null, '', targets)).toEqual({
      ok: false,
      error: 'errorSameSource',
    });
    expect(buildCorrection(fromBox1, 'SpecificPackage', 'b9', '', targets)).toEqual({ ok: false, error: 'errorTargetNotEligible' });
  });

  it('compares the target exactly: a third of a tablet does not cover a half', () => {
    expect(buildCorrection({ packageId: 'b1', quantity: half }, 'SpecificPackage', 'b3', '', targets)).toEqual({
      ok: false,
      error: 'errorTargetInsufficientStock',
    });
    expect(buildCorrection({ packageId: 'b1', quantity: third }, 'SpecificPackage', 'b3', '', targets).ok).toBe(true);
    expect(buildCorrection(fromBox1, 'LooseStock', null, '', targets)).toEqual({ ok: false, error: 'errorTargetInsufficientStock' });
  });

  it('offers a correction only for a dose drawn from tracked stock, with nothing waiting to sync', () => {
    const dose = {
      stockSource: 'TrackedInventory',
      outcome: 'Taken',
      medicationId: 'm1',
      allocations: [{ id: 'a1', sourceInUse: true }],
      correctionPending: false,
    };
    expect(canCorrectSource(dose)).toBe(true);
    expect(canCorrectSource({ ...dose, stockSource: 'UntrackedExternal' })).toBe(false);
    expect(canCorrectSource({ ...dose, outcome: 'Skipped' })).toBe(false);
    expect(canCorrectSource({ ...dose, allocations: [] })).toBe(false);
    expect(canCorrectSource({ ...dose, medicationId: null })).toBe(false);
    expect(canCorrectSource({ ...dose, correctionPending: true })).toBe(false);
    expect(canCorrectSource({ ...dose, allocations: [{ id: 'pending:a1', sourceInUse: true }] })).toBe(false);
  });

  it('offers no correction of an allocation whose box was retired since, which the server refuses', () => {
    const dose = {
      stockSource: 'TrackedInventory',
      outcome: 'Taken',
      medicationId: 'm1',
      allocations: [{ id: 'a1', sourceInUse: false }],
      correctionPending: false,
    };
    expect(canCorrectSource(dose)).toBe(false);

    // A split dose: the part from the box still in use may be moved, the other may not.
    const split = [{ id: 'a1', sourceInUse: false }, { id: 'a2', sourceInUse: true }];
    expect(canCorrectSource({ ...dose, allocations: split })).toBe(true);
    expect(correctableAllocations(split)).toEqual([{ id: 'a2', sourceInUse: true }]);
  });
});
