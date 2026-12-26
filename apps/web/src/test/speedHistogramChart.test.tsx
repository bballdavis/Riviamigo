import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpeedHistogramChart, speedHistogramLabels, speedHistogramTimeTicks } from '../../../../packages/ui/src/charts/SpeedHistogramChart';

const labels = Array.from({ length: 16 }, (_, index) => `${index * 5}-${index * 5 + 5}`);
const bins = labels.map((label, index) => ({
  label, min: index * 5, max: index * 5 + 5, count: 1, duration_seconds: 20 + index * 10, sample_elapsed_s: index,
}));

describe('speedHistogramTimeTicks', () => {
  it.each([
    [0, [0, 1]],
    [48, [0, 10, 20, 30, 40, 50]],
    [170, [0, 60, 120, 180]],
    [1_000, [0, 300, 600, 900, 1_200]],
    [9_000, [0, 1_800, 3_600, 5_400, 7_200, 9_000]],
    [1_000_000, [0, 259_200, 518_400, 777_600, 1_036_800]],
  ])('counts %i s in round steps', (seconds, expected) => {
    expect(speedHistogramTimeTicks(seconds)).toEqual(expected);
  });
});

describe('speedHistogramLabels', () => {
  it('keeps every label on a wide chart, and before the chart is measured', () => {
    expect(speedHistogramLabels(labels, 620)).toBeNull();
    expect(speedHistogramLabels(labels, 0)).toBeNull();
  });

  // The chart is about 70 px narrower than the phone.
  it.each([320, 250])('shows fewer labels, with room between them, at %i px', (width) => {
    const shown = speedHistogramLabels(labels, width)!;
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.length).toBeLessThan(labels.length / 2);
    const indices = shown.map((label) => labels.indexOf(label));
    expect(new Set(indices.slice(1).map((place, index) => place - indices[index]!)).size).toBe(1);
    const slot = (width - 56 - 32) / labels.length;
    const places = shown.map((label) => labels.indexOf(label) * slot);
    places.slice(1).forEach((place, index) => expect(place - places[index]!).toBeGreaterThanOrEqual(40));
  });
});

describe('SpeedHistogramChart', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([[700, 16], [250, 4]])('draws its axes at %i px', (width, count) => {
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => callback([{ contentRect: { width, height: 280 } } as ResizeObserverEntry], this as never));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const { container } = render(<SpeedHistogramChart bins={bins} />);
    act(() => observers.forEach((notify) => notify()));

    const ticks = (axis: string) => [...container.querySelectorAll(`.recharts-${axis}Axis-tick-labels .recharts-cartesian-axis-tick-value`)]
      .map((node) => node.textContent);
    expect(ticks('x')).toHaveLength(count);
    expect(ticks('y')).toEqual(['0s', '1m', '2m', '3m']);
  });
});
