import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { enqueueCommand } from '../data/outbox';
import { readCorrectionTargets, type CorrectionTargets, type HistoryAdministration } from '../data/snapshot';
import { LEDGER_REASON_MAX, buildCorrection, correctableAllocations, type CorrectionChoice } from '../lib/commands';
import { packageLabel } from '../lib/history';
import { compareQuantities, formatQuantity } from '../lib/quantity';
import { Choices } from '../ui/Choices';
import { Button, Card, Notice, palette, useTranslate } from '../ui/theme';

/**
 * "I actually used Box 2": moves a recorded dose's amount to the box (or the loose stock)
 * it really came out of — the web's correction dialog, queued as a command.
 *
 * The total does not change and nothing is erased: the server appends a reversal and a
 * re-charge, and the phone shows the move at once. Only what the server would take is
 * offered: a box the dose may draw from (sealed or opened, not in someone else's hands)
 * that holds the whole amount, and never the source the dose already came from. An
 * allocation drawn from a box retired since is not offered for moving at all.
 *
 * Boxes are named by their ordinal ("Box 2") throughout, as the web's dialog does, so the
 * box picked here is the one the queued line and History name afterwards.
 */
export function CorrectSourceSheet({
  dose,
  medicationId,
  onClose,
  onQueued,
}: {
  dose: HistoryAdministration;
  medicationId: string;
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const movable = correctableAllocations(dose.allocations);
  const [allocationId, setAllocationId] = useState(movable[0]?.id ?? '');
  const [choice, setChoice] = useState<CorrectionChoice>('SpecificPackage');
  const [packageId, setPackageId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [targets, setTargets] = useState<CorrectionTargets | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    readCorrectionTargets(db, medicationId, dose.personId)
      .then(setTargets)
      .catch(() => setTargets({ boxes: [], loose: { numerator: 0, denominator: 1 } }));
  }, [db, medicationId, dose.personId]);

  const allocation = movable.find((candidate) => candidate.id === allocationId) ?? null;
  const boxes = (targets?.boxes ?? []).filter((box) => box.id !== allocation?.packageId);

  async function submit() {
    if (!allocation || !targets) {
      return;
    }

    const outcome = buildCorrection(allocation, choice, choice === 'SpecificPackage' ? packageId : null, reason, targets);
    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const box = targets.boxes.find((candidate) => candidate.id === outcome.body.packageId) ?? null;
      await enqueueCommand(
        db,
        {
          kind: 'allocation.correct',
          targetId: allocation.id,
          medicationId,
          body: { ...outcome.body, administrationId: dose.administrationId, packageLabel: box?.ordinal ?? null },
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
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('correctSource')}
          </Text>
          <Button tone="quiet" label={t('close')} onPress={onClose} />
        </View>
        <Text style={styles.muted}>
          {dose.medicationName} · {dose.personName}
        </Text>
        <Text style={styles.hint}>{t('correctSourceHint')}</Text>

        {error ? <Notice tone="danger" message={error} /> : null}

        <Card>
          <Text style={styles.label}>{t('takenFrom')}</Text>
          <Choices
            accessibilityLabel={t('takenFrom')}
            value={allocationId}
            onChange={(value) => {
              setAllocationId(value);
              setPackageId(null);
              setError(null);
            }}
            options={movable.map((candidate) => ({
              value: candidate.id,
              label: `${packageLabel(candidate.packageLabel, t)} — ${formatQuantity(candidate.quantity)}`,
            }))}
          />
        </Card>

        <Card>
          <Text style={styles.label}>{t('whichPackage')}</Text>
          <Choices
            accessibilityLabel={t('whichPackage')}
            value={choice}
            onChange={(value) => {
              setChoice(value);
              setError(null);
            }}
            options={[
              { value: 'SpecificPackage', label: t('sourceSpecific') },
              { value: 'LooseStock', label: t('sourceLoose') },
            ]}
          />

          {choice === 'SpecificPackage' ? (
            <View style={styles.packageList}>
              {boxes.map((box) => {
                const enough = allocation ? compareQuantities(box.remaining, allocation.quantity) >= 0 : false;
                const name = packageLabel(box.ordinal, t);
                return (
                  <Pressable
                    key={box.id}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: packageId === box.id, disabled: !enough }}
                    accessibilityLabel={`${name} · ${formatQuantity(box.remaining)}`}
                    disabled={!enough}
                    onPress={() => setPackageId(box.id)}
                    style={[
                      styles.packageRow,
                      packageId === box.id ? styles.packageSelected : null,
                      enough ? null : styles.packageDisabled,
                    ]}
                  >
                    <Text style={styles.packageTitle}>{name}</Text>
                    <Text style={styles.hint}>{formatQuantity(box.remaining)}</Text>
                  </Pressable>
                );
              })}
              {targets && boxes.length === 0 ? <Text style={styles.hint}>{t('none')}</Text> : null}
            </View>
          ) : (
            <Text style={styles.hint}>
              {t('looseStock')}: {formatQuantity(targets?.loose ?? null)}
            </Text>
          )}
        </Card>

        <Card>
          <Text style={styles.label} nativeID="correction-reason-label">
            {t('correctionReason')}
          </Text>
          <TextInput
            accessibilityLabelledBy="correction-reason-label"
            accessibilityLabel={t('correctionReason')}
            value={reason}
            onChangeText={setReason}
            maxLength={LEDGER_REASON_MAX}
            style={styles.input}
          />
        </Card>

        <Text style={styles.muted}>{t('queuedOffline')}</Text>

        <View style={styles.actions}>
          <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          <Button label={t('applyCorrection')} onPress={() => void submit()} disabled={busy || !allocation || !targets} />
        </View>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 12, backgroundColor: palette.surface, paddingBottom: 48, flexGrow: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 20, fontWeight: '800', color: palette.ink, flex: 1 },
  label: { fontSize: 14, fontWeight: '700', color: palette.ink },
  muted: { color: palette.inkMuted, fontSize: 14, lineHeight: 20 },
  hint: { color: palette.inkMuted, fontSize: 13, lineHeight: 19 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: palette.raised,
    color: palette.ink,
    fontSize: 16,
  },
  packageList: { gap: 8 },
  packageRow: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.line,
    padding: 12,
    gap: 4,
    backgroundColor: palette.raised,
  },
  packageSelected: { borderColor: palette.ink, backgroundColor: palette.sunken },
  packageDisabled: { opacity: 0.5 },
  packageTitle: { fontSize: 16, fontWeight: '700', color: palette.ink },
  actions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
});
