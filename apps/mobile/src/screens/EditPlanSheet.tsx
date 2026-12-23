import { useState } from 'react';
import { Modal, ScrollView, Text, TextInput, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { enqueueCommand } from '../data/outbox';
import type { PlanRow } from '../data/snapshot';
import { buildPlanUpdate, planEditChangesNothing, planEditSeed, type PlanForm } from '../lib/commands';
import { localDate } from '../lib/local-date';
import { sheetStyles as styles } from '../ui/sheet';
import { Button, Card, Notice, useTranslate } from '../ui/theme';
import { PlanFields } from './PlanFields';

/**
 * Changing a plan's dose or schedule on the phone: the add sheet's fields, seeded with
 * the current version, queued and shown at once.
 *
 * An edit appends a version on the server that governs from its start; the days before
 * keep the version they had, so a recorded dose never changes meaning. The start
 * defaults to today, as on the web, and may not be cleared. The minimum gap and the
 * instructions this sheet does not show go back exactly as cached; until a sync has
 * brought them to the phone the sheet says so and queues nothing. A Save that changes
 * nothing but the start closes the sheet and queues nothing either.
 *
 * The person and the medicine are shown, not offered: a plan given to someone else, or
 * to another medicine, is a new plan, and the phone does not reassign one.
 */
export function EditPlanSheet({
  row,
  onClose,
  onQueued,
}: {
  row: PlanRow;
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const [form, setForm] = useState<PlanForm>(() => planEditSeed(row, localDate()));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof PlanForm>(key: K, value: PlanForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }) as PlanForm);

  const unit = row.unit.toLowerCase();

  async function submit() {
    // The device's zone, as the web sends the viewer's.
    const outcome = buildPlanUpdate(row, form, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    // Nothing changed but the start the sheet filled in: queueing it would append a
    // version from today that restarts the same schedule, hiding today's doses until
    // the next sync and then showing one already recorded as due again.
    if (planEditChangesNothing(row, outcome.body)) {
      onClose();
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await enqueueCommand(
        db,
        { kind: 'plan.update', targetId: row.id, medicationId: row.medicationId, body: outcome.body },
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
          {t('editPlan')}
        </Text>

        <Notice tone="positive" message={t('planVersionNote')} />
        {!row.detailsCached ? <Notice tone="warning" message={t('planDetailsNotSynced')} /> : null}
        {error ? <Notice tone="danger" message={error} /> : null}

        <Card>
          <Text style={styles.label}>
            {row.personName} · {row.medicationName}
          </Text>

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

        <PlanFields form={form} set={set} effectiveFromHint={t('effectiveFromEditHint')} />

        <Text style={styles.muted}>{t('queuedOffline')}</Text>

        <View style={styles.actions}>
          <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          <Button label={t('save')} onPress={() => void submit()} disabled={busy || !row.detailsCached} />
        </View>
      </ScrollView>
    </Modal>
  );
}
