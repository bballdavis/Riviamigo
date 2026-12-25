import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HealthStatusTile } from '../features/health/HealthStatusTile';

const explanation = {
  meaning: 'Tire pressure compared with your 48 psi target.',
  reasons: ['All four tires are below the 48 psi target (43 psi).'],
  isNormal: false,
  facts: [{ label: 'Target', value: '48 psi' }],
  actions: ['Inflate to the pressure on the driver door placard.'],
  updatedAt: null,
};

function renderTile() {
  return render(
    <div>
      <HealthStatusTile
        label="Tires"
        kind="tires"
        state={{ label: 'Check', variant: 'warning' }}
        explanation={explanation}
      />
      <div id="health-tire-pressure" tabIndex={-1}>
        Tire Pressure
      </div>
    </div>
  );
}

describe('HealthStatusTile', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps its accessible name and explains the state on hover and focus', () => {
    renderTile();
    const tile = screen.getByRole('button', { name: 'Tires: Check' });
    fireEvent.pointerEnter(tile, { pointerType: 'mouse' });
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('Tire pressure compared with your 48 psi target.');
    expect(tooltip).toHaveTextContent('All four tires are below the 48 psi target (43 psi).');
    // With a mouse the line is plain text: the popup can't be reached, so nothing in it looks clickable (#227).
    expect(tooltip).toHaveTextContent('Click to open Tire Pressure');
    expect(within(tooltip).queryByRole('button')).not.toBeInTheDocument();
    expect(tooltip).not.toHaveTextContent('Tap again');
    fireEvent.pointerLeave(tile, { pointerType: 'mouse' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    act(() => tile.focus());
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
  });

  it('scrolls to the details card and moves focus there on click', () => {
    renderTile();
    fireEvent.click(screen.getByRole('button', { name: 'Tires: Check' }));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(document.getElementById('health-tire-pressure')).toHaveFocus();
  });

  it('jumps instead of gliding under reduced motion', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    renderTile();
    fireEvent.click(screen.getByRole('button', { name: 'Tires: Check' }));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
  });

  it('shows the explanation on the first touch tap and goes to the card on the second', () => {
    renderTile();
    const tile = screen.getByRole('button', { name: 'Tires: Check' });
    fireEvent.pointerDown(tile, { pointerType: 'touch' });
    fireEvent.click(tile, { detail: 1 });
    const popup = screen.getByRole('dialog', { name: 'Tire pressure' });
    expect(within(popup).getByRole('button', { name: 'Tap again to open Tire Pressure' })).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();

    fireEvent.pointerDown(tile, { pointerType: 'touch' });
    fireEvent.click(tile, { detail: 1 });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('starts over when the touch user taps elsewhere', () => {
    renderTile();
    const tile = screen.getByRole('button', { name: 'Tires: Check' });
    fireEvent.pointerDown(tile, { pointerType: 'touch' });
    fireEvent.click(tile, { detail: 1 });
    act(() => {
      fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    });
    fireEvent.pointerDown(tile, { pointerType: 'touch' });
    fireEvent.click(tile, { detail: 1 });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('activates with the keyboard in one press', () => {
    renderTile();
    const tile = screen.getByRole('button', { name: 'Tires: Check' });
    fireEvent.pointerDown(tile, { pointerType: 'touch' });
    fireEvent.click(tile, { detail: 0 });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
