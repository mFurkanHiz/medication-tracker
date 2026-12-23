import { useState } from 'react';
import { Modal, ScrollView, Text, TextInput, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import { useSQLiteContext } from 'expo-sqlite';
import { enqueueCommand } from '../data/outbox';
import type { MedicationStock, PersonRow } from '../data/snapshot';
import { buildPlan, type PlanForm } from '../lib/commands';
import { localDate } from '../lib/local-date';
import { Choices } from '../ui/Choices';
import { sheetStyles as styles } from '../ui/sheet';
import { Button, Card, Notice, useTranslate } from '../ui/theme';
import { PlanFields } from './PlanFields';

/**
 * Who takes which medicine, and how — the web's plan form on a phone sheet, with the
 * same rules: one pattern owns exactly its fields; a schedule is pinned to a clock time
 * or to a part of the day, never both; an as-needed plan has no clock but may still
 * record a preference and how the dose relates to food. What is typed is checked here
 * with the server's rules, so a mistake is heard now and not as a refusal after the
 * next sync.
 *
 * The plan exists on the phone the moment the sheet closes, its reminders with it. The
 * Today list is the server's and shows the plan after the sync; the card says so.
 */
export function AddPlanSheet({
  people,
  medications,
  onClose,
  onQueued,
}: {
  people: PersonRow[];
  medications: MedicationStock[];
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const [form, setForm] = useState<PlanForm>({
    personId: people[0]?.id ?? '',
    medicationId: medications[0]?.id ?? '',
    dose: '1',
    schedule: 'Daily',
    weekdayMask: 0,
    intervalDays: '2',
    dayOfMonth: '1',
    intervalMonths: '1',
    localTime: '08:00',
    dayPeriod: '',
    mealRelation: '',
    // From the day it is made — the web's rule, in the phone's own calendar.
    effectiveFrom: localDate(),
    effectiveTo: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof PlanForm>(key: K, value: PlanForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }) as PlanForm);

  const medication = medications.find((row) => row.id === form.medicationId);
  const unit = medication ? medication.unit.toLowerCase() : '';
  const incomplete = people.length === 0 || medications.length === 0;

  async function submit() {
    const outcome = buildPlan(form, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const id = Crypto.randomUUID();
      await enqueueCommand(
        db,
        {
          kind: 'plan.create',
          targetId: id,
          medicationId: outcome.body.medicationDefinitionId,
          body: { id, ...outcome.body },
        },
        new Date().toISOString(),
      );
      onQueued();
    } catch {
      setError(t('errorGeneric'));
      setBusy(false);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={styles.title}>
          {t('addPlan')}
        </Text>

        {error ? <Notice tone="danger" message={error} /> : null}
        {incomplete ? <Notice tone="warning" message={t('planNeedsPersonAndMedication')} /> : null}

        <Card>
          <Text style={styles.label}>{t('person')}</Text>
          <Choices
            options={people.map((person) => ({ value: person.id, label: person.name }))}
            value={form.personId}
            onChange={(value) => set('personId', value)}
            accessibilityLabel={t('person')}
          />

          <Text style={styles.label}>{t('medication')}</Text>
          <Choices
            options={medications.map((row) => ({
              value: row.id,
              label: row.strength ? `${row.name} ${row.strength}` : row.name,
            }))}
            value={form.medicationId}
            onChange={(value) => set('medicationId', value)}
            accessibilityLabel={t('medication')}
          />

          <Text style={styles.label}>
            {t('dose')}
            {unit ? ` (${unit})` : ''}
          </Text>
          <TextInput
            style={styles.input}
            value={form.dose}
            onChangeText={(value) => set('dose', value)}
            keyboardType="decimal-pad"
            accessibilityLabel={t('dose')}
          />
        </Card>

        <PlanFields form={form} set={set} />

        <Text style={styles.muted}>{t('queuedOffline')}</Text>

        <View style={styles.actions}>
          <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          <Button label={t('save')} onPress={() => void submit()} disabled={busy || incomplete} />
        </View>
      </ScrollView>
    </Modal>
  );
}
