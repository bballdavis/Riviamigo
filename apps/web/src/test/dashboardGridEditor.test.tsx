import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '../../../../packages/dashboards/src/widgets/sensor/SensorChipWidget';
import '../../../../packages/dashboards/src/widgets/table/TripStatWidget';
import { DashboardGrid } from '../../../../packages/dashboards/src/DashboardGrid';
import GridEditor from '../../../../packages/dashboards/src/GridEditor';
import { WidgetEditForm } from '../../../../packages/dashboards/src/editor/WidgetEditForm';
import type { DashboardConfig } from '@riviamigo/dashboards';

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useMetricCatalog: () => ({ data: [] }),
  };
});

vi.mock('../../../../packages/dashboards/src/WidgetHost', () => ({
  WidgetHost: ({ instance }: { instance: { id: string; definitionId: string } }) => (
    <div data-testid={`widget-host-${instance.id}`}>{instance.definitionId}</div>
  ),
}));

vi.mock('../../../../packages/dashboards/src/editor/IconPicker', () => ({
  IconPicker: () => null,
}));

const BASE_CTX = {
  vehicleId: 'vehicle-1',
  from: '2026-06-01T00:00:00Z',
  to: '2026-06-10T00:00:00Z',
};

const BASE_CONFIG: DashboardConfig = {
  schemaVersion: 2,
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'editor-test',
  name: 'Editor Test',
  isDefault: false,
  isLocked: false,
  ownerId: null,
  controls: { dateRange: true },
  widgets: [
    {
      id: '22222222-2222-2222-2222-222222222222',
      componentType: 'sensor',
      definitionId: 'total_miles',
      title: 'Miles',
      layout: { x: 0, y: 0, w: 3, h: 2 },
      options: {},
    },
    {
      id: '33333333-3333-3333-3333-333333333333',
      componentType: 'custom',
      definitionId: 'trips.stat',
      title: 'Trips',
      layout: { x: 3, y: 0, w: 3, h: 2 },
      options: {},
    },
  ],
};

function getEditorStyles() {
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .join('\n');
}

describe('GridEditor overlays', () => {
  it('keeps sensor color automatic by default and exposes all 16 theme accent overrides', () => {
    const onChange = vi.fn();

    render(
      <WidgetEditForm
        widget={BASE_CONFIG.widgets[0]!}
        onChange={onChange}
        onClose={() => undefined}
      />
    );

    expect(screen.getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Theme accent color' }));
    const accentOptions = screen.getAllByRole('option').filter((option) => !option.hasAttribute('disabled'));
    expect(accentOptions).toHaveLength(16);
    const accent03 = screen.getByRole('option', { name: /Accent 03 series-03/i });
    expect(accent03.querySelector('[style]')).toHaveAttribute('style', expect.stringContaining('--rm-series-03'));

    fireEvent.click(accent03);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ curveColor: 'series-03' }),
    }));
  });

  it('lets an explicit sensor accent return to the theme default', () => {
    const onChange = vi.fn();
    const widget = {
      ...BASE_CONFIG.widgets[0]!,
      options: { curveColor: 'series-03' },
    };

    render(
      <WidgetEditForm
        widget={widget}
        onChange={onChange}
        onClose={() => undefined}
      />
    );

    expect(screen.getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Theme accent color' }));
    expect(screen.getByRole('option', { name: /Accent 03 series-03/i })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('radio', { name: 'Automatic' }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ options: {} }));
  });

  it('writes sensor display-filter changes back through the widget options contract', () => {
    const onChange = vi.fn();
    const widget = {
      ...BASE_CONFIG.widgets[0]!,
      options: {
        chartType: 'line',
        timeFilter: '24h',
      },
    };

    render(
      <WidgetEditForm
        widget={widget}
        onChange={onChange}
        onClose={() => undefined}
      />
    );

    // Off, Curve, then the six time windows.
    const slider = screen.getByLabelText('Smoothing');
    expect(slider).toHaveAttribute('max', '7');
    expect(slider).toHaveValue('5');
    fireEvent.change(slider, { target: { value: '2' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ timeFilter: '15m', smoothness: 'gentle' }),
      })
    );

  });

  it('writes the off and curve smoothing levels as raw values with a straight or rounded line', () => {
    const onChange = vi.fn();
    const widget = {
      ...BASE_CONFIG.widgets[0]!,
      options: {
        chartType: 'line',
        timeFilter: '24h',
        smoothness: 'gentle',
      },
    };

    render(
      <WidgetEditForm
        widget={widget}
        onChange={onChange}
        onClose={() => undefined}
      />
    );

    expect(screen.queryByLabelText('Curve smoothness')).toBeNull();
    const smoothing = screen.getByLabelText('Smoothing');
    fireEvent.change(smoothing, { target: { value: '1' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ smoothness: 'gentle', timeFilter: 'raw' }),
    }));
    fireEvent.change(smoothing, { target: { value: '0' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ smoothness: 'straight', timeFilter: 'raw' }),
    }));
  });

  it('offers time bins instead of smoothing for bar sprites and persists a bin', () => {
    const onChange = vi.fn();
    const widget = {
      ...BASE_CONFIG.widgets[0]!,
      options: {
        chartType: 'bar',
        timeFilter: 'raw',
      },
    };

    render(
      <WidgetEditForm
        widget={widget}
        onChange={onChange}
        onClose={() => undefined}
      />
    );

    expect(screen.getByText(/adds the readings in each time bin into one bar/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Smoothing')).toBeNull();
    fireEvent.change(screen.getByLabelText('Time bins'), { target: { value: '4' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ timeFilter: '24h' }),
      })
    );
  });

  it('reports a gap the grid closes on opening as automatic, and a resize as an edit', async () => {
    const onConfigChange = vi.fn();
    const gapped = { ...BASE_CONFIG.widgets[0]!, layout: { x: 0, y: 5, w: 3, h: 2 } };
    render(<GridEditor config={{ ...BASE_CONFIG, widgets: [gapped] }} ctx={BASE_CTX} onConfigChange={onConfigChange} />);
    expect(onConfigChange).toHaveBeenCalledTimes(1);
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ widgets: [expect.objectContaining({ layout: { x: 0, y: 0, w: 3, h: 2 } })] }),
      { automatic: true },
    );

    onConfigChange.mockClear();
    const grip = document.querySelector('.react-resizable-handle')!;
    fireEvent.mouseDown(grip, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 200, clientY: 200 });
    fireEvent.mouseMove(document, { clientX: 700, clientY: 300 });
    fireEvent.mouseUp(document, { clientX: 700, clientY: 300 });
    await waitFor(() => expect(onConfigChange).toHaveBeenCalled());
    expect(onConfigChange.mock.calls.every(([, change]) => change === undefined)).toBe(true);
  });

  it('keeps edit-only overlays out of the view grid chrome', () => {
    render(<DashboardGrid widgets={BASE_CONFIG.widgets} ctx={BASE_CTX} />);

    expect(screen.getByTestId('widget-host-22222222-2222-2222-2222-222222222222')).toBeInTheDocument();
    expect(screen.queryByTestId('widget-overlay-left-22222222-2222-2222-2222-222222222222')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit widget settings' })).toBeNull();
  });

  it('renders shared edit chrome for resizable and fixed widgets, while only resizable widgets have usable resize handles', () => {
    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    const resizableLeft = screen.getByTestId('widget-overlay-left-22222222-2222-2222-2222-222222222222');
    const resizableRight = screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222');
    const fixedLeft = screen.getByTestId('widget-overlay-left-33333333-3333-3333-3333-333333333333');
    const fixedRight = screen.getByTestId('widget-overlay-right-33333333-3333-3333-3333-333333333333');

    expect(within(resizableLeft).getByRole('button', { name: 'Drag to move' })).toBeInTheDocument();
    expect(within(resizableRight).getByRole('button', { name: 'Edit widget settings' })).toBeInTheDocument();
    expect(within(fixedLeft).getByRole('button', { name: 'Drag to move' })).toBeInTheDocument();
    expect(within(fixedLeft).getByLabelText('Fixed-size widget')).toBeInTheDocument();
    expect(within(fixedRight).getByRole('button', { name: 'Edit widget settings' })).toBeInTheDocument();
    expect(resizableLeft.className).toContain('rgl-widget-control');
    expect(resizableRight.className).toContain('rgl-widget-control');
    expect(fixedLeft.className).toContain('rgl-widget-control');
    expect(fixedRight.className).toContain('rgl-widget-control');
    expect(resizableRight).toHaveAttribute('data-widget-edit-control', 'true');
    expect(resizableRight).toHaveAttribute('data-widget-resizable', 'true');
    expect(fixedRight).toHaveAttribute('data-widget-resizable', 'false');

    const resizableCard = screen.getByTestId('widget-host-22222222-2222-2222-2222-222222222222').closest('[data-fixed-size="false"]');
    const fixedCard = screen.getByTestId('widget-host-33333333-3333-3333-3333-333333333333').closest('[data-fixed-size="true"]');
    const resizableGridItem = screen.getByTestId('widget-host-22222222-2222-2222-2222-222222222222').closest('.react-grid-item');
    const fixedGridItem = screen.getByTestId('widget-host-33333333-3333-3333-3333-333333333333').closest('.react-grid-item');

    expect(resizableCard).not.toBeNull();
    expect(fixedCard).not.toBeNull();
    expect(resizableGridItem?.querySelector('.react-resizable-handle')).not.toBeNull();
    expect(fixedGridItem?.querySelector('.react-resizable-handle')).toBeNull();
    expect(fixedGridItem?.className).toContain('react-resizable-hide');
    expect(getEditorStyles()).toContain('.rgl-editor .react-grid-item.react-resizable-hide .react-resizable-handle');
  });

  it('keeps managed composition movable but removes content editing controls', () => {
    const managedWidget = {
      ...BASE_CONFIG.widgets[0]!,
      id: '44444444-4444-4444-4444-444444444444',
      componentType: 'chart' as const,
      definitionId: 'catalog',
      managed: true,
      managedKey: 'trips.tire-pressure-timeline',
      layout: { x: 0, y: 2, w: 12, h: 7 },
    };

    render(
      <GridEditor
        config={{ ...BASE_CONFIG, widgets: [managedWidget] }}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    expect(screen.getByTestId('widget-overlay-left-44444444-4444-4444-4444-444444444444'))
      .toHaveTextContent('');
    expect(screen.getByRole('button', { name: 'Drag to move' })).toBeInTheDocument();
    expect(screen.queryByTestId('widget-overlay-right-44444444-4444-4444-4444-444444444444')).toBeNull();
  });

  it('keeps edit controls actionable in edit mode and uses interaction states only for emphasis', () => {
    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    const styles = getEditorStyles();
    expect(styles).toContain('.rgl-editor .rgl-widget-control');
    expect(styles).toContain('position: absolute');
    expect(styles).toContain('top: 0.5rem');
    expect(styles).toContain('z-index: 200');
    expect(styles).toContain('.rgl-editor [data-widget-move-control="true"]');
    expect(styles).toContain('left: 0.5rem');
    expect(styles).toContain('.rgl-editor [data-widget-edit-control="true"]');
    expect(styles).toContain('right: 0.5rem');
    expect(styles).toContain('opacity: 0.72');
    expect(styles).toContain('pointer-events: auto');
    expect(styles).not.toMatch(/\.rgl-widget-control\s*\{[^}]*opacity:\s*0;/s);
    expect(styles).not.toMatch(/\.rgl-widget-control\s*\{[^}]*pointer-events:\s*none;/s);
    expect(styles).toContain('.rgl-editor .react-grid-item:hover .rgl-widget-control');
    expect(styles).toContain('.rgl-editor .react-grid-item:focus-within .rgl-widget-control');
    expect(styles).toContain('.rgl-editor .react-grid-item.resizing .rgl-widget-control');
    expect(styles).toContain('.rgl-editor .react-grid-item.react-draggable-dragging .rgl-widget-control');
    expect(styles).toContain('.rgl-editor .rgl-card[data-editing="true"] .rgl-widget-control');
    expect(styles).toContain('@media (hover: none), (pointer: coarse)');
  });

  it('renders each overlay icon as a single chip, not nested inside a second bordered box', () => {
    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    const nestedChrome = /(^|\s)(border|bg-|p-\d|shadow|backdrop-blur|rounded)/;
    const overlays = [
      screen.getByTestId('widget-overlay-left-22222222-2222-2222-2222-222222222222'),
      screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222'),
      screen.getByTestId('widget-overlay-left-33333333-3333-3333-3333-333333333333'),
      screen.getByTestId('widget-overlay-right-33333333-3333-3333-3333-333333333333'),
    ];
    for (const overlay of overlays) {
      // The wrapper only positions; the icon controls own the border/background.
      expect(overlay.className).not.toMatch(nestedChrome);
      const actions = overlay.querySelectorAll('.rgl-action');
      expect(actions.length).toBeGreaterThan(0);
      actions.forEach((action) => expect(action.parentElement).toBe(overlay));
    }
  });

  it('keeps move and edit overlays visible while the widget editor drawer is open', () => {
    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    const leftOverlay = screen.getByTestId('widget-overlay-left-22222222-2222-2222-2222-222222222222');
    const rightOverlay = screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222');

    expect(leftOverlay.className).toContain('rgl-widget-control');
    expect(rightOverlay.className).toContain('rgl-widget-control');

    fireEvent.click(within(rightOverlay).getByRole('button', { name: 'Edit widget settings' }));

    const selectedCard = screen.getByTestId('widget-host-22222222-2222-2222-2222-222222222222').closest('[data-editing="true"]');
    expect(selectedCard).not.toBeNull();
    expect(leftOverlay.className).toContain('rgl-widget-control');
    expect(rightOverlay.className).toContain('rgl-widget-control');
    expect(screen.getByRole('button', { name: 'Remove component' })).toBeInTheDocument();
  });

  it('keeps overlay actions keyboard-focusable through the focus-within visibility rule', () => {
    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
      />
    );

    const rightOverlay = screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222');
    const editButton = within(rightOverlay).getByRole('button', { name: 'Edit widget settings' });

    editButton.focus();

    expect(document.activeElement).toBe(editButton);
    expect(getEditorStyles()).toContain('.rgl-editor .react-grid-item:focus-within .rgl-widget-control');
  });

  it('confirms widget deletion from the drawer before removing the widget', () => {
    function Harness() {
      const [config, setConfig] = React.useState(BASE_CONFIG);
      return <GridEditor config={config} ctx={BASE_CTX} onConfigChange={setConfig} />;
    }

    render(<Harness />);

    fireEvent.click(
      within(screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222'))
        .getByRole('button', { name: 'Edit widget settings' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    expect(screen.getByText('Delete this widget?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Delete this widget?')).toBeNull();
    expect(screen.getByTestId('widget-host-22222222-2222-2222-2222-222222222222')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Widget' }));

    expect(screen.queryByTestId('widget-host-22222222-2222-2222-2222-222222222222')).toBeNull();
    expect(screen.getByText('Edit Mode')).toBeInTheDocument();
  });

  it('keeps preview-hidden widgets in the draft when editing the visible state', () => {
    const onConfigChange = vi.fn();

    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={onConfigChange}
        visibleWidgetIds={[BASE_CONFIG.widgets[0]!.id]}
      />
    );

    expect(screen.queryByTestId('widget-host-33333333-3333-3333-3333-333333333333')).toBeNull();
    fireEvent.click(
      within(screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222'))
        .getByRole('button', { name: 'Edit widget settings' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Widget' }));

    const next = onConfigChange.mock.calls.at(-1)?.[0] as DashboardConfig;
    expect(next.widgets.map((widget) => widget.id)).toEqual([
      '33333333-3333-3333-3333-333333333333',
    ]);
  });

  it('authors visibility rules and switches preview so the selected widget stays visible', () => {
    const onConfigChange = vi.fn();
    const onVisibilityStateChange = vi.fn();

    render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={onConfigChange}
        visibleWidgetIds={BASE_CONFIG.widgets.map((widget) => widget.id)}
        visibilityState={{ 'vehicle-connection': 'unplugged' }}
        onVisibilityStateChange={onVisibilityStateChange}
      />
    );

    fireEvent.click(
      within(screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222'))
        .getByRole('button', { name: 'Edit widget settings' })
    );
    fireEvent.click(screen.getByLabelText('Widget visibility'));
    fireEvent.click(screen.getByText('Vehicle plugged in'));

    const next = onConfigChange.mock.calls.at(-1)?.[0] as DashboardConfig;
    expect(next.widgets[0]?.visibility).toEqual([
      { type: 'vehicle-connection', value: 'plugged' },
    ]);
    expect(onVisibilityStateChange).toHaveBeenCalledWith('vehicle-connection', 'plugged');
  });

  it('closes the widget form when a manual preview change hides its selection', () => {
    const { rerender } = render(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
        visibleWidgetIds={BASE_CONFIG.widgets.map((widget) => widget.id)}
      />
    );

    fireEvent.click(
      within(screen.getByTestId('widget-overlay-right-22222222-2222-2222-2222-222222222222'))
        .getByRole('button', { name: 'Edit widget settings' })
    );
    expect(screen.getByRole('button', { name: 'Widget visibility' })).toBeInTheDocument();

    rerender(
      <GridEditor
        config={BASE_CONFIG}
        ctx={BASE_CTX}
        onConfigChange={() => undefined}
        visibleWidgetIds={[BASE_CONFIG.widgets[1]!.id]}
      />
    );

    expect(screen.queryByRole('button', { name: 'Widget visibility' })).toBeNull();
  });
});
