import React from 'react';
import { Badge, DoorIcon, FrunkIcon, InfoMark, InfoPopup, InfoPopupTrigger, LiftgateIcon, WindowIcon } from '@riviamigo/ui/primitives';
import { HealthInfoCard } from './HealthInfoCard';
import type { ClosureCardModel, ClosurePart } from './healthClosures';

/** One opening of the vehicle. A door carries a badge for itself and one for its window. */
export function ClosureCard({ closure }: { closure: ClosureCardModel }) {
  const { label, main, glass, updated, info } = closure;
  const heading = (
    <span className="block min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <span className="inline-flex shrink-0 text-fg-tertiary" data-testid={`closure-icon-${closure.field}`} data-closure-kind={closure.kind} aria-hidden="true">
          <ClosureGlyph closure={closure} />
        </span>
        <span className="min-w-0 truncate text-sm text-fg-secondary">{label}</span>
        <InfoMark decorative />
      </span>
      {updated ? <span className="mt-1 block text-[11px] leading-4 text-fg-tertiary">{updated}</span> : null}
    </span>
  );
  return (
    <InfoPopup label={label} content={<HealthInfoCard info={info} />} className="@container grid min-w-0">
      <InfoPopupTrigger
        aria-label={[label, ...(glass ? [partText(main), partText(glass)] : [main.label])].join(', ')}
        data-testid={`closure-card-${closure.id}`}
        className={`flex min-h-11 w-full min-w-0 gap-x-3 gap-y-2 rounded-lg border border-border bg-bg-elevated/55 px-3 py-2 text-left transition-colors hover:border-border-strong hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${glass ? 'flex-col justify-center' : 'items-center justify-between'}`}
      >
        {heading}
        {glass ? (
          <span className="flex min-w-0 gap-1.5" data-testid="closure-parts">
            <PartBadge part={main} icon={closure.kind === 'door' ? <ClosureGlyph closure={closure} /> : null} />
            <PartBadge part={glass} icon={<WindowIcon open={glass.closed === false} className="h-3.5 w-3.5" />} />
          </span>
        ) : (
          <Badge variant={main.variant} className="shrink-0">{main.label}</Badge>
        )}
      </InfoPopupTrigger>
    </InfoPopup>
  );
}

const PART_NAME: Record<ClosurePart['kind'], string> = { door: 'Door', window: 'Window', lid: 'Gate', glass: 'Glass' };

function partText({ kind, label }: ClosurePart) {
  // "Door closed", and "Window: no data" where there is no state to run on with.
  return `${PART_NAME[kind]}${label === 'No data' ? ':' : ''} ${label.toLowerCase()}`;
}

/** The door and its window always share a row: a narrow card gives up the icons so the words keep their size. */
function PartBadge({ part, icon }: { part: ClosurePart; icon: React.ReactNode }) {
  return (
    <Badge variant={part.variant} size="sm" className="min-w-0 gap-1.5 @max-[17rem]:px-1">
      {icon ? <span aria-hidden="true" className="inline-flex shrink-0 @max-[17rem]:hidden [&_svg]:h-3.5 [&_svg]:w-3.5">{icon}</span> : null}
      <span className="truncate">{partText(part)}</span>
    </Badge>
  );
}

function ClosureGlyph({ closure }: { closure: ClosureCardModel }) {
  const className = 'h-4 w-4 shrink-0';
  if (closure.kind === 'door') return <DoorIcon className={className} right={closure.id.endsWith('right')} />;
  return closure.id === 'frunk' ? <FrunkIcon className={className} /> : <LiftgateIcon className={className} />;
}
