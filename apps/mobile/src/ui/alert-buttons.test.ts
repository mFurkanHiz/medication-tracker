import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
type Style = { $: { name: string; parent?: string }; item?: { $: { name: string }; _: string }[] };
type Xml = { resources: { style: Style[] } };
const { applyAlertButtonStyles } = require('../../plugins/with-alert-buttons-as-written.js') as {
  applyAlertButtonStyles: (xml: Xml) => Xml;
};

/** The AppTheme shape Expo 57's prebuild writes (synthetic fixture). */
const template = (): Xml => ({
  resources: {
    style: [
      {
        $: { name: 'AppTheme', parent: 'Theme.AppCompat.DayNight.NoActionBar' },
        item: [{ $: { name: 'android:editTextBackground' }, _: '@drawable/rn_edit_text_material' }],
      },
      { $: { name: 'Theme.App.SplashScreen', parent: 'Theme.SplashScreen' }, item: [] },
    ],
  },
});
const style = (xml: Xml, name: string) => xml.resources.style.find((s) => s.$.name === name);
const item = (s: Style | undefined, name: string) => s?.item?.find((i) => i.$.name === name)?._;

describe('alert buttons keep their translated case (no "PLANI SIL")', () => {
  it('points AppTheme at a dialog theme whose buttons are not all caps', () => {
    const xml = applyAlertButtonStyles(template());
    expect(item(style(xml, 'AppTheme'), 'alertDialogTheme')).toBe('@style/AppAlertDialogTheme');
    expect(item(style(xml, 'AppTheme'), 'android:editTextBackground')).toBe('@drawable/rn_edit_text_material');
    expect(style(xml, 'Theme.App.SplashScreen')).toBeDefined();
    expect(style(xml, 'AppAlertDialogTheme')?.$.parent).toBe('ThemeOverlay.AppCompat.Dialog.Alert');
    for (const slot of ['buttonBarPositiveButtonStyle', 'buttonBarNegativeButtonStyle', 'buttonBarNeutralButtonStyle']) {
      expect(item(style(xml, 'AppAlertDialogTheme'), slot)).toBe('@style/AppAlertDialogButton');
    }
    expect(item(style(xml, 'AppAlertDialogButton'), 'textAllCaps')).toBe('false');
    expect(item(style(xml, 'AppAlertDialogButton'), 'android:textAllCaps')).toBe('false');
  });

  it('is idempotent, since prebuild without --clean runs it on its own output', () => {
    const once = applyAlertButtonStyles(template());
    expect(applyAlertButtonStyles(applyAlertButtonStyles(template()))).toEqual(once);
  });

  it('is registered in app.json', () => {
    const app = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
    expect(app.expo.plugins).toContain('./plugins/with-alert-buttons-as-written.js');
  });
});
