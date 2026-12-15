import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Car, Lock, Ruler } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsSection, SettingsSectionInfo } from '../settingsSections';
import { SettingsSearch } from './SettingsSearch';
import { entry, type SettingsSearchAccess } from './settingsSearchTypes';

const sections: SettingsSectionInfo[] = [
  { id: 'vehicles', label: 'Vehicles', icon: Car },
  { id: 'units', label: 'Units', icon: Ruler },
  { id: 'authentication', label: 'Authentication', icon: Lock },
];

const entries = [
  entry('units', 'units-timezone', 'Application time zone', 'Dates and backups use this clock.', ['timezone', 'tz']),
  entry('units', 'units-speed', 'Speed unit', 'Miles per hour or kilometers per hour.', ['mph']),
  entry('units', 'units-hidden-field', 'Custom pressure', 'Only in custom mode.', ['psi'], { fallback: 'units-timezone' }),
  entry('vehicles', 'vehicles-pause', 'Pause data collection', 'Stop collecting from Rivian.', ['halt']),
  entry('authentication', 'auth-enable', 'Enable SSO', 'OIDC sign-in.', ['oidc'], { requires: 'authentication' }),
];

const user: SettingsSearchAccess = { backups: false, authentication: false, systemAdmin: false, passwordLogin: true };
const superUser: SettingsSearchAccess = { backups: true, authentication: true, systemAdmin: true, passwordLogin: true };

/** Stands in for SettingsContent: the open section decides which controls exist. */
function Harness({ access = user, visible = sections.slice(0, 2), start = 'vehicles', onSwitch }: {
  access?: SettingsSearchAccess;
  visible?: SettingsSectionInfo[];
  start?: SettingsSection;
  onSwitch?: (section: SettingsSection) => void;
}) {
  const [active, setActive] = React.useState<SettingsSection>(start);
  return (
    <div>
      <SettingsSearch
        sections={visible}
        activeSection={active}
        access={access}
        entries={entries}
        onSelectSection={(next) => {
          onSwitch?.(next);
          setActive(next);
        }}
      />
      <button type="button">Outside control</button>
      <div data-settings-section-root>
        {active === 'vehicles' && <button type="button" data-settings-anchor="vehicles-pause">Pause</button>}
        {active === 'units' && (
          <>
            <label data-settings-anchor="units-timezone" className="grid">
              Time zone
              <select aria-label="Time zone select"><option>UTC</option></select>
            </label>
            <div data-settings-anchor="units-speed" tabIndex={-1}>Speed</div>
          </>
        )}
        {active === 'authentication' && <button type="button" data-settings-anchor="auth-enable">SSO</button>}
      </div>
    </div>
  );
}

function box() {
  return screen.getByRole('combobox', { name: 'Search settings' });
}

describe('SettingsSearch', () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is a labelled combobox that starts collapsed', () => {
    render(<Harness />);
    const input = box();
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).toHaveAttribute('aria-autocomplete', 'list');
    expect(input).not.toHaveAttribute('aria-activedescendant');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('filters live, groups results by section and announces the count', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    await typist.type(box(), 'time');
    const list = screen.getByRole('listbox');
    expect(box()).toHaveAttribute('aria-expanded', 'true');
    expect(box()).toHaveAttribute('aria-controls', list.id);
    const group = within(list).getByRole('group', { name: 'Units' });
    expect(within(group).getByRole('option', { name: /Application time zone/ })).toBeInTheDocument();
    expect(within(list).queryByRole('option', { name: /Pause data collection/ })).toBeNull();
    expect(screen.getByText('1 result in 1 section.')).toBeInTheDocument();

    await typist.clear(box());
    await typist.type(box(), 'collection');
    expect(within(screen.getByRole('listbox')).getByRole('group', { name: 'Vehicles' })).toBeInTheDocument();
  });

  it('moves through results with the arrow keys and tracks the active option', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    await typist.type(box(), 'unit');
    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(1);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(box()).toHaveAttribute('aria-activedescendant', options[0]!.id);

    await typist.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    expect(box()).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[1]!.id);

    await typist.keyboard('{ArrowUp}{ArrowUp}');
    const last = screen.getAllByRole('option').at(-1)!;
    expect(last).toHaveAttribute('aria-selected', 'true');
  });

  it('clears and closes on Escape', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    await typist.type(box(), 'speed');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await typist.keyboard('{Escape}');
    expect(box()).toHaveValue('');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box()).toHaveAttribute('aria-expanded', 'false');
  });

  it('focuses the box on / unless the user is typing in a field', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    screen.getByRole('button', { name: 'Outside control' }).focus();
    await typist.keyboard('/');
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue('');

    // Typing a slash inside the box itself, or any other field, is just text.
    await typist.keyboard('a/b');
    expect(box()).toHaveValue('a/b');
  });

  it('does not steal / from another field', async () => {
    const typist = userEvent.setup();
    render(<><input aria-label="Other field" /><Harness /></>);
    await typist.click(screen.getByLabelText('Other field'));
    await typist.keyboard('/');
    expect(screen.getByLabelText('Other field')).toHaveValue('/');
    expect(box()).not.toHaveFocus();
  });

  it('shows an empty state and a count of zero when nothing matches', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    await typist.type(box(), 'zzzzzz');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getAllByText(/No settings match “zzzzzz”/).length).toBeGreaterThan(0);
  });

  it('never offers a section or control the user cannot see', async () => {
    const typist = userEvent.setup();
    const { unmount } = render(<Harness />);
    await typist.type(box(), 'sso');
    expect(screen.queryByRole('option')).toBeNull();
    unmount();

    render(<Harness access={superUser} visible={sections} />);
    await typist.type(box(), 'sso');
    expect(within(screen.getByRole('listbox')).getByRole('group', { name: 'Authentication' })).toBeInTheDocument();
  });

  it('keeps every option at least 44px tall and the list inside the viewport', async () => {
    const typist = userEvent.setup();
    render(<Harness />);
    await typist.type(box(), 'unit');
    for (const option of screen.getAllByRole('option')) expect(option.className).toContain('min-h-11');
    expect(screen.getByRole('listbox').parentElement?.className).toMatch(/max-h-\[min\(26rem,60dvh\)\]/);
    expect(screen.getByRole('listbox').parentElement?.className).toContain('overflow-y-auto');
    expect(box().className).toContain('h-11');
    expect(box().parentElement?.parentElement?.className).toContain('relative');
  });

  describe('jumping to a result', () => {
    it('switches section, scrolls, focuses and highlights the control on Enter', async () => {
      const typist = userEvent.setup();
      const onSwitch = vi.fn();
      render(<Harness onSwitch={onSwitch} />);
      await typist.type(box(), 'time zone');
      await typist.keyboard('{Enter}');

      expect(onSwitch).toHaveBeenCalledWith('units');
      const target = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-settings-anchor="units-timezone"]');
        expect(found).toHaveAttribute('data-settings-highlight');
        return found!;
      });
      expect(target.scrollIntoView).toHaveBeenCalled();
      // The wrapper is not focusable, so its first field takes focus.
      expect(screen.getByLabelText('Time zone select')).toHaveFocus();
      expect(box()).toHaveValue('');
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('jumps within the open section without switching it', async () => {
      const typist = userEvent.setup();
      const onSwitch = vi.fn();
      render(<Harness start="units" onSwitch={onSwitch} />);
      await typist.type(box(), 'speed');
      await typist.click(screen.getByRole('option', { name: /Speed unit/ }));
      expect(onSwitch).not.toHaveBeenCalled();
      const target = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]');
        expect(found).toHaveAttribute('data-settings-highlight');
        return found!;
      });
      expect(target).toHaveFocus();
    });

    it('honors prefers-reduced-motion when scrolling', async () => {
      const typist = userEvent.setup();
      window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
      render(<Harness start="units" />);
      await typist.type(box(), 'speed');
      await typist.keyboard('{Enter}');
      const target = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]');
        expect(found).toHaveAttribute('data-settings-highlight');
        return found!;
      });
      expect(target.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
      Reflect.deleteProperty(window, 'matchMedia');
    });

    it('scrolls smoothly when motion is allowed', async () => {
      const typist = userEvent.setup();
      window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
      render(<Harness start="units" />);
      await typist.type(box(), 'speed');
      await typist.keyboard('{Enter}');
      const target = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]');
        expect(found).toHaveAttribute('data-settings-highlight');
        return found!;
      });
      expect(target.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
      Reflect.deleteProperty(window, 'matchMedia');
    });

    // scrollIntoView is mocked on the prototype, and the listbox scrolls its active option too.
    const scrollsOf = (element: HTMLElement) =>
      vi.mocked(element.scrollIntoView).mock.contexts.filter((context) => context === element).length;

    it('centers the control again when loading content pushed it to the edge', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const typist = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness start="units" />);
      await typist.type(box(), 'speed');
      await typist.keyboard('{Enter}');
      const target = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]')!;
      await waitFor(() => expect(scrollsOf(target)).toBe(1));
      // Content above it finished loading and pushed it to the bottom edge.
      target.getBoundingClientRect = () =>
        ({ top: window.innerHeight - 60, bottom: window.innerHeight - 20, height: 40 }) as DOMRect;
      act(() => { vi.advanceTimersByTime(700); });
      expect(scrollsOf(target)).toBe(2);
    });

    it('leaves the scroll alone once the control is near the middle', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const typist = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness start="units" />);
      await typist.type(box(), 'speed');
      await typist.keyboard('{Enter}');
      const target = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]')!;
      await waitFor(() => expect(scrollsOf(target)).toBe(1));
      target.getBoundingClientRect = () =>
        ({ top: window.innerHeight / 2 - 20, bottom: window.innerHeight / 2 + 20, height: 40 }) as DOMRect;
      act(() => { vi.advanceTimersByTime(700); });
      expect(scrollsOf(target)).toBe(1);
    });

    it('removes the highlight after a moment', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const typist = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness start="units" />);
      await typist.type(box(), 'speed');
      await typist.keyboard('{Enter}');
      const target = document.querySelector<HTMLElement>('[data-settings-anchor="units-speed"]')!;
      await waitFor(() => expect(target).toHaveAttribute('data-settings-highlight'));
      act(() => { vi.advanceTimersByTime(2500); });
      expect(target).not.toHaveAttribute('data-settings-highlight');
    });

    it('falls back to the nearest control and says so when the control is not shown', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const typist = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness start="units" />);
      await typist.type(box(), 'pressure');
      await typist.keyboard('{Enter}');
      await act(async () => { vi.advanceTimersByTime(3000); });
      const fallback = document.querySelector<HTMLElement>('[data-settings-anchor="units-timezone"]')!;
      expect(fallback).toHaveAttribute('data-settings-highlight');
      expect(screen.getByText(/“Custom pressure” is not shown right now/)).toBeInTheDocument();
    });

    it('ignores an element the page keeps hidden and uses the next one', async () => {
      const typist = userEvent.setup();
      render(
        <>
          <div hidden><button type="button" data-settings-anchor="vehicles-pause">Hidden twin</button></div>
          <Harness />
        </>,
      );
      await typist.type(box(), 'pause');
      await typist.keyboard('{Enter}');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Pause' })).toHaveFocus());
    });

    it('opens a section through the page switch even when a control must load first', async () => {
      const typist = userEvent.setup();
      render(<Harness access={superUser} visible={sections} />);
      await typist.type(box(), 'sso');
      fireEvent.click(screen.getByRole('option', { name: /Enable SSO/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'SSO' })).toHaveFocus());
    });
  });
});
