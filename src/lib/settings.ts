export const AUTO_SAVE_ON_BLUR_KEY = 'jflap-lite.auto-save-on-blur';
export const CLEAR_WORKSPACE_ON_EXIT_KEY = 'jflap-lite.clear-workspace-on-exit';
export const THEME_KEY = 'jflap-lite.theme';
export const THEME_OPTIONS = [
   { label: 'Claro', value: 'light' },
   { label: 'Oscuro', value: 'dark' },
   { label: 'Usar tema del sistema', value: 'system' },
] as const;
export type AppTheme = (typeof THEME_OPTIONS)[number]['value'];
export type SimulationPosition = 'left' | 'right' | 'bottom';
const keys = [
   AUTO_SAVE_ON_BLUR_KEY,
   CLEAR_WORKSPACE_ON_EXIT_KEY,
   'jflap-lite.preferences.v1',
   THEME_KEY,
   'jflap-lite.accent',
   'jflap-lite.palette',
   'jflap-lite.empty-symbol',
   'jflap-lite.undo-limit',
   'jflap-lite.ui.v1',
] as const;

/**
 * Reads the selected application theme without inputs.
 * @returns The supported theme closest to the stored preference.
 */
export function readTheme(): AppTheme {
   const value = localStorage.getItem(THEME_KEY);
   if (value === 'ocean' || value === 'forest') return 'dark';
   return THEME_OPTIONS.find((option) => option.value === value)?.value ?? 'light';
}

export function storedSettings(): Record<string, string> {
   return Object.fromEntries(
      keys.flatMap((key) => {
         const value = localStorage.getItem(key);
         return value === null ? [] : [[key, value]];
      })
   );
}
export function restoreSettings(settings: unknown) {
   if (!settings || typeof settings !== 'object') return;
   for (const key of keys) {
      const value = (settings as Record<string, unknown>)[key];
      if (typeof value === 'string') localStorage.setItem(key, value);
   }
}
export function settingsChanged() {
   window.dispatchEvent(new Event('jflap-settings-changed'));
}
export function readUiSettings(): Record<string, unknown> {
   try {
      return JSON.parse(localStorage.getItem('jflap-lite.ui.v1') || '{}');
   } catch {
      return {};
   }
}
