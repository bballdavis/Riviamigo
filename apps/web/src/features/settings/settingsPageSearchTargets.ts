import { defineSettingsTargets } from '@/features/settings/search/settingsTarget';

/**
 * Search metadata for the controls in SettingsPage.tsx. They live here, next to the section,
 * because that file is at its architecture size budget. Only `pnpm settings:index` reads this module; the section never imports it.
 */
export const SEARCH_TARGETS = defineSettingsTargets({
  'dashboards-how-it-works': {
    label: 'How dashboard defaults and personal copies work',
    description: 'Explains system defaults, personal copies, reset and restore.',
    keywords: ['help', 'explanation', 'system default', 'customize', 'reset', 'personal copy'],
  },
  'dashboards-edit-button': {
    label: 'Show edit button on dashboard pages',
    description: 'Adds the page-level edit shortcut to every dashboard.',
    keywords: ['edit mode', 'shortcut', 'pencil', 'toggle', 'switch', 'layout'],
  },
  'account-change-password': {
    label: 'Change password',
    description: 'Change your password; every browser session is signed out.',
    keywords: ['security', 'reset password', 'update password'],
    requires: 'passwordLogin',
  },
  'account-current-password': {
    label: 'Current password',
    description: 'Your existing password, to confirm the change.',
    keywords: ['verify', 'old password'],
    requires: 'passwordLogin',
  },
  'account-new-password': {
    label: 'New password',
    description: 'Choose a new password.',
    keywords: ['requirements', 'minimum length', 'strength'],
    requires: 'passwordLogin',
  },
  'account-confirm-password': {
    label: 'Confirm new password',
    description: 'Type the new password again.',
    keywords: ['repeat', 'match'],
    requires: 'passwordLogin',
  },
  'account-sign-out': {
    label: 'Sign out',
    description: 'End this session.',
    keywords: ['log out', 'logout', 'leave'],
  },
});
