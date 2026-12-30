import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getDefaultBySlug, type DashboardConfig } from '@riviamigo/dashboards';
import { useDashboardEditDraft } from './useDashboardEditDraft';

const base = getDefaultBySlug('battery')!;
const layout = (title: string, overrides: Partial<DashboardConfig> = {}): DashboardConfig => ({
  ...base,
  widgets: [{ ...base.widgets[0]!, title }],
  ...overrides,
});
const titleOf = (config: DashboardConfig | null | undefined) => config?.widgets[0]?.title;

interface Props {
  savedConfig: DashboardConfig | undefined;
  controlledEditMode?: boolean;
  slug?: string;
}

function renderDraft(initialProps: Props) {
  return renderHook(
    ({ savedConfig, controlledEditMode = true, slug = 'battery' }: Props) =>
      useDashboardEditDraft({ savedConfig, slug, controlledEditMode, onEditModeChange: () => undefined }),
    { initialProps },
  );
}

describe('a draft opened straight from an edit link', () => {
  it('takes the newer saved layout while it has no edits', () => {
    const { result, rerender } = renderDraft({ savedConfig: layout('stored copy') });
    rerender({ savedConfig: layout('from the server') });
    expect(titleOf(result.current.localConfig)).toBe('from the server');
    expect(result.current.isDirty).toBe(false);
    expect(result.current.savedLayoutChanged).toBe(false);
  });

  it.each([
    ['the same dashboard', {}],
    ['a personal copy made in another tab', { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', isDefault: false }],
  ])('keeps edits when the newer layout is %s, and says so', (_name, overrides) => {
    const { result, rerender } = renderDraft({ savedConfig: layout('stored copy') });
    act(() => result.current.setLocalConfig(layout('my edit')));
    expect(result.current.savedLayoutChanged).toBe(false);
    rerender({ savedConfig: layout('from the server', overrides) });
    expect(titleOf(result.current.localConfig)).toBe('my edit');
    expect(result.current.isDirty).toBe(true);
    expect(result.current.savedLayoutChanged).toBe(true);
  });

  it('keeps a personal draft personal when the page falls back to the default, and says so', () => {
    const personal = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', isDefault: false };
    const { result, rerender } = renderDraft({ savedConfig: layout('same layout', personal) });
    act(() => result.current.setLocalConfig(layout('my edit', personal)));
    // Even with the same cards, it is another dashboard.
    rerender({ savedConfig: layout('same layout') });
    expect(result.current.localConfig).toMatchObject(personal);
    expect(titleOf(result.current.localConfig)).toBe('my edit');
    expect(result.current.savedLayoutChanged).toBe(true);
  });

  it('does not count gaps the grid closed by itself as an edit, and never hides one', () => {
    const { result, rerender } = renderDraft({ savedConfig: layout('stored copy') });
    act(() => result.current.changeConfig(layout('stored copy', { controls: { dateRange: false } }), { automatic: true }));
    expect(result.current.isDirty).toBe(false);
    rerender({ savedConfig: layout('from the server') });
    expect(titleOf(result.current.localConfig)).toBe('from the server');

    act(() => result.current.changeConfig(layout('my edit')));
    act(() => result.current.changeConfig(layout('my edit', { controls: { dateRange: false } }), { automatic: true }));
    expect(result.current.isDirty).toBe(true);
    rerender({ savedConfig: layout('newest') });
    expect(titleOf(result.current.localConfig)).toBe('my edit');
  });

  it('does not count a card the page resized by itself as an edit', () => {
    const { result, rerender } = renderDraft({ savedConfig: layout('stored copy') });
    act(() => result.current.updateWidgetLayout(base.widgets[0]!.id, 7));
    expect(result.current.localConfig?.widgets[0]?.layout.h).toBe(7);
    rerender({ savedConfig: layout('from the server') });
    expect(titleOf(result.current.localConfig)).toBe('from the server');
  });

  it('starts over on another page and when edit mode ends', () => {
    const { result, rerender } = renderDraft({ savedConfig: layout('stored copy') });
    act(() => result.current.setLocalConfig(layout('my edit')));
    rerender({ savedConfig: layout('other page'), slug: 'other' });
    expect(titleOf(result.current.localConfig)).toBe('other page');
    rerender({ savedConfig: layout('other page'), slug: 'other', controlledEditMode: false });
    expect(result.current.localConfig).toBeNull();
  });
});

describe('importing a layout', () => {
  it('keeps the import when edit mode turns on, and while it is already on', () => {
    const saved = layout('saved');
    const { result, rerender } = renderDraft({ savedConfig: saved, controlledEditMode: false });
    act(() => void result.current.importLayout(layout('imported', { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'File name' })));
    rerender({ savedConfig: saved });
    expect(titleOf(result.current.localConfig)).toBe('imported');
    expect(result.current.localConfig).toMatchObject({ id: saved.id, name: saved.name, isDefault: saved.isDefault });
    expect(result.current.isDirty).toBe(true);

    act(() => void result.current.importLayout(layout('imported again')));
    expect(titleOf(result.current.localConfig)).toBe('imported again');
    expect(result.current.isDirty).toBe(true);
  });

  it('refuses before the dashboard has loaded', () => {
    const { result } = renderDraft({ savedConfig: undefined, controlledEditMode: false });
    let accepted = true;
    act(() => { accepted = result.current.importLayout(layout('imported')); });
    expect(accepted).toBe(false);
    expect(result.current.localConfig).toBeNull();
  });
});
