import * as React from 'react';
import type { SettingsSection } from '../settingsSections';
import { locateEntry, revealElement } from './settingsSearchJump';
import type { SettingsSearchEntry } from './settingsSearchTypes';

/** A jump the user abandoned (for example by staying on a section with unsaved edits) must not fire later. */
const PENDING_MAX_MS = 30_000;

interface PendingJump {
  entry: SettingsSearchEntry;
  requestedAt: number;
}

/**
 * Open the entry's section through `onSelectSection` (the page's own section
 * switch, which keeps the `?section=` URL and the unsaved-changes guard), then
 * scroll to the control, focus it and ring it once the section has mounted.
 */
export function useSettingsJump({
  activeSection,
  onSelectSection,
}: {
  activeSection: SettingsSection;
  onSelectSection: (section: SettingsSection) => void;
}) {
  const [pending, setPending] = React.useState<PendingJump | null>(null);
  const [notice, setNotice] = React.useState('');

  const jumpTo = React.useCallback((entry: SettingsSearchEntry) => {
    setNotice('');
    setPending({ entry, requestedAt: Date.now() });
    if (entry.sectionId !== activeSection) onSelectSection(entry.sectionId);
  }, [activeSection, onSelectSection]);

  React.useEffect(() => {
    if (!pending || pending.entry.sectionId !== activeSection) return undefined;
    if (Date.now() - pending.requestedAt > PENDING_MAX_MS) {
      setPending(null);
      return undefined;
    }
    return locateEntry(pending.entry, ({ element, exact }) => {
      setPending(null);
      if (element) revealElement(element, { ring: exact || !element.hasAttribute('data-settings-section-root') });
      if (!exact) {
        setNotice(`“${pending.entry.label}” is not shown right now, so ${element?.hasAttribute('data-settings-section-root') ? 'the section is' : 'the nearest control is'} selected instead.`);
      }
    });
  }, [pending, activeSection]);

  const clearNotice = React.useCallback(() => setNotice(''), []);
  return { jumpTo, notice, clearNotice };
}
