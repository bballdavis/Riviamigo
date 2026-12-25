import React, { useState } from 'react';
import { ArrowRight, ChevronDown, Clock3, Cpu, Download, ExternalLink, Hourglass } from 'lucide-react';
import { formatAppDate, formatAppDateTime } from '@riviamigo/ui/lib/dateTime';
import { cn } from '@riviamigo/ui/lib/utils';
import { Badge, Card, CardContent, CardHeader, CardTitle, InfoTip, Skeleton } from '@riviamigo/ui/primitives';
import type { HealthTileVariant } from './healthTypes';
import { SoftwareProgressBar } from './SoftwareProgressBar';
import type { SoftwareHistoryItem, SoftwareSummary } from './softwareSummary';

/** Builds shown before "Show all". */
export const SOFTWARE_HISTORY_PREVIEW = 4;

export function SoftwareCard({
  id,
  className,
  summary,
  releaseNotesUrl,
  isLoading,
}: {
  id?: string;
  className?: string;
  summary: SoftwareSummary;
  releaseNotesUrl: string | null | undefined;
  isLoading: boolean;
}) {
  return (
    <Card id={id} tabIndex={id ? -1 : undefined} className={className} data-testid="software-card">
      <CardHeader>
        <CardTitle>Software</CardTitle>
        {isLoading ? null : (
          <Badge variant={summary.state.variant} dot className="max-w-full truncate">
            {summary.state.label}
          </Badge>
        )}
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="grid gap-3 lg:grid-cols-2">
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-5">
            <div className="grid content-start gap-3">
              {/* With nothing waiting, the badge says "Up to date"; an empty update
                  block would only repeat it, so the installed block carries the
                  last install result and the release notes instead. */}
              {hasUpdate(summary) ? (
                <>
                  <InstalledPanel summary={summary} releaseNotesUrl={null} />
                  <UpdatePanel summary={summary} releaseNotesUrl={releaseNotesUrl} />
                </>
              ) : (
                <InstalledPanel summary={summary} releaseNotesUrl={releaseNotesUrl} showLastInstall />
              )}
            </div>
            <SoftwareHistory items={summary.history} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** An update is waiting or under way, so the card gets an update block. */
function hasUpdate(summary: SoftwareSummary) {
  return Boolean(summary.update || summary.pending || summary.progress);
}

const DETAIL_TONE: Record<HealthTileVariant, string> = {
  success: 'text-status-positive',
  danger: 'text-status-danger',
  warning: 'text-status-warning',
  info: 'text-status-info',
  accent: 'text-accent',
  default: 'text-fg-secondary',
};

/** One compact line of facts, wrapping on narrow screens. */
function DetailLine({ details }: { details: Array<{ key: string; icon?: React.ReactNode; text: React.ReactNode; tone?: HealthTileVariant | undefined }> }) {
  if (details.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid="software-details">
      {details.map((detail) => (
        <li
          key={detail.key}
          className={cn('inline-flex items-center gap-1 [&_svg]:h-3 [&_svg]:w-3 [&_svg]:shrink-0', detail.tone ? DETAIL_TONE[detail.tone] : undefined)}
        >
          {detail.icon ? <span aria-hidden className="inline-flex text-fg-tertiary">{detail.icon}</span> : null}
          {detail.text}
        </li>
      ))}
    </ul>
  );
}

function ReleaseNotesLink({ href }: { href: string }) {
  return (
    <a
      className="inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      Release notes
      <ExternalLink aria-hidden className="h-3 w-3" />
    </a>
  );
}

function lastInstallDetail(summary: SoftwareSummary) {
  if (!summary.lastInstall) return null;
  const tone = summary.lastInstall.variant === 'default' ? undefined : summary.lastInstall.variant;
  return { key: 'last-install', icon: <Download />, text: summary.lastInstall.label, tone };
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-wider text-fg-tertiary">{children}</p>;
}

function IconTile({ children, tone = 'accent' }: { children: React.ReactNode; tone?: 'accent' | 'info' | 'warning' | 'danger' | 'success' }) {
  const tones = {
    accent: 'border-border bg-bg-elevated text-accent',
    info: 'border-status-info/30 bg-status-info/10 text-status-info',
    warning: 'border-status-warning/30 bg-status-warning/10 text-status-warning',
    danger: 'border-status-danger/30 bg-status-danger/10 text-status-danger',
    success: 'border-status-positive/30 bg-status-positive/10 text-status-positive',
  } as const;
  return (
    <span
      aria-hidden
      className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border [&_svg]:h-4 [&_svg]:w-4', tones[tone])}
    >
      {children}
    </span>
  );
}

function HashChip({ hash }: { hash: string }) {
  return (
    <span
      title={`Build ${hash}`}
      className="inline-flex h-5 items-center rounded border border-border bg-bg-elevated px-1.5 font-mono text-[11px] text-fg-tertiary"
    >
      <span className="sr-only">Build </span>
      {hash}
    </span>
  );
}

/** The exact times behind a version's dates. */
function SeenTip({ label, first, last }: { label: string; first: string; last: string | null | undefined }) {
  return (
    <InfoTip
      label={label}
      size="inline"
      surfaceClassName="w-64"
      content={
        <span className="grid gap-1 leading-[1.125rem] text-fg-secondary">
          <span>First seen {formatAppDateTime(first)}{last ? `, last seen ${formatAppDateTime(last)}` : ''}.</span>
          <span className="text-fg-tertiary">When Riviamigo saw this version, which can be later than the install.</span>
        </span>
      }
    />
  );
}

function InstalledPanel({
  summary,
  releaseNotesUrl,
  showLastInstall = false,
}: {
  summary: SoftwareSummary;
  releaseNotesUrl: string | null | undefined;
  showLastInstall?: boolean;
}) {
  const current = summary.history.find((item) => item.current);
  const lastInstall = showLastInstall ? lastInstallDetail(summary) : null;
  const footer = [
    ...(lastInstall ? [lastInstall] : []),
    ...(releaseNotesUrl ? [{ key: 'notes', text: <ReleaseNotesLink href={releaseNotesUrl} /> }] : []),
  ];
  return (
    <section aria-label="Installed software" className="rounded-xl border border-accent/30 bg-accent-muted/40 p-3">
      <div className="flex items-start gap-3">
        <IconTile>
          <Cpu />
        </IconTile>
        <div className="min-w-0 flex-1">
          <SectionLabel>Installed</SectionLabel>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-base leading-6 text-fg">{summary.currentVersion}</span>
            {summary.currentShortHash ? <HashChip hash={summary.currentShortHash} /> : null}
          </p>
          {summary.currentSince ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
              <span>
                Seen since {formatAppDate(summary.currentSince)}
                {current?.duration ? <span className="text-fg-tertiary"> · {current.duration}</span> : null}
              </span>
              <SeenTip label={`About when ${summary.currentVersion} was first seen`} first={summary.currentSince} last={null} />
            </div>
          ) : null}
          {footer.length > 0 ? (
            <div className="mt-2">
              <DetailLine details={footer} />
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function UpdatePanel({ summary, releaseNotesUrl }: { summary: SoftwareSummary; releaseNotesUrl: string | null | undefined }) {
  const { update, stage, progress, pending } = summary;
  const tone =
    stage && (stage.variant === 'danger' || stage.variant === 'warning')
      ? stage.variant
      : pending
        ? 'info'
        : 'success';
  // Under the bar, one compact line: when it starts, how long it takes, how the last one went.
  const details: Array<{ key: string; icon?: React.ReactNode; text: React.ReactNode; tone?: HealthTileVariant | undefined }> = [];
  if (summary.countdown) details.push({ key: 'countdown', icon: <Hourglass />, text: `Starts in ${summary.countdown}`, tone: 'info' });
  if (summary.scheduledAt) details.push({ key: 'scheduled', icon: <Clock3 />, text: `Scheduled for ${summary.scheduledAt}` });
  if (summary.installDuration) details.push({ key: 'duration', icon: <Hourglass />, text: `Install takes about ${summary.installDuration}` });
  const lastInstall = lastInstallDetail(summary);
  if (lastInstall) details.push(lastInstall);
  if (releaseNotesUrl) details.push({ key: 'notes', text: <ReleaseNotesLink href={releaseNotesUrl} /> });

  return (
    <section
      aria-label="Software update"
      data-testid="software-update"
      className={cn(
        'grid gap-3 rounded-xl border p-3',
        pending ? 'border-status-info/30 bg-status-info/5' : 'border-border bg-bg-elevated/45',
      )}
    >
      <div className="flex items-start gap-3">
        <IconTile tone={tone}>
          <Download />
        </IconTile>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <SectionLabel>Update</SectionLabel>
            {/* While a bar shows the stage and percent, the badge would only repeat it. */}
            {stage && pending && !progress ? (
              <Badge variant={stage.variant === 'default' ? 'info' : stage.variant} size="sm">
                {stage.label}
              </Badge>
            ) : null}
          </div>
          {update ? (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-base leading-6 text-fg">{update.version}</span>
              {update.gitHash ? <HashChip hash={update.gitHash.slice(0, 7)} /> : null}
              {summary.intent ? (
                <Badge variant="default" size="sm">
                  {summary.intent}
                </Badge>
              ) : null}
            </p>
          ) : (
            <p className="mt-1 text-sm text-fg">
              {stage ? stage.label : 'Update waiting'}
            </p>
          )}
          {update?.sameVersionRebuild ? (
            <p className="mt-1 text-xs text-fg-secondary">A new build of the installed version.</p>
          ) : null}
        </div>
      </div>

      {progress ? (
        <SoftwareProgressBar
          label={progress.kind === 'download' ? 'Downloading' : 'Installing'}
          percent={progress.percent}
        />
      ) : null}

      <DetailLine details={details} />

      {summary.blockers ? (
        <p className="flex items-start gap-2 rounded-lg border border-status-warning/30 bg-status-warning/10 px-2.5 py-2 text-xs text-fg-secondary">
          <Clock3 aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-status-warning" />
          <span>{summary.blockers}</span>
        </p>
      ) : null}

    </section>
  );
}

function SoftwareHistory({ items }: { items: SoftwareHistoryItem[] }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = items.length > SOFTWARE_HISTORY_PREVIEW;
  const shown = expanded || !collapsible ? items : items.slice(0, SOFTWARE_HISTORY_PREVIEW);
  const listId = 'software-history-list';

  return (
    <section aria-label="Software history" data-testid="software-history" className="grid content-start gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <SectionLabel>History</SectionLabel>
        {items.length > 0 ? (
          <span className="text-xs text-fg-tertiary">
            {items.length} {items.length === 1 ? 'build' : 'builds'}
          </span>
        ) : null}
      </div>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-sm text-fg-tertiary">
          No software version history yet.
        </p>
      ) : (
        <>
          <ol id={listId} className="relative grid gap-1">
            {shown.map((item, index) => (
              <HistoryRow key={`${item.version}-${item.git_hash ?? ''}-${item.installed_at}`} item={item} last={index === shown.length - 1} />
            ))}
          </ol>
          {collapsible ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
              className="inline-flex min-h-9 items-center gap-1 justify-self-start rounded-md px-1 text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {expanded ? 'Show fewer' : `Show all ${items.length} builds`}
              <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')} />
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function HistoryRow({ item, last }: { item: SoftwareHistoryItem; last: boolean }) {
  return (
    <li className="relative grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 pb-2" data-testid="software-history-entry">
      {/* The rail joins each dot to the next. */}
      {!last ? <span aria-hidden className="absolute left-[0.4375rem] top-4 h-[calc(100%-0.75rem)] w-px bg-border" /> : null}
      <span
        aria-hidden
        className={cn(
          'relative mt-1.5 h-2.5 w-2.5 justify-self-center rounded-full border',
          item.current ? 'border-accent bg-accent' : 'border-border-strong bg-bg-elevated',
        )}
      />
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-sm text-fg">{item.version}</span>
          {item.shortHash ? <HashChip hash={item.shortHash} /> : null}
          {item.current ? (
            <Badge variant="accent" size="sm">
              Current
            </Badge>
          ) : null}
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-fg-secondary">
          <span>{formatAppDate(item.installed_at)}</span>
          <ArrowRight aria-hidden className="h-3 w-3 text-fg-tertiary" />
          <span className="sr-only">to</span>
          {item.observed_until ? (
            <span>{formatAppDate(item.observed_until)}</span>
          ) : (
            <span>now</span>
          )}
          {item.duration ? <span className="text-fg-tertiary">· {item.duration}</span> : null}
          <SeenTip label={`About when ${item.version} was seen`} first={item.installed_at} last={item.observed_until} />
        </div>
      </div>
    </li>
  );
}
