import { useEffect, useState } from 'react';
import { Modal, ScrollView, Text, TextInput, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { enqueueCommand } from '../data/outbox';
import { readMedicationDetails } from '../data/snapshot';
import {
  FORMS,
  FORM_KEYS,
  buildMedicationUpdate,
  defaultUnitFor,
  quantityInputText,
  type MedicationDetails,
} from '../lib/commands';
import { Choices } from '../ui/Choices';
import { sheetStyles as styles } from '../ui/sheet';
import { Button, Card, Notice, palette, useTranslate } from '../ui/theme';

/**
 * Editing what a medication *is*, on the phone: the same fields as defining one — name,
 * form, strength, the usual box size and who pays — queued and shown at once.
 *
 * The server replaces every detail at once, so the details this sheet does not show
 * (brand, manufacturer, ingredients, category, tags, notes, the cautions and the "do not
 * take with" tags) are sent back exactly as cached, never blanked. Until a sync has
 * brought them to the phone the sheet says so and queues nothing.
 */
export function EditMedicationSheet({
  medicationId,
  onClose,
  onQueued,
}: {
  medicationId: string;
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const [cached, setCached] = useState<MedicationDetails | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState('');
  const [form, setForm] = useState<string>('Tablet');
  const [strength, setStrength] = useState('');
  const [capacity, setCapacity] = useState('');
  const [coverage, setCoverage] = useState<string>('Unspecified');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;

    void readMedicationDetails(db, medicationId).then((details) => {
      if (!current) {
        return;
      }

      setCached(details);
      if (details) {
        setName(details.name);
        setForm(details.form ?? 'Tablet');
        setStrength(details.strength ?? '');
        // Seeded so it reads back as the same amount: never `½` or `12/5`.
        setCapacity(details.defaultCapacity ? quantityInputText(details.defaultCapacity) : '');
        setCoverage(details.coverage ?? 'Unspecified');
      }
      setLoaded(true);
    });

    return () => {
      current = false;
    };
  }, [db, medicationId]);

  const editable = cached !== null && cached.detailsCached;
  // The unit the server will keep: the cached one while the form stays, else the form's.
  const unit = (cached && form === cached.form ? cached.unit : defaultUnitFor(form)).toLowerCase();

  async function submit() {
    if (!cached) {
      return;
    }

    const outcome = buildMedicationUpdate(cached, { name, form, strength, capacity, coverage });
    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await enqueueCommand(
        db,
        { kind: 'medication.update', targetId: cached.id, medicationId: cached.id, body: outcome.body },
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
          {t('editMedication')}
        </Text>

        {!loaded ? <Text style={styles.muted}>{t('loading')}</Text> : null}
        {loaded && cached === null ? <Notice tone="danger" message={t('errorNotFound')} /> : null}
        {cached !== null && !cached.detailsCached ? (
          <Notice tone="warning" message={t('medicationDetailsNotSynced')} />
        ) : null}
        {error ? <Notice tone="danger" message={error} /> : null}

        {editable ? (
          <>
            <Card>
              <Text style={styles.label}>{t('medicationName')}</Text>
              <TextInput
                style={styles.input}
                value={name}
                onChangeText={setName}
                accessibilityLabel={t('medicationName')}
              />

              <Text style={styles.label}>{t('form')}</Text>
              <Choices
                options={FORMS.map((option) => ({ value: option, label: t(FORM_KEYS[option]) }))}
                value={form}
                onChange={setForm}
                accessibilityLabel={t('form')}
              />
              <Text style={styles.muted}>
                {t('unitLabel')}: {unit}
              </Text>

              <Text style={styles.label}>
                {t('strength')} · {t('optional')}
              </Text>
              <TextInput
                style={styles.input}
                value={strength}
                onChangeText={setStrength}
                placeholder={t('strengthPlaceholder')}
                placeholderTextColor={palette.inkFaint}
                accessibilityLabel={t('strength')}
              />

              <Text style={styles.label}>
                {t('defaultPackageSize')} ({unit}) · {t('optional')}
              </Text>
              <TextInput
                style={styles.input}
                value={capacity}
                onChangeText={setCapacity}
                keyboardType="decimal-pad"
                placeholder="28"
                placeholderTextColor={palette.inkFaint}
                accessibilityLabel={t('defaultPackageSize')}
              />
              <Text style={styles.muted}>{t('defaultPackageSizeHint')}</Text>

              <Text style={styles.label}>{t('coverageTitle')}</Text>
              <Choices
                options={[
                  { value: 'Unspecified', label: t('coverageUnspecified') },
                  { value: 'InsuranceCovered', label: t('coverageInsuranceCovered') },
                  { value: 'SelfPaid', label: t('coverageSelfPaid') },
                ]}
                value={coverage}
                onChange={setCoverage}
                accessibilityLabel={t('coverageTitle')}
              />
              <Text style={styles.muted}>{t('coverageHint')}</Text>
            </Card>

            <Text style={styles.muted}>{t('queuedOffline')}</Text>
          </>
        ) : null}

        <View style={styles.actions}>
          <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          {editable ? <Button label={t('save')} onPress={() => void submit()} disabled={busy} /> : null}
        </View>
      </ScrollView>
    </Modal>
  );
}
