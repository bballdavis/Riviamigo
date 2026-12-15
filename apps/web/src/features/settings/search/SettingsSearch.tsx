import * as React from 'react';
import { Search, X } from 'lucide-react';
import type { SettingsSection, SettingsSectionInfo } from '../settingsSections';
import { SETTINGS_SEARCH_INDEX } from './settingsSearchIndex';
import { flattenGroups, searchSettings } from './settingsSearchMatcher';
import type { SettingsSearchAccess, SettingsSearchEntry } from './settingsSearchTypes';
import { useSettingsJump } from './useSettingsJump';

export interface SettingsSearchProps {
  /** The sections this user can see, in display order. */
  sections: readonly SettingsSectionInfo[];
  activeSection: SettingsSection;
  /** The page's section switch; it keeps the `?section=` URL and the unsaved-changes guard. */
  onSelectSection: (section: SettingsSection) => void;
  access: SettingsSearchAccess;
  /** Defaults to the shared index; tests pass a small one. */
  entries?: readonly SettingsSearchEntry[];
}

const EDITABLE_TARGET = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="combobox"], [role="textbox"]';

/**
 * Full-width search over every Settings control. It is a combobox with a
 * grouped listbox: arrows move through results, Enter jumps, Escape clears,
 * and `/` focuses the box from anywhere on the page that is not a field.
 */
export function SettingsSearch({ sections, activeSection, onSelectSection, access, entries = SETTINGS_SEARCH_INDEX }: SettingsSearchProps) {
  const baseId = React.useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const { jumpTo, notice, clearNotice } = useSettingsJump({ activeSection, onSelectSection });

  const groups = React.useMemo(
    () => searchSettings(query, entries, sections, access),
    [query, entries, sections, access],
  );
  const flat = React.useMemo(() => flattenGroups(groups), [groups]);
  const hasQuery = query.trim().length > 0;
  const showList = open && hasQuery && flat.length > 0;
  const showEmpty = open && hasQuery && flat.length === 0;
  const optionId = (entry: SettingsSearchEntry) => `${baseId}-option-${entry.id}`;
  const activeEntry = showList ? flat[Math.min(activeIndex, flat.length - 1)] : undefined;

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(EDITABLE_TARGET)) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  React.useEffect(() => {
    if (!activeEntry) return;
    document.getElementById(optionId(activeEntry))?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from baseId, which is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEntry]);

  const liveMessage = !hasQuery
    ? ''
    : flat.length === 0
      ? `No settings match “${query.trim()}”.`
      : `${flat.length} ${flat.length === 1 ? 'result' : 'results'} in ${groups.length} ${groups.length === 1 ? 'section' : 'sections'}.`;

  function clear() {
    setQuery('');
    setOpen(false);
    setActiveIndex(0);
  }

  function choose(entry: SettingsSearchEntry) {
    clear();
    jumpTo(entry);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!hasQuery || flat.length === 0) return;
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((current) => (Math.min(current, flat.length - 1) + step + flat.length) % flat.length);
    } else if (event.key === 'Enter') {
      if (activeEntry) {
        event.preventDefault();
        choose(activeEntry);
      }
    } else if (event.key === 'Escape') {
      if (hasQuery || open) {
        event.preventDefault();
        event.stopPropagation();
        clear();
      }
    }
  }

  return (
    <div
      ref={rootRef}
      role="search"
      className="relative mb-5"
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label htmlFor={inputId} className="sr-only">Search settings</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-tertiary" aria-hidden="true" />
        <input
          data-settings-search="skip" // the search box itself is not a setting
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-label="Search settings"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={showList ? listboxId : undefined}
          aria-activedescendant={activeEntry ? optionId(activeEntry) : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search every setting"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setActiveIndex(0);
            clearNotice();
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="h-11 w-full rounded-xl border border-border bg-bg-elevated pl-10 pr-24 text-base text-fg placeholder:text-fg-tertiary transition-colors hover:border-border-strong focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent sm:text-sm"
        />
        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-1">
          {!hasQuery ? (
            <kbd className="mr-2 hidden rounded border border-border px-1.5 py-0.5 font-mono text-xs text-fg-tertiary sm:inline" aria-hidden="true">/</kbd>
          ) : (
            <button
              type="button"
              aria-label="Clear search"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                clear();
                inputRef.current?.focus();
              }}
              className="grid h-11 w-11 place-items-center rounded-lg text-fg-tertiary transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* A live region without role="status": other Settings sections own the page's status role. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">{liveMessage}</div>
      <p aria-live="polite" className={notice ? 'mt-2 text-xs text-fg-secondary' : 'sr-only'}>{notice}</p>

      {showEmpty ? (
        <div className="absolute inset-x-0 top-full z-30 mt-2 rounded-xl border border-border bg-bg-surface px-4 py-5 text-center text-sm text-fg-secondary shadow-lg">
          No settings match “{query.trim()}”. Try a different word, such as a unit, vendor or section name.
        </div>
      ) : null}

      {showList ? (
        <div className="absolute inset-x-0 top-full z-30 mt-2 max-h-[min(26rem,60dvh)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-bg-surface shadow-lg">
          <div id={listboxId} role="listbox" aria-label="Settings search results">
            {groups.map((group) => {
              const Icon = group.section.icon;
              const headingId = `${baseId}-group-${group.section.id}`;
              return (
                <div key={group.section.id} role="group" aria-labelledby={headingId}>
                  <div
                    id={headingId}
                    className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-bg-surface px-3 py-2 text-xs font-semibold uppercase tracking-wider text-fg-secondary"
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {group.section.label}
                  </div>
                  {group.results.map((result) => {
                    const active = result === activeEntry;
                    return (
                      <div
                        key={result.id}
                        id={optionId(result)}
                        role="option"
                        aria-selected={active}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => setActiveIndex(flat.indexOf(result))}
                        onClick={() => choose(result)}
                        className={[
                          'flex min-h-11 cursor-pointer flex-col justify-center px-3 py-2 transition-colors',
                          active ? 'bg-accent-muted text-fg' : 'text-fg hover:bg-bg-elevated/70',
                        ].join(' ')}
                      >
                        <span className="text-sm font-medium">{result.label}</span>
                        {result.description ? <span className="line-clamp-2 text-xs text-fg-tertiary">{result.description}</span> : null}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
