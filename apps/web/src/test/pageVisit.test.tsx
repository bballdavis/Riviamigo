import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useVisitState } from '@riviamigo/dashboards/pageVisit';
import { usePageVisit } from '../components/dashboard/usePageVisit';

const show = (visitId: string, context: string | null) =>
  renderHook((props: { context: string | null }) => useVisitState<string>(visitId, 'pick', props.context, 'none'), {
    initialProps: { context },
  });

describe('what a page keeps for a visit', () => {
  it('is there again on the same visit and not on another', () => {
    const first = show('visit-a', 'range-1');
    act(() => first.result.current[1]('monday'));
    first.unmount();
    expect(show('visit-a', 'range-1').result.current[0]).toBe('monday');
    expect(show('visit-b', 'range-1').result.current[0]).toBe('none');
  });

  it('is dropped for good by another date range, but not while the vehicle is still loading', () => {
    const page = show('visit-c', 'range-1');
    act(() => page.result.current[1]('monday'));
    page.rerender({ context: null });
    expect(page.result.current[0]).toBe('none');
    page.rerender({ context: 'range-1' });
    expect(page.result.current[0]).toBe('monday');
    page.rerender({ context: 'range-2' });
    page.rerender({ context: 'range-1' });
    expect(page.result.current[0]).toBe('none');
  });

  it('is shared by every widget that names it', () => {
    const [table, map] = [show('visit-d', 'range-1'), show('visit-d', 'range-1')];
    act(() => table.result.current[1]('office'));
    expect(map.result.current[0]).toBe('office');
  });
});

describe('usePageVisit', () => {
  afterEach(() => window.history.replaceState(null, ''));
  const at = (key: string, index = 0) => window.history.replaceState({ __TSR_key: key, __TSR_index: index }, '');
  const visit = () => renderHook(() => usePageVisit('trips'));

  it('is the same visit after going back, and a new one when opened again', () => {
    at('one');
    const first = visit();
    const id = first.result.current;
    first.unmount();
    at('two');
    const second = visit();
    expect(second.result.current).not.toBe(id);
    second.unmount();
    at('one');
    expect(visit().result.current).toBe(id);
  });

  it('is another visit when the page is opened again on top of itself, and the first after jumping back', () => {
    at('five', 1);
    const page = visit();
    const id = page.result.current;
    at('six', 2);
    page.rerender();
    expect(page.result.current).not.toBe(id);
    at('five', 1);
    page.rerender();
    expect(page.result.current).toBe(id);
  });

  it('is the same visit while a custom dashboard is being edited, which has an entry of its own', () => {
    window.history.replaceState({ __TSR_key: 'view', __TSR_index: 1 }, '', '/d/mine');
    const page = visit();
    const id = page.result.current;
    window.history.replaceState({ __TSR_key: 'edit', __TSR_index: 2 }, '', '/d/mine?edit=1');
    page.rerender();
    expect(page.result.current).toBe(id);
    window.history.replaceState({ __TSR_key: 'done', __TSR_index: 3 }, '', '/d/mine');
    page.rerender();
    expect(page.result.current).toBe(id);
    window.history.replaceState(null, '', '/');
  });

  it('forgets everything when the account signs out', () => {
    at('seven');
    const page = visit();
    const id = page.result.current;
    const pick = show(id, 'range-1');
    act(() => pick.result.current[1]('monday'));
    page.unmount();
    act(() => void window.dispatchEvent(new Event('riviamigo:session-cleared')));
    expect(pick.result.current[0]).toBe('none');
    expect(visit().result.current).not.toBe(id);
  });

  it('follows a page whose history entry is replaced under it', () => {
    at('three');
    const page = visit();
    at('four');
    page.rerender();
    const id = page.result.current;
    page.unmount();
    at('four');
    expect(visit().result.current).toBe(id);
  });
});
