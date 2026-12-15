import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findAnchor, locateEntry, type JumpOutcome } from './settingsSearchJump';
import { entry } from './settingsSearchTypes';

function Panes() {
  const [selected, setSelected] = React.useState('weather');
  return (
    <div data-settings-section-root>
      <button type="button" data-settings-anchor="external-nav-basemap" onClick={() => setSelected('basemap')}>Basemap</button>
      {selected === 'basemap' ? <input aria-label="Provider" data-settings-anchor="external-basemap-provider" /> : null}
      <select aria-label="Mode" data-settings-anchor="external-mode"><option>remote</option></select>
    </div>
  );
}

describe('locateEntry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('activates the reveal control when the target is not on screen, then finds the target', () => {
    render(<Panes />);
    const done = vi.fn<(outcome: JumpOutcome) => void>();
    act(() => {
      locateEntry(entry('external', 'external-basemap-provider', 'Basemap provider', '', ['x'], { reveal: 'external-nav-basemap', fallback: 'external-mode' }), done);
    });
    act(() => { vi.advanceTimersByTime(200); });
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0]![0]).toMatchObject({ exact: true, element: screen.getByLabelText('Provider') });
  });

  it('settles for the fallback anchor, then the section top, when the target never appears', () => {
    render(<Panes />);
    const withFallback = vi.fn<(outcome: JumpOutcome) => void>();
    locateEntry(entry('external', 'external-missing', 'Missing', '', ['x'], { fallback: 'external-mode' }), withFallback);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(withFallback.mock.calls[0]![0]).toMatchObject({ exact: false, element: screen.getByLabelText('Mode') });

    const withoutFallback = vi.fn<(outcome: JumpOutcome) => void>();
    locateEntry(entry('external', 'external-missing', 'Missing', '', ['x']), withoutFallback);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(withoutFallback.mock.calls[0]![0].element).toHaveAttribute('data-settings-section-root');
  });

  it('can be cancelled so a stale jump never fires', () => {
    render(<Panes />);
    const done = vi.fn();
    const cancel = locateEntry(entry('external', 'external-missing', 'Missing', '', ['x']), done);
    cancel();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(done).not.toHaveBeenCalled();
  });

  it('escapes quotes in anchor ids instead of throwing', () => {
    render(<Panes />);
    expect(findAnchor('a"b')).toBeNull();
  });
});
