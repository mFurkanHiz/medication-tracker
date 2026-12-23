import { describe, expect, it } from 'vitest';
import { buildDefinitionInput, definitionFields, splitList } from './medication-definition';
import type { Quantity } from './quantity';
import type { MedicationDefinition } from './types';

/**
 * The web medicine form as the server's whole-definition PUT.
 *
 * The PUT replaces every detail, so a field the form leaves out is reset rather than
 * kept. The unit and the manufacturer have no field on the web and were being reset on
 * every save; these tests pin that they go back as stored. All data is synthetic.
 */

const q = (numerator: number, denominator: number): Quantity => ({
  numerator,
  denominator,
  display: denominator === 1 ? `${numerator}` : `${numerator}/${denominator}`,
});

function stored(overrides: Partial<MedicationDefinition> = {}): MedicationDefinition {
  return {
    id: 'def-1',
    name: 'Sentetik İlaç',
    strength: '10 mg',
    brand: 'Örnek Marka',
    manufacturer: 'Sentetik İlaç A.Ş.',
    form: 'Tablet',
    unit: 'Tablet',
    activeIngredients: ['Etken A', 'Etken B'],
    defaultPackageCapacity: q(7, 5),
    category: 'Örnek kategori',
    tags: ['sabah', 'tok'],
    coverage: 'SelfPaid',
    doNotTakeWithTags: ['Etken C'],
    notes: 'Sentetik not',
    cautions: {
      doNotTakeWith: 'Etken C ile birlikte alma',
      foodsToAvoid: 'Greyfurt',
      thingsToDo: 'Bol su ile al',
      thingsToAvoid: 'Araç kullanma',
      warning: 'Sentetik uyarı',
    },
    isArchived: false,
    total: q(0, 1),
    packageCount: 0,
    loose: q(0, 1),
    packages: [],
    refillPolicy: null,
    ...overrides,
  };
}

function build(definition: MedicationDefinition | null, edit: (fields: ReturnType<typeof definitionFields>) => void = () => {}) {
  const fields = definitionFields(definition);
  edit(fields);
  return buildDefinitionInput(definition, fields);
}

describe('buildDefinitionInput', () => {
  it('sends an unedited medicine back exactly as stored, unit and manufacturer included', () => {
    const result = build(stored());

    expect(result).toEqual({
      ok: true,
      input: {
        name: 'Sentetik İlaç',
        form: 'Tablet',
        unit: 'Tablet',
        strength: '10 mg',
        brand: 'Örnek Marka',
        manufacturer: 'Sentetik İlaç A.Ş.',
        activeIngredients: ['Etken A', 'Etken B'],
        defaultPackageCapacityNumerator: 7,
        defaultPackageCapacityDenominator: 5,
        category: 'Örnek kategori',
        tags: ['sabah', 'tok'],
        notes: 'Sentetik not',
        cautionDoNotTakeWith: 'Etken C ile birlikte alma',
        cautionFoodsToAvoid: 'Greyfurt',
        cautionThingsToDo: 'Bol su ile al',
        cautionThingsToAvoid: 'Araç kullanma',
        cautionWarning: 'Sentetik uyarı',
        coverage: 'SelfPaid',
        doNotTakeWithTags: ['Etken C'],
      },
    });
  });

  it('seeds the box size as typeable text, so 7/5 is not saved as 12/5', () => {
    expect(definitionFields(stored()).capacity).toBe('1 2/5');
  });

  it('seeds and saves half a box as 1/2 rather than refusing its own "½"', () => {
    const definition = stored({ defaultPackageCapacity: q(1, 2) });

    expect(definitionFields(definition).capacity).toBe('1/2');
    const result = build(definition);
    expect(result.ok && [result.input.defaultPackageCapacityNumerator, result.input.defaultPackageCapacityDenominator]).toEqual([
      1, 2,
    ]);
  });

  it('lets the server derive the unit when the form changes, and still keeps the manufacturer', () => {
    const result = build(stored(), (fields) => {
      fields.form = 'Capsule';
    });

    expect(result.ok && result.input.unit).toBeNull();
    expect(result.ok && result.input.form).toBe('Capsule');
    expect(result.ok && result.input.manufacturer).toBe('Sentetik İlaç A.Ş.');
  });

  it('keeps a unit that is not the form default while the form is unchanged', () => {
    // OralLiquid defaults to Milliliter on the server; a household that counts it in
    // doses must not have that undone by an unrelated edit.
    const result = build(stored({ form: 'OralLiquid', unit: 'Dose' }), (fields) => {
      fields.notes = 'Başka bir not';
    });

    expect(result.ok && result.input.unit).toBe('Dose');
    expect(result.ok && result.input.notes).toBe('Başka bir not');
  });

  it('creates with no unit and no manufacturer, and the other fields as typed', () => {
    const result = build(null, (fields) => {
      fields.name = '  Yeni Sentetik  ';
      fields.capacity = '20';
      fields.tags = 'akşam, , tok ';
      fields.warning = '   ';
    });

    expect(result).toEqual({
      ok: true,
      input: {
        name: 'Yeni Sentetik',
        form: 'Tablet',
        unit: null,
        strength: null,
        brand: null,
        manufacturer: null,
        activeIngredients: [],
        defaultPackageCapacityNumerator: 20,
        defaultPackageCapacityDenominator: 1,
        category: null,
        tags: ['akşam', 'tok'],
        notes: null,
        cautionDoNotTakeWith: null,
        cautionFoodsToAvoid: null,
        cautionThingsToDo: null,
        cautionThingsToAvoid: null,
        cautionWarning: null,
        coverage: 'Unspecified',
        doNotTakeWithTags: [],
      },
    });
  });

  it('sends no box size when the field is blank', () => {
    const result = build(stored(), (fields) => {
      fields.capacity = '  ';
    });

    expect(result.ok && result.input.defaultPackageCapacityNumerator).toBeNull();
    expect(result.ok && result.input.defaultPackageCapacityDenominator).toBeNull();
  });

  it('refuses a blank name and a box size it cannot read', () => {
    expect(build(stored(), (fields) => void (fields.name = '   '))).toEqual({ ok: false, error: 'errorGeneric' });
    expect(build(stored(), (fields) => void (fields.capacity = '½'))).toEqual({ ok: false, error: 'errorGeneric' });
    expect(build(stored(), (fields) => void (fields.capacity = '0'))).toEqual({ ok: false, error: 'errorGeneric' });
    expect(build(stored(), (fields) => void (fields.capacity = '-1'))).toEqual({ ok: false, error: 'errorGeneric' });
  });
});

describe('splitList', () => {
  it('keeps the trimmed, non-blank items in order', () => {
    expect(splitList(' a, b ,, c ')).toEqual(['a', 'b', 'c']);
    expect(splitList('')).toEqual([]);
  });
});
