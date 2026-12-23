import { StyleSheet, Text, TextInput, View } from 'react-native';
import { DAY_PERIODS, MEAL_RELATIONS, SCHEDULES, SCHEDULE_KEYS, type PlanForm } from '../lib/commands';
import { enumKey } from '../lib/i18n';
import { WEEKDAY_KEYS } from '../lib/plans';
import { Choices } from '../ui/Choices';
import { sheetStyles as styles } from '../ui/sheet';
import { Button, Card, palette, useTranslate } from '../ui/theme';

/**
 * A plan's schedule, its timing and food, and its dates: the cards the add sheet and the
 * edit sheet share, so a plan reads and is typed the same way in both. Presentational
 * only; each sheet owns its form, its checks and what it queues.
 *
 * The rules the fields show are the web's: one pattern owns exactly its fields; a
 * schedule is pinned to a clock time or to a part of the day, never both; an as-needed
 * plan has no clock but may still record a preference and how the dose relates to food.
 */
export function PlanFields({
  form,
  set,
  effectiveFromHint,
}: {
  form: PlanForm;
  set: <K extends keyof PlanForm>(key: K, value: PlanForm[K]) => void;
  /** Said under the start date: the edit sheet's "from this day on". */
  effectiveFromHint?: string;
}) {
  const { t } = useTranslate();
  const scheduled = form.schedule !== 'AsNeeded';

  const periodOptions = (noneLabel: string) => [
    { value: '', label: noneLabel },
    ...DAY_PERIODS.map((period) => {
      const key = enumKey(period);
      return { value: period as string, label: key ? t(key) : period };
    }),
  ];

  return (
    <>
      <Card>
        <Text style={styles.label}>{t('schedule')}</Text>
        <Choices
          options={SCHEDULES.map((choice) => ({ value: choice, label: t(SCHEDULE_KEYS[choice]) }))}
          value={form.schedule}
          onChange={(value) => set('schedule', value)}
          accessibilityLabel={t('schedule')}
        />

        {form.schedule === 'SelectedWeekdays' ? (
          <View style={local.row} accessibilityLabel={t('scheduleWeekdays')}>
            {WEEKDAY_KEYS.map((key, bit) => {
              const checked = (form.weekdayMask & (1 << bit)) !== 0;

              return (
                <Button
                  key={key}
                  tone={checked ? 'primary' : 'secondary'}
                  label={t(key)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  onPress={() => set('weekdayMask', form.weekdayMask ^ (1 << bit))}
                  style={local.chip}
                />
              );
            })}
          </View>
        ) : null}

        {form.schedule === 'EveryNDays' ? (
          <>
            <Text style={styles.label}>{t('intervalDays')}</Text>
            <TextInput
              style={styles.input}
              value={form.intervalDays}
              onChangeText={(value) => set('intervalDays', value)}
              keyboardType="number-pad"
              accessibilityLabel={t('intervalDays')}
            />
          </>
        ) : null}

        {form.schedule === 'DayOfMonth' ? (
          <>
            <Text style={styles.label}>{t('dayOfMonth')}</Text>
            <TextInput
              style={styles.input}
              value={form.dayOfMonth}
              onChangeText={(value) => set('dayOfMonth', value)}
              keyboardType="number-pad"
              accessibilityLabel={t('dayOfMonth')}
            />
            <Text style={styles.muted}>{t('dayOfMonthHint')}</Text>
          </>
        ) : null}

        {form.schedule === 'EveryNMonths' ? (
          <>
            <Text style={styles.label}>{t('intervalMonths')}</Text>
            <TextInput
              style={styles.input}
              value={form.intervalMonths}
              onChangeText={(value) => set('intervalMonths', value)}
              keyboardType="number-pad"
              accessibilityLabel={t('intervalMonths')}
            />
            <Text style={styles.muted}>{t('intervalMonthsHint')}</Text>
          </>
        ) : null}
      </Card>

      <Card>
        {scheduled ? (
          <>
            <Text style={styles.label}>{t('whenInDay')}</Text>
            <Choices
              options={periodOptions(t('useExactTime'))}
              value={form.dayPeriod}
              onChange={(value) => set('dayPeriod', value)}
              accessibilityLabel={t('whenInDay')}
            />
            {form.dayPeriod === '' ? (
              <>
                <Text style={styles.label}>{t('exactTime')}</Text>
                <TextInput
                  style={styles.input}
                  value={form.localTime}
                  onChangeText={(value) => set('localTime', value)}
                  keyboardType="numbers-and-punctuation"
                  placeholder="08:00"
                  placeholderTextColor={palette.inkFaint}
                  accessibilityLabel={t('exactTime')}
                />
              </>
            ) : null}
          </>
        ) : (
          <>
            {/* No clock here on purpose: a dose fixed to a time is a scheduled dose,
                and that is a choice above. A preference is not a time. */}
            <Text style={styles.label}>
              {t('preferredTime')} · {t('optional')}
            </Text>
            <Choices
              options={periodOptions(t('noTimePreference'))}
              value={form.dayPeriod}
              onChange={(value) => set('dayPeriod', value)}
              accessibilityLabel={t('preferredTime')}
            />
            <Text style={styles.muted}>{t('preferredTimeHint')}</Text>
            <Text style={styles.muted}>{t('asNeededExplainer')}</Text>
          </>
        )}

        <Text style={styles.label}>
          {t('mealRelation')} · {t('optional')}
        </Text>
        <Choices
          options={[
            { value: '', label: t('none') },
            ...MEAL_RELATIONS.map((relation) => {
              const key = enumKey(relation);
              return { value: relation as string, label: key ? t(key) : relation };
            }),
          ]}
          value={form.mealRelation}
          onChange={(value) => set('mealRelation', value)}
          accessibilityLabel={t('mealRelation')}
        />
        <Text style={styles.muted}>{t('mealRelationHint')}</Text>
      </Card>

      <Card>
        <Text style={styles.label}>{t('effectiveFrom')}</Text>
        <TextInput
          style={styles.input}
          value={form.effectiveFrom}
          onChangeText={(value) => set('effectiveFrom', value)}
          keyboardType="numbers-and-punctuation"
          placeholder="2026-10-09"
          placeholderTextColor={palette.inkFaint}
          accessibilityLabel={t('effectiveFrom')}
        />
        {effectiveFromHint ? <Text style={styles.muted}>{effectiveFromHint}</Text> : null}

        <Text style={styles.label}>
          {t('effectiveTo')} · {t('optional')}
        </Text>
        <TextInput
          style={styles.input}
          value={form.effectiveTo}
          onChangeText={(value) => set('effectiveTo', value)}
          keyboardType="numbers-and-punctuation"
          placeholder="2027-01-31"
          placeholderTextColor={palette.inkFaint}
          accessibilityLabel={t('effectiveTo')}
        />
      </Card>
    </>
  );
}

const local = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { minHeight: 40, paddingHorizontal: 12 },
});
