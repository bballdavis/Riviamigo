import * as React from 'react';
import { AssistantWave } from '../primitives/AssistantWave';
import { cn } from '../lib/utils';

export interface MapLoadingStateProps {
  /** Shown under the wave and read out by screen readers. */
  label?: string | undefined;
  /** A smaller wave and label for short maps, such as the Overview card. */
  compact?: boolean | undefined;
  /**
   * Waits 250ms before fading in, so quick loads never flash it. Turn it off
   * when the caller has already waited. Only the first value counts, so a
   * state carried from one load into the next does not fade in again.
   */
  delayed?: boolean | undefined;
  className?: string | undefined;
}

/**
 * The map loading state: the assistant wave runs edge to edge across the
 * dimmed map, with the label in the display font beneath it. It fills its
 * nearest positioned parent and lets clicks through to the map.
 */
export function MapLoadingState({ label = 'Loading map', compact = false, delayed = true, className }: MapLoadingStateProps) {
  const [fadeDelayed] = React.useState(delayed);
  return (
    <div
      data-testid="map-loading"
      className={cn(
        'pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-bg/55',
        fadeDelayed ? 'animate-assistant-wave-in' : 'animate-assistant-wave-in-now',
        className,
      )}
    >
      <AssistantWave
        label={label}
        size={compact ? 'sm' : 'md'}
        delayed={fadeDelayed}
        className={compact ? 'h-10' : 'h-16'}
      />
      {/* The wave's status already announces the label. */}
      <span
        aria-hidden="true"
        className={cn(
          'font-display font-semibold tracking-wide text-fg-secondary',
          compact ? 'mt-1.5 text-xs' : 'mt-3 text-sm',
        )}
      >
        {label}
      </span>
    </div>
  );
}
