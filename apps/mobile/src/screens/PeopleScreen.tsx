import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { listCommands, type CommandRow } from '../data/command-queue';
import { dismissCommand, enqueueCommand } from '../data/outbox';
import type { Session } from '../data/session';
import { readPeople, readReminderPlans, type PersonRow } from '../data/snapshot';
import { syncNow } from '../data/sync';
import { archiveMessage, describeCommand } from '../lib/commands';
import { localDate } from '../lib/local-date';
import { reconcileReminders } from '../notifications/reminders';
import { RefusedCommands } from '../ui/RefusedCommands';
import { Badge, Button, Card, Notice, SectionTitle, palette, useTranslate } from '../ui/theme';
import { AddPersonSheet } from './AddPersonSheet';
import { EditPersonSheet } from './EditPersonSheet';

/**
 * Who the household looks after, with how many plans each person has — the web's
 * people screen, read from the cached snapshot so it renders with no network.
 *
 * Adding, renaming, archiving and restoring a person queue a command: the change is on
 * the phone at once — a new person under an id the phone chose — and the server hears
 * on the next sync. Archiving asks first, in the web's words, and pauses their plans
 * here as the server will; restoring leaves those plans paused, as the server does.
 */
export function PeopleScreen({ session }: { session: Session }) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const [rows, setRows] = useState<PersonRow[]>([]);
  const [queued, setQueued] = useState<CommandRow[]>([]);
  const [refused, setRefused] = useState<CommandRow[]>([]);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<PersonRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);

  const config = useMemo(
    () => ({ apiUrl: session.apiUrl, accessToken: session.accessToken }),
    [session.apiUrl, session.accessToken],
  );

  const isPersonCommand = (row: CommandRow) => row.kind.startsWith('person.');

  const reload = useCallback(async () => {
    setRows(await readPeople(db));
    setQueued((await listCommands(db, 'queued')).filter(isPersonCommand));
    setRefused((await listCommands(db, 'rejected')).filter(isPersonCommand));
    setLoading(false);
  }, [db]);

  const refresh = useCallback(async () => {
    setSyncing(true);

    try {
      const outcome = await syncNow(db, config, session.householdId, localDate(), new Date().toISOString());
      setOffline(outcome.offline);
      await reload();
    } finally {
      setSyncing(false);
    }
  }, [db, config, session.householdId, reload]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function afterQueued() {
    setAdding(false);
    setRenaming(null);
    await reload();
    void refresh();
  }

  /** Archive or restore: their plans change with it, so the phone's reminders follow now. */
  async function queueArchive(row: PersonRow, kind: 'person.archive' | 'person.restore') {
    await enqueueCommand(db, { kind, targetId: row.id, medicationId: null, body: {} }, new Date().toISOString());
    await reconcileReminders(db, await readReminderPlans(db), t, new Date());
    await afterQueued();
  }

  function archive(row: PersonRow) {
    // The plans the archive would pause: those not paused already, as the web counts them.
    Alert.alert(`${t('archivePerson')} — ${row.name}`, archiveMessage('person', row.planCount - row.pausedCount, t), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('confirm'), style: 'destructive', onPress: () => void queueArchive(row, 'person.archive') },
    ]);
  }

  async function dismiss(idempotencyKey: string) {
    await dismissCommand(db, idempotencyKey);
    await reload();
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>{t('loading')}</Text>
      </View>
    );
  }

  const active = rows.filter((row) => !row.isArchived);
  const archived = rows.filter((row) => row.isArchived);
  const pendingFor = (personId: string) => queued.filter((command) => command.targetId === personId);

  return (
    <>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void refresh()} />}
      >
        <SectionTitle>{t('people')}</SectionTitle>
        {offline ? <Notice tone="warning" message={t('offline')} /> : null}

        <RefusedCommands rows={refused} onDismiss={(key) => void dismiss(key)} />

        <Button label={t('addPerson')} onPress={() => setAdding(true)} />

        {rows.length === 0 ? (
          <Card>
            <Text style={styles.muted}>{t('peopleEmpty')}</Text>
            <Text style={styles.muted}>{t('peopleEmptyHint')}</Text>
          </Card>
        ) : null}

        {active.map((row) => (
          <PersonCard
            key={row.id}
            row={row}
            pending={pendingFor(row.id)}
            onRename={() => setRenaming(row)}
            onArchive={() => archive(row)}
          />
        ))}

        {archived.length > 0 ? (
          <View style={styles.group}>
            <Text style={styles.groupTitle}>{t('archivedPeople')}</Text>
            {archived.map((row) => (
              <PersonCard
                key={row.id}
                row={row}
                pending={pendingFor(row.id)}
                onRestore={() => void queueArchive(row, 'person.restore')}
              />
            ))}
          </View>
        ) : null}
      </ScrollView>

      {adding ? <AddPersonSheet onClose={() => setAdding(false)} onQueued={() => void afterQueued()} /> : null}
      {renaming ? (
        <EditPersonSheet person={renaming} onClose={() => setRenaming(null)} onQueued={() => void afterQueued()} />
      ) : null}
    </>
  );
}

function PersonCard({
  row,
  pending,
  onRename,
  onArchive,
  onRestore,
}: {
  row: PersonRow;
  pending: CommandRow[];
  onRename?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
}) {
  const { t } = useTranslate();
  const created = pending.some((command) => command.kind === 'person.create');
  const decisions = pending.filter((command) => command.kind !== 'person.create');

  return (
    <Card style={row.isArchived ? styles.archived : undefined}>
      <Text style={styles.name}>{row.name}</Text>
      <View style={styles.badges}>
        <Badge label={`${row.planCount} ${t('plansLabel')}`} />
        {row.pausedCount > 0 ? <Badge tone="warning" label={`${row.pausedCount} ${t('pausedLabel')}`} /> : null}
        {row.isArchived ? <Badge label={t('stateArchived')} /> : null}
        {created ? <Badge tone="warning" label={t('createdOffline')} /> : null}
        {decisions.map((command) => (
          <Badge
            key={command.idempotencyKey}
            tone="warning"
            label={`${describeCommand(command.kind, JSON.parse(command.payload), t)} · ${t('queuedCommand')}`}
          />
        ))}
      </View>

      {onRename || onArchive || onRestore ? (
        <View style={styles.actions}>
          {onRename ? <Button tone="secondary" label={t('rename')} onPress={onRename} /> : null}
          {onArchive ? <Button tone="danger" label={t('archivePerson')} onPress={onArchive} /> : null}
          {onRestore ? <Button tone="secondary" label={t('restorePerson')} onPress={onRestore} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 12, paddingBottom: 48 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: palette.inkMuted, fontSize: 14, lineHeight: 20 },
  name: { fontSize: 18, fontWeight: '800', color: palette.ink },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  group: { gap: 10 },
  groupTitle: { fontSize: 16, fontWeight: '800', color: palette.ink, marginTop: 4 },
  archived: { opacity: 0.7 },
});
