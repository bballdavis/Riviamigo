import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ layouts: {} as Record<string, unknown>, save: vi.fn() }));

vi.mock('@riviamigo/ui/primitives', async () => await import('@/test/mockPrimitives'));
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }));
vi.mock('@riviamigo/hooks', () => ({
  useUserPreferences: () => ({ data: { table_layouts: mocks.layouts }, isError: false, refetch: vi.fn() }),
  useUpdateTableLayout: () => ({ mutateAsync: mocks.save, isPending: false }),
}));

import { SettingsDraftProvider } from '../drafts/SettingsDraftProvider';
import { TableSettingsSection } from './TableSettingsSection';

const section = () => <SettingsDraftProvider><TableSettingsSection /></SettingsDraftProvider>;
const previewHeaders = () => within(screen.getByRole('table')).getAllByRole('columnheader').map((header) => header.textContent);
const columnRows = () => within(screen.getByRole('region', { name: 'Columns' })).getAllByRole('listitem').map((row) => row.getAttribute('data-column-id'));

describe('Settings > Tables', () => {
  beforeEach(() => {
    mocks.layouts = {};
    mocks.save.mockReset();
    mocks.save.mockImplementation(async ({ tableId, layout }: { tableId: string; layout: unknown }) => {
      const { [tableId]: _old, ...rest } = mocks.layouts;
      mocks.layouts = layout ? { ...rest, [tableId]: layout } : rest;
    });
  });

  it('lists every table with its current layout', () => {
    render(section());
    for (const name of ['Trip History', 'Charging Sessions', 'Phantom Drain periods']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Edit ${name}` })).toBeInTheDocument();
    }
    expect(screen.getByText('9 of 11 columns · Sorted by Date, newest first')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reset/ })).not.toBeInTheDocument();
  });

  it('previews each change and saves it from the Settings bar', async () => {
    const view = render(section());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Trip History' }));
    expect(previewHeaders()).not.toContain('Top Speed');

    fireEvent.click(screen.getByRole('switch', { name: 'Show Top Speed' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Show Date' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Destination up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Destination up' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Default sort column' }), { target: { value: 'distance_mi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lowest first' }));

    expect(columnRows().slice(0, 3)).toEqual(['end', 'started_at', 'start']);
    expect(previewHeaders()[0]).toBe('Destination');
    expect(previewHeaders()).toContain('Top Speed');
    expect(previewHeaders()).not.toContain('Date');
    expect(within(screen.getByRole('table')).getAllByRole('row')[1]).toHaveTextContent('Grocery store');
    expect(screen.getByText('Unsaved')).toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const { tableId, layout } = mocks.save.mock.calls[0]![0];
    expect(tableId).toBe('trips');
    expect(layout.sort).toEqual({ column_id: 'distance_mi', desc: false });
    expect(layout.columns.slice(0, 2)).toEqual([{ id: 'end', visible: true }, { id: 'started_at', visible: false }]);

    // A fresh page load shows the saved layout.
    view.unmount();
    render(section());
    expect(screen.getByText('Customized')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Trip History' }));
    expect(previewHeaders()[0]).toBe('Destination');
  });

  it('reorders by picking a column up by its grip, and keeps the arrow buttons', () => {
    render(section());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Charging Sessions' }));
    expect(screen.getByRole('button', { name: 'Move Cost up' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reorder Cost' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder Cost' }), { key: 'Home' });
    expect(columnRows()[0]).toBe('started_at');
    fireEvent.click(screen.getByRole('button', { name: 'Reorder Cost' }));
    expect(columnRows().slice(0, 2)).toEqual(['cost_usd', 'started_at']);
    expect(previewHeaders()[0]).toBe('Cost');
  });

  it('keeps one column on and says when the table will scroll', () => {
    render(section());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Trip History' }));
    expect(screen.queryByText(/scrolls sideways/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Show Average Speed' }));
    expect(screen.getByText(/scrolls sideways/)).toBeInTheDocument();
    expect(screen.getByRole('table').style.minWidth).toBe('70.75rem');

    for (const control of screen.getAllByRole('switch')) if (control.getAttribute('aria-checked') === 'true') fireEvent.click(control);
    const on = screen.getAllByRole('switch').filter((control) => control.getAttribute('aria-checked') === 'true');
    expect(on).toHaveLength(1);
    expect(on[0]).toBeDisabled();
  });

  it('resets a customized table to the app default after confirming', async () => {
    mocks.layouts = { trips: { columns: [{ id: 'distance_mi', visible: true }], sort: { column_id: 'distance_mi', desc: true } } };
    const view = render(section());
    fireEvent.click(screen.getByRole('button', { name: 'Reset Trip History to app default' }));
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ tableId: 'trips', layout: null }));
    view.rerender(section());
    expect(await screen.findByText('9 of 11 columns · Sorted by Date, newest first')).toBeInTheDocument();
  });

  it('keeps edits and explains when saving fails', async () => {
    mocks.save.mockRejectedValue(new Error('offline'));
    render(section());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Trip History' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Show Top Speed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Trip History could not be saved. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Show Top Speed' })).toHaveAttribute('aria-checked', 'true');
  });
});
