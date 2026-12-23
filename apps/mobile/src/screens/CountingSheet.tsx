import { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { listCommands } from '../data/command-queue';
import { enqueueCommand } from '../data/outbox';
import { readCountSessions, readNames, type StockRow } from '../data/snapshot';
import type { CountSession } from '../lib/api';
import { LEDGER_REASON_MAX, buildCountLines, clearedCountForm, describeDelta, revisionSeed } from '../lib/commands';
import { formatMoment } from '../lib/local-date';
import { formatQuantity } from '../lib/quantity';
import { Badge, Button, Card, Notice, palette, useTranslate } from '../ui/theme';

/** What the user typed, keyed by medication or by `medication:box`, as on the web. */
type Entries = Record<string, string>;

const packageKey = (medicationId: string, packageId: string) => `${medicationId}:${packageId}`;

/**
 * Counting what is physically there, queued for the server — and correcting a count
 * already accepted, as on the web.
 *
 * The everyday path is one number per medicine; counting boxes one by one is
 * reconciliation work behind a switch, as on the web. Only the rows filled in are
 * recorded. The count is a command like any other: written to the phone first, applied
 * to the cached stock at once, sent with its key on the next sync.
 *
 * Below the form, the past counts the last sync brought. The newest link of each chain
 * can be corrected: the form is prefilled with what was recorded and the correction is
 * queued as a new revision linked to it, never an edit of it. Only the rows changed from
 * what was recorded are sent, so a row left alone does not undo the doses taken since. A correction queued here
 * has no id until the server gives one, so it cannot itself be corrected before it syncs;
 * its count shows as waiting instead.
 */
export function CountingSheet({
  rows,
  householdId,
  onClose,
  onQueued,
}: {
  rows: StockRow[];
  householdId: string;
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t, locale } = useTranslate();
  const db = useSQLiteContext();
  const scroll = useRef<ScrollView>(null);

  const [entries, setEntries] = useState<Entries>({});
  const [byPackage, setByPackage] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Past counts as last synced; undefined while loading, null before the first sync.
  const [sessions, setSessions] = useState<CountSession[] | null | undefined>(undefined);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [waiting, setWaiting] = useState<Set<string>>(new Set());
  const [revising, setRevising] = useState<CountSession | null>(null);
  // What the correction was prefilled with, so an unchanged row is not sent back.
  const [seed, setSeed] = useState<Entries>({});
  const [dropped, setDropped] = useState(0);

  useEffect(() => {
    let live = true;

    void (async () => {
      const [cached, known, queued] = await Promise.all([
        readCountSessions(db),
        readNames(db),
        listCommands(db, 'queued'),
      ]);

      if (live) {
        setSessions(cached);
        setNames(known.medications);
        setWaiting(new Set(queued.filter((row) => row.kind === 'inventory.revise').map((row) => row.targetId)));
      }
    })();

    return () => {
      live = false;
    };
  }, [db]);

  const startCorrection = (session: CountSession) => {
    const prefilled = revisionSeed(session, rows);
    setRevising(session);
    setSeed(prefilled.entries);
    setEntries(prefilled.entries);
    setByPackage(prefilled.byPackage);
    setDropped(prefilled.dropped);
    setNote('');
    setError(null);
    scroll.current?.scrollTo({ y: 0, animated: true });
  };

  // Everything the correction set is cleared, its note too, as the web's reset does: a
  // note written for a correction must not ride along on an ordinary count.
  const cancelCorrection = () => {
    const cleared = clearedCountForm();
    setRevising(null);
    setSeed(cleared.seed);
    setNote(cleared.note);
    setEntries(cleared.entries);
    setByPackage(cleared.byPackage);
    setDropped(cleared.dropped);
    setError(null);
  };

  // A box's name as the Stock screen shows it while it is cached, else its ordinal.
  const boxName = (medicationId: string, packageId: string | null, ordinal: number | null) => {
    const box = rows.find((row) => row.id === medicationId)?.packages.find((candidate) => candidate.id === packageId);
    return box?.label ?? `${t('packageOrdinal')} ${box?.ordinal ?? ordinal ?? ''}`;
  };

  const setEntry = (key: string, value: string) => setEntries((current) => ({ ...current, [key]: value }));

  // Switching mode clears the other mode's entries so a hidden number cannot be sent.
  const switchMode = (row: StockRow, perBox: boolean) => {
    setByPackage((current) => ({ ...current, [row.id]: perBox }));
    setEntries((current) => {
      const next = { ...current };
      delete next[row.id];
      for (const box of row.packages) {
        delete next[packageKey(row.id, box.id)];
      }
      return next;
    });
  };

  async function submit() {
    const outcome = buildCountLines(entries, revising ? seed : undefined);

    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const body = { lines: outcome.lines, note: note.trim() === '' ? null : note.trim() };
      await enqueueCommand(
        db,
        revising
          ? { kind: 'inventory.revise', targetId: revising.id, medicationId: null, body }
          : { kind: 'inventory.count', targetId: householdId, medicationId: null, body },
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
      <ScrollView ref={scroll} contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={styles.title}>
          {t('countingTitle')}
        </Text>
        <Text style={styles.muted}>{t('countingDescription')}</Text>

        {revising ? (
          <Notice
            tone="warning"
            message={`${t('countingCorrecting')} · ${formatMoment(revising.acceptedAt, locale)} — ${t('countingCorrectingHint')} ${t('countingCorrectionChangedOnly')}`}
          />
        ) : null}
        {revising && dropped > 0 ? <Notice tone="warning" message={t('countingCorrectionDropped')} /> : null}

        {error ? <Notice tone="danger" message={error} /> : null}

        {rows.length === 0 ? (
          <Card>
            <Text style={styles.muted}>{t('countingEmpty')}</Text>
          </Card>
        ) : null}

        {rows.map((row) => {
          const unit = row.unit.toLowerCase();
          const available = row.packages.filter((box) => box.state === 'Sealed' || box.state === 'Opened');
          const perBox = byPackage[row.id] === true;

          return (
            <Card key={row.id}>
              <Text style={styles.medication}>
                {row.name}
                {row.strength ? <Text style={styles.muted}> · {row.strength}</Text> : null}
              </Text>
              <Text style={styles.muted}>
                {t('countingExpected')}: {formatQuantity(row.total)} {unit}
              </Text>

              {!perBox ? (
                <>
                  <Text style={styles.label}>
                    {t('countingObserved')} ({unit})
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={entries[row.id] ?? ''}
                    onChangeText={(value) => setEntry(row.id, value)}
                    keyboardType="decimal-pad"
                    placeholder={t('countingObservedHint')}
                    placeholderTextColor={palette.inkFaint}
                    accessibilityLabel={`${row.name} · ${t('countingObserved')}`}
                  />
                </>
              ) : (
                // Once the user is counting boxes, the boxes are the task.
                available.map((box) => {
                  const name = box.label ?? `${t('packageOrdinal')} ${box.ordinal}`;
                  return (
                    <View key={box.id} style={styles.boxRow}>
                      <Text style={styles.label}>
                        {name} · {t('countingExpected')}: {formatQuantity(box.remaining)}
                      </Text>
                      <TextInput
                        style={styles.input}
                        value={entries[packageKey(row.id, box.id)] ?? ''}
                        onChangeText={(value) => setEntry(packageKey(row.id, box.id), value)}
                        keyboardType="decimal-pad"
                        placeholder={t('countingObservedHint')}
                        placeholderTextColor={palette.inkFaint}
                        accessibilityLabel={`${row.name} · ${name} · ${t('countingObserved')}`}
                      />
                    </View>
                  );
                })
              )}

              {available.length > 0 ? (
                <Button
                  tone="quiet"
                  label={t(perBox ? 'countingWholeMedication' : 'countingByPackage')}
                  accessibilityState={{ selected: perBox }}
                  onPress={() => switchMode(row, !perBox)}
                />
              ) : null}
            </Card>
          );
        })}

        <Card>
          <Text style={styles.label}>
            {t('note')} · {t('optional')}
          </Text>
          <TextInput
            style={styles.input}
            value={note}
            onChangeText={setNote}
            maxLength={LEDGER_REASON_MAX}
            accessibilityLabel={t('note')}
          />
        </Card>

        <Text style={styles.muted}>{t('queuedOffline')}</Text>

        <View style={styles.actions}>
          {revising ? (
            <Button tone="secondary" label={t('countingCancelCorrection')} onPress={cancelCorrection} disabled={busy} />
          ) : (
            <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          )}
          <Button label={t('countingSubmit')} onPress={() => void submit()} disabled={busy || rows.length === 0} />
        </View>

        <Text accessibilityRole="header" style={styles.section}>
          {t('countingHistory')}
        </Text>

        {sessions === undefined ? (
          <Text style={styles.muted}>{t('loading')}</Text>
        ) : sessions === null ? (
          <Card>
            <Text style={styles.muted}>{t('countingHistoryNotSynced')}</Text>
          </Card>
        ) : sessions.length === 0 ? (
          <Card>
            <Text style={styles.muted}>{t('countingHistoryEmpty')}</Text>
          </Card>
        ) : (
          sessions.map((session) => {
            const queued = waiting.has(session.id);

            return (
              <Card key={session.id}>
                <Text style={styles.moment}>{formatMoment(session.acceptedAt, locale)}</Text>
                <View style={styles.badges}>
                  {session.revisionNumber > 1 ? (
                    <Badge
                      tone="accent"
                      label={`${t('countingRevision')} · ${session.revisionNumber}. ${t('countingRevisionNumber')}`}
                    />
                  ) : null}
                  {!session.isRevisable ? <Badge label={t('countingSuperseded')} /> : null}
                  {queued ? <Badge tone="warning" label={t('queuedCommand')} /> : null}
                </View>

                {session.lines.map((line) => {
                  const delta = describeDelta(line.adjustment, t);
                  return (
                    <View key={line.id} style={styles.line}>
                      <Text style={styles.lineName}>
                        {names.get(line.medicationDefinitionId) ?? '—'}
                        {line.packageId !== null ? (
                          <Text style={styles.muted}> · {boxName(line.medicationDefinitionId, line.packageId, line.packageLabel)}</Text>
                        ) : null}
                      </Text>
                      <Text style={styles.muted}>
                        {formatQuantity(line.before)} → {formatQuantity(line.observed)}
                      </Text>
                      <Badge tone={delta.tone} label={delta.text} />
                    </View>
                  );
                })}

                {session.isRevisable && !queued ? (
                  <Button
                    tone="quiet"
                    label={t('countingCorrect')}
                    onPress={() => startCorrection(session)}
                    disabled={busy}
                  />
                ) : null}
              </Card>
            );
          })
        )}
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, gap: 14, paddingBottom: 48, backgroundColor: palette.surface, flexGrow: 1 },
  title: { fontSize: 22, fontWeight: '800', color: palette.ink },
  muted: { color: palette.inkMuted, fontSize: 14, lineHeight: 20 },
  medication: { fontSize: 17, fontWeight: '800', color: palette.ink },
  label: { fontSize: 14, fontWeight: '700', color: palette.inkMuted },
  section: { fontSize: 18, fontWeight: '800', color: palette.ink, marginTop: 12 },
  moment: { fontSize: 15, fontWeight: '700', color: palette.ink },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  line: { gap: 4 },
  lineName: { fontSize: 15, fontWeight: '700', color: palette.ink },
  boxRow: { gap: 6 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 18,
    color: palette.ink,
    backgroundColor: palette.raised,
  },
  actions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
});
