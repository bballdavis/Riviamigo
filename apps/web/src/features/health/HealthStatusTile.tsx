import React from 'react';
import {
  BatteryWarning,
  Cable,
  CheckCircle2,
  Gauge,
  Link2Off,
  LockKeyhole,
  Radio,
  TriangleAlert,
} from 'lucide-react';
import { InfoMark, InfoPopup, InfoPopupTrigger } from '@riviamigo/ui/primitives';
import { HealthInfoCard, healthToneText } from './HealthInfoCard';
import {
  formatUpdated,
  HEALTH_TILE_TARGETS,
  type HealthTileExplanation,
  type HealthTileKind,
  type HealthTileState,
} from './healthTileReasons';

/**
 * Scrolls to a Health card and moves focus to it, so a keyboard or screen
 * reader user lands where a pointer user does. Reduced motion jumps instead of
 * gliding. Returns false when the card is not on the page.
 */
export function goToHealthCard(id: string): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  const reduceMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  return true;
}

/**
 * One status tile under the vehicle. It follows the shared popup rules, and
 * selecting it goes to its details card. Unlike other linked cards, on touch
 * its first tap shows the explanation and a second one goes to the card.
 */
export function HealthStatusTile({
  label,
  kind,
  state,
  explanation,
}: {
  label: string;
  kind: HealthTileKind;
  state: HealthTileState;
  explanation: HealthTileExplanation;
}) {
  const target = HEALTH_TILE_TARGETS[kind];
  return (
    <InfoPopup
      label={TILE_TITLES[kind]}
      className="grid min-w-0"
      content={(
        <HealthInfoCard
          info={{
            title: TILE_TITLES[kind],
            icon: getHeroLeadingIcon(kind),
            state,
            meaning: explanation.meaning,
            facts: explanation.facts,
            reasons: explanation.reasons,
            actions: explanation.actions,
            notes: explanation.notes,
            updated: formatUpdated(explanation.updatedAt),
          }}
        />
      )}
      link={{
        action: `open ${target.label}`,
        openLabel: `Tap again to open ${target.label}`,
        onActivate: () => goToHealthCard(target.id),
        explainFirst: true,
      }}
    >
      <InfoPopupTrigger
        aria-label={`${label}: ${state.label}`}
        data-testid={`health-tile-${kind}`}
        className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-border bg-bg-glass px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-bg-elevated/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="text-fg-tertiary">{getHeroLeadingIcon(kind)}</span>
          <span className="truncate text-[13px] font-semibold uppercase tracking-wider text-fg-tertiary">
            {label}
          </span>
          <InfoMark decorative />
        </span>
        <span className={`inline-flex shrink-0 items-center gap-1.5 ${healthToneText(state.variant)}`}>
          <span className="text-xs font-semibold" aria-hidden="true">
            {state.label}
          </span>
          {getHeroStateIcon(kind, state)}
        </span>
      </InfoPopupTrigger>
    </InfoPopup>
  );
}

const TILE_TITLES: Record<HealthTileKind, string> = {
  collector: 'Collector',
  battery: '12V battery',
  thermal: 'HV battery thermal',
  tires: 'Tire pressure',
};

function getHeroStateIcon(kind: HealthTileKind, state: HealthTileState) {
  const flagged = state.variant === 'danger' || state.variant === 'warning';
  if (kind === 'collector') {
    if (state.variant === 'success') return <Cable className="h-5 w-5 text-status-positive" />;
    if (state.variant === 'danger') return <Link2Off className="h-5 w-5 text-status-danger" />;
    return <Radio className="h-5 w-5" />;
  }
  if (kind === 'battery') {
    if (state.variant === 'success') return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
    if (flagged) return <BatteryWarning className="h-5 w-5 text-status-warning" />;
    return <BatteryWarning className="h-5 w-5" />;
  }
  if (kind === 'thermal') {
    if (state.variant === 'success') return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
    if (flagged) return <TriangleAlert className="h-5 w-5 text-status-warning" />;
    return <Gauge className="h-5 w-5" />;
  }
  if (state.variant === 'success') return <CheckCircle2 className="h-5 w-5 text-status-positive" />;
  if (flagged) return <TriangleAlert className="h-5 w-5 text-status-warning" />;
  return <CheckCircle2 className="h-5 w-5" />;
}

function getHeroLeadingIcon(kind: HealthTileKind) {
  if (kind === 'collector') return <Radio className="h-5 w-5" />;
  if (kind === 'battery') return <BatteryWarning className="h-5 w-5" />;
  if (kind === 'thermal') return <Gauge className="h-5 w-5" />;
  return <LockKeyhole className="h-5 w-5" />;
}
