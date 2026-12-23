import type { MedicationDefinitionInput } from './api';
import { parseQuantity, quantityInputText } from './quantity';
import type { MedicationDefinition } from './types';

/**
 * The medicine form on the web, as the text its fields hold.
 *
 * Kept apart from the dialog so the rule that matters can be tested without rendering
 * it: the server's PUT replaces every detail of a definition, so whatever the form does
 * not send is reset, not left alone.
 */
export type DefinitionFields = {
  name: string;
  form: string;
  strength: string;
  brand: string;
  ingredients: string;
  capacity: string;
  category: string;
  tags: string;
  notes: string;
  doNotTakeWith: string;
  doNotTakeWithTags: string;
  foodsToAvoid: string;
  thingsToDo: string;
  thingsToAvoid: string;
  warning: string;
  coverage: string;
};

export type DefinitionInputOutcome =
  | { ok: true; input: MedicationDefinitionInput }
  | { ok: false; error: 'errorGeneric' };

/**
 * What the fields start as: the stored definition when editing, blanks when adding.
 *
 * The box size is written with {@link quantityInputText}, not the display form, so a
 * stored 1/2 or 7/5 reads back as the same amount when the form is saved unchanged.
 */
export function definitionFields(stored: MedicationDefinition | null): DefinitionFields {
  return {
    name: stored?.name ?? '',
    form: stored?.form ?? 'Tablet',
    strength: stored?.strength ?? '',
    brand: stored?.brand ?? '',
    ingredients: (stored?.activeIngredients ?? []).join(', '),
    capacity: stored?.defaultPackageCapacity ? quantityInputText(stored.defaultPackageCapacity) : '',
    category: stored?.category ?? '',
    tags: (stored?.tags ?? []).join(', '),
    notes: stored?.notes ?? '',
    doNotTakeWith: stored?.cautions?.doNotTakeWith ?? '',
    doNotTakeWithTags: (stored?.doNotTakeWithTags ?? []).join(', '),
    foodsToAvoid: stored?.cautions?.foodsToAvoid ?? '',
    thingsToDo: stored?.cautions?.thingsToDo ?? '',
    thingsToAvoid: stored?.cautions?.thingsToAvoid ?? '',
    warning: stored?.cautions?.warning ?? '',
    coverage: stored?.coverage ?? 'Unspecified',
  };
}

/**
 * The fields as the server's whole-definition request.
 *
 * The unit and the manufacturer have no field on the web, and used to be left out —
 * which, against a PUT that replaces everything, reset the unit to the form's default and
 * blanked the manufacturer on every save, with an audit entry for a change nobody made.
 * Now the unit goes back as stored while the form is unchanged (a new form sends none,
 * so the server derives it, as it does on create), and the manufacturer goes back exactly
 * as stored. The phone follows the same rule (`buildMedicationUpdate`).
 */
export function buildDefinitionInput(
  stored: MedicationDefinition | null,
  fields: DefinitionFields,
): DefinitionInputOutcome {
  if (fields.name.trim() === '') {
    return { ok: false, error: 'errorGeneric' };
  }

  const capacity = fields.capacity.trim() === '' ? null : parseQuantity(fields.capacity);
  if (fields.capacity.trim() !== '' && (!capacity || capacity.numerator <= 0)) {
    // Zero or less is refused here as the phone does; the server would refuse it anyway.
    return { ok: false, error: 'errorGeneric' };
  }

  return {
    ok: true,
    input: {
      name: fields.name.trim(),
      form: fields.form,
      unit: stored && fields.form === stored.form ? stored.unit : null,
      strength: fields.strength.trim() || null,
      brand: fields.brand.trim() || null,
      manufacturer: stored?.manufacturer ?? null,
      activeIngredients: splitList(fields.ingredients),
      defaultPackageCapacityNumerator: capacity?.numerator ?? null,
      defaultPackageCapacityDenominator: capacity?.denominator ?? null,
      category: fields.category.trim() || null,
      tags: splitList(fields.tags),
      notes: fields.notes.trim() || null,

      // Blank is sent as null, not as "". An empty string would come back and render as
      // a warning with nothing in it, which is how a warning block stops being read.
      cautionDoNotTakeWith: fields.doNotTakeWith.trim() || null,
      cautionFoodsToAvoid: fields.foodsToAvoid.trim() || null,
      cautionThingsToDo: fields.thingsToDo.trim() || null,
      cautionThingsToAvoid: fields.thingsToAvoid.trim() || null,
      cautionWarning: fields.warning.trim() || null,
      coverage: fields.coverage,
      doNotTakeWithTags: splitList(fields.doNotTakeWithTags),
    },
  };
}

/** A comma-separated field as its non-blank, trimmed items. */
export function splitList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}
