import { useState } from 'react';
import { Modal, ScrollView, Text, TextInput, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { enqueueCommand } from '../data/outbox';
import type { PersonRow } from '../data/snapshot';
import { buildPerson } from '../lib/commands';
import { sheetStyles as styles } from '../ui/sheet';
import { Button, Card, Notice, useTranslate } from '../ui/theme';

/**
 * A person's new name, queued like their creation: the phone shows it at once and the
 * server hears on the next sync. The same one field and the same limits as adding them.
 * A name left as it was closes the sheet without queueing anything.
 */
export function EditPersonSheet({
  person,
  onClose,
  onQueued,
}: {
  person: PersonRow;
  onClose: () => void;
  onQueued: () => void;
}) {
  const { t } = useTranslate();
  const db = useSQLiteContext();

  const [name, setName] = useState(person.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const outcome = buildPerson(name);
    if (!outcome.ok) {
      setError(t(outcome.error));
      return;
    }

    if (outcome.body.name === person.name) {
      onClose();
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await enqueueCommand(
        db,
        { kind: 'person.update', targetId: person.id, medicationId: null, body: outcome.body },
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
          {t('rename')}
        </Text>

        {error ? <Notice tone="danger" message={error} /> : null}

        <Card>
          <Text style={styles.label}>{t('personName')}</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            autoFocus
            accessibilityLabel={t('personName')}
          />
        </Card>

        <Text style={styles.muted}>{t('queuedOffline')}</Text>

        <View style={styles.actions}>
          <Button tone="secondary" label={t('cancel')} onPress={onClose} disabled={busy} />
          <Button label={t('save')} onPress={() => void submit()} disabled={busy} />
        </View>
      </ScrollView>
    </Modal>
  );
}
