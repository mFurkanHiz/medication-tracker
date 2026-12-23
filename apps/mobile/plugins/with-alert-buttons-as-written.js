/**
 * Android uppercases alert-dialog buttons in the device's locale, not the app's.
 * On a phone not set to Turkish, "Planı sil" became "PLANI SIL". This keeps the
 * buttons exactly as translated. A config plugin, because /android is generated
 * by `expo prebuild` and is not committed.
 */
const { AndroidConfig, withAndroidStyles } = require('expo/config-plugins');

const DIALOG_THEME = 'AppAlertDialogTheme';
const BUTTON_STYLE = 'AppAlertDialogButton';

/** Pure and idempotent: prebuild without --clean runs it again on the same styles.xml. */
function applyAlertButtonStyles(xml) {
  xml = AndroidConfig.Styles.assignStylesValue(xml, {
    add: true,
    parent: AndroidConfig.Styles.getAppThemeGroup(),
    name: 'alertDialogTheme',
    value: `@style/${DIALOG_THEME}`,
  });

  const ours = [
    {
      $: { name: DIALOG_THEME, parent: 'ThemeOverlay.AppCompat.Dialog.Alert' },
      item: ['buttonBarPositiveButtonStyle', 'buttonBarNegativeButtonStyle', 'buttonBarNeutralButtonStyle'].map(
        (name) => ({ $: { name }, _: `@style/${BUTTON_STYLE}` }),
      ),
    },
    {
      $: { name: BUTTON_STYLE, parent: 'Widget.AppCompat.Button.ButtonBar.AlertDialog' },
      // Both are needed: AppCompat reads the app attribute, the framework reads android:.
      item: [
        { $: { name: 'textAllCaps' }, _: 'false' },
        { $: { name: 'android:textAllCaps' }, _: 'false' },
      ],
    },
  ];
  const names = new Set(ours.map((style) => style.$.name));
  xml.resources.style = [...(xml.resources.style ?? []).filter((style) => !names.has(style.$.name)), ...ours];
  return xml;
}

const withAlertButtonsAsWritten = (config) =>
  withAndroidStyles(config, (next) => {
    next.modResults = applyAlertButtonStyles(next.modResults);
    return next;
  });

module.exports = withAlertButtonsAsWritten;
module.exports.applyAlertButtonStyles = applyAlertButtonStyles;
