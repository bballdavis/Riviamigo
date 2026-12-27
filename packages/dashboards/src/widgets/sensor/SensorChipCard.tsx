import React from 'react';
import { ChartLine, Table2 } from 'lucide-react';
import { cn } from '@riviamigo/ui/lib/utils';
import { Card, InfoCard, InfoMark, InfoPopup, InfoPopupTrigger, type InfoCardContent } from '@riviamigo/ui/primitives';
import {
  MiniSparkline,
  type CurveSmoothness,
  type MiniSparklineType,
  type MiniSparklineYDomain,
  type TimeFilterWindow,
} from '@riviamigo/ui/charts';
import { AppIcon } from '../../icons/AppIcon';
import { resolveIconId } from '../../editor/iconMigration';

type SpritePoint = { ts?: string; value: number | null | undefined };

export interface SensorChipSprite {
  data: SpritePoint[];
  type: MiniSparklineType;
  color: string;
  timeFilter?: TimeFilterWindow;
  smoothness?: CurveSmoothness;
  yDomain?: MiniSparklineYDomain;
}

export interface SensorChipCardProps {
  title: string;
  /** Shown instead of the title in the narrowest chips, where the title would be cut. The popup keeps the full one. */
  shortTitle?: string | undefined;
  labelSuffix?: string;
  /** Inline controls after the title and its "i", such as a scope badge. */
  titleAddons?: React.ReactNode;
  subtitle?: string;
  /** Iconify id or legacy short key; falls back to `lucide:activity`. */
  icon: string | undefined;
  /** Metric color for the icon; without it the icon uses the accent. */
  iconColor?: string;
  /** Status tone class that overrides the icon color. */
  iconToneClass?: string;
  accentBorder: boolean;
  accentColor?: string;
  sprite?: SensorChipSprite;
  /** The value, usually a `SensorChipValue`. */
  value: React.ReactNode;
  inlineSecondary?: string;
  /** A short badge at the right end of the value's row. Pair it with a `SensorChipValue` that has `besideBadge`. */
  valueBadge?: React.ReactNode;
  /** A small icon and difference after the value. It opens the info popup, in place of the "i". */
  mark?: SensorChipMark | null | undefined;
  /** The value is a control, such as a picker, whose menu hangs out of the chip. */
  valueIsControl?: boolean;
  /** Small line under the value, such as a selection or last-updated label. */
  footnote?: React.ReactNode;
  secondary?: React.ReactNode;
  /** Vertically centre the content; chips with a sprite keep it at the top. */
  centered?: boolean;
  /**
   * For chips in a `ChipRow` with `layout="even"`: the title stays at the top,
   * in line with taller chips, and the smallest phones get less side padding.
   */
  evenRow?: boolean;
  /**
   * Makes the whole chip a button that opens a linked chart or table. The chip
   * gets a pointer cursor, a hover border, a small glyph after the title, and
   * a focus ring; the "i" and controls in `titleAddons` stay usable above it.
   */
  link?: SensorChipLink;
  /**
   * What the chip's info popup says. With it the chip shows an "i" and follows
   * the shared popup rules (`InfoPopup`); the title, icon, and link line come
   * from the chip.
   */
  info?: SensorChipInfo | null | undefined;
  /** Told when the popup opens and closes, to load what it shows. */
  onInfoOpenChange?: ((open: boolean) => void) | undefined;
}

/** An info popup's content, less what the chip already knows. */
export type SensorChipInfo = Omit<InfoCardContent, 'title' | 'icon'>;

/** How the value compares with something else, such as a plan. */
export interface SensorChipMark {
  /** Iconify id. */
  icon: string;
  /** The difference alone, with its sign: "−8%". */
  text?: string | undefined;
  tone: 'success' | 'danger' | 'neutral';
  /** The whole comparison in words, since the color and the sign can't carry it alone. */
  label: string;
}

export interface SensorChipLink {
  /** Accessible name of the chip's button, e.g. "Show Battery Health chart in Battery Charts". */
  label: string;
  /** The popup's button on touch, e.g. "Open Battery Health chart". The label unless set. */
  openLabel?: string;
  onActivate: () => void;
  /** What opens, which picks the glyph. A chart unless set. */
  target?: 'chart' | 'table';
}

/**
 * The single sensor chip body. Dashboard sensor widgets and page headline
 * chips both render through it, so every chip in the app shares one frame,
 * icon placement, value styling, and sparkline layer.
 */
export function SensorChipCard({
  title,
  shortTitle,
  labelSuffix,
  titleAddons,
  subtitle,
  icon,
  iconColor,
  iconToneClass,
  accentBorder,
  accentColor,
  sprite,
  value,
  inlineSecondary,
  valueBadge,
  mark,
  valueIsControl = false,
  footnote,
  secondary,
  evenRow = false,
  centered = !sprite && !evenRow,
  link,
  info,
  onInfoOpenChange,
}: SensorChipCardProps) {
  const LinkIcon = link?.target === 'table' ? Table2 : ChartLine;
  const fullTitle = labelSuffix ? `${title} (${labelSuffix})` : title;
  const chipIcon = resolveIconId(icon);
  // On a linked chip the link is the trigger, and the "i" stays.
  const markOpensInfo = Boolean(mark && info && !link);
  return (
    <InfoPopup
      label={fullTitle}
      content={info ? <InfoCard info={{ ...info, title: fullTitle, icon: <AppIcon icon={chipIcon} /> }} /> : null}
      link={link ? {
        action: link.label.charAt(0).toLowerCase() + link.label.slice(1),
        openLabel: link.openLabel ?? link.label,
        onActivate: link.onActivate,
      } : null}
      onOpenChange={onInfoOpenChange}
      className="grid h-full min-w-0"
    >
      <Card
        padding="none"
        hoverable={Boolean(link)}
        className={cn(
          '@container/chip relative flex h-full min-h-[72px] flex-col border p-3',
          evenRow && 'max-[374px]:px-2',
          valueIsControl ? 'overflow-visible hover:border-border-strong' : 'overflow-hidden',
          accentBorder ? 'shadow-[inset_0_0_0_1px_var(--rm-border-accent)]' : 'border-border',
          link && 'focus-within:border-border-strong',
        )}
        style={accentBorder && accentColor ? { borderColor: accentColor } : undefined}
        data-testid="sensor-chip"
        data-linked-chart={link && link.target !== 'table' ? 'true' : undefined}
        data-linked-table={link?.target === 'table' ? 'true' : undefined}
      >
        {link ? (
          // A real button across the whole chip. The content above it lets the
          // pointer through (except the "i" and the title's other controls), so a
          // click, tap, Enter, or Space anywhere on the chip opens the chart. The
          // popup's last line says where it goes; without one, the browser's label does.
          // One element either way, so it keeps the focus when an explanation arrives.
          <InfoPopupTrigger
            aria-label={link.label}
            title={info ? undefined : link.label}
            className="absolute inset-0 z-[5] cursor-pointer rounded-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            data-testid="sensor-chip-link"
          />
        ) : null}
        {sprite ? (
          <div
            className="pointer-events-none absolute h-9"
            style={{ left: 0, right: 0, bottom: 0, zIndex: 0, opacity: 0.82 }}
            data-testid="sensor-sprite-layer"
          >
            <MiniSparkline
              data={sprite.data}
              type={sprite.type}
              height={36}
              color={sprite.color}
              showFallback
              {...(sprite.timeFilter ? { timeFilter: sprite.timeFilter } : {})}
              {...(sprite.smoothness ? { smoothness: sprite.smoothness } : {})}
              {...(sprite.yDomain ? { yDomain: sprite.yDomain } : {})}
            />
            <div
              className="absolute inset-x-0 bottom-[2px] h-px"
              style={{ backgroundColor: sprite.color, opacity: 0.35 }}
              aria-hidden="true"
            />
          </div>
        ) : null}

        <div
          className={cn(
            'relative z-10 flex flex-col',
            centered && 'flex-1 justify-center',
            link && 'pointer-events-none',
          )}
        >
          {/* Narrow chips (under 15rem) tighten the title's tracking and the
              gap before the icon so labels such as "Charge Efficiency" beside
              a Lifetime badge still fit. What still does not fit comes off the
              title, then the badge, never an icon; the full title is in the
              chip's popup, or shows on hover when it has none. */}
          <div className="flex items-start justify-between gap-3 @max-[15rem]/chip:gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 @max-[11rem]/chip:gap-1">
                <p
                  className="min-w-0 shrink-[99] truncate text-xs font-medium uppercase tracking-wider text-fg-tertiary @max-[15rem]/chip:tracking-normal"
                  onMouseEnter={info ? undefined : (event) => {
                    // Offer the full title on hover only when it is cut off.
                    const label = event.currentTarget;
                    label.title = label.scrollWidth > label.clientWidth ? fullTitle : '';
                  }}
                >
                  {shortTitle ? (
                    <>
                      <span className="@max-[8rem]/chip:hidden">{title}</span>
                      <span className="hidden @max-[8rem]/chip:inline">{shortTitle}</span>
                    </>
                  ) : title}
                  {labelSuffix ? (
                    <span className="ml-1 text-[10px] font-normal normal-case tracking-normal">
                      ({labelSuffix})
                    </span>
                  ) : null}
                </p>
                {markOpensInfo ? null : <InfoMark className={cn('pointer-events-auto', valueIsControl && 'z-10')} />}
                {titleAddons ? (
                  <span
                    className={cn(
                      'flex shrink-0 items-center gap-1.5 @max-[11rem]/chip:min-w-0 @max-[11rem]/chip:shrink',
                      link && 'pointer-events-auto',
                    )}
                  >
                    {titleAddons}
                  </span>
                ) : null}
                {link ? (
                  <LinkIcon
                    className="h-3 w-3 shrink-0 text-fg-tertiary"
                    aria-hidden="true"
                    data-testid="sensor-chip-link-icon"
                  />
                ) : null}
              </div>
              {subtitle ? <p className="mt-1 truncate text-xs text-fg-tertiary">{subtitle}</p> : null}
            </div>
            <AppIcon
              icon={chipIcon}
              aria-hidden="true"
              data-testid="sensor-chip-icon"
              className={cn('h-4 w-4 shrink-0', iconToneClass ?? (iconColor ? 'text-fg' : 'text-accent'))}
              style={iconColor && !iconToneClass ? { color: iconColor } : undefined}
            />
          </div>

          <div className={cn('mt-1.5 flex items-baseline gap-1', (valueBadge || mark) && 'flex-wrap', valueBadge && 'justify-between')}>
            {value}
            {mark ? <ChipMark mark={mark} title={title} opensInfo={markOpensInfo} /> : null}
            {inlineSecondary ? (
              <span className="ml-1 min-w-0 truncate font-mono text-sm tabular-nums text-fg-tertiary">{inlineSecondary}</span>
            ) : null}
            {/* Small text here sits on the value's baseline. A badge that starts with an icon puts `self-baseline` on its text.
                The narrowest chips have no room beside the value, so there every badge goes under it. */}
            {valueBadge ? <span className="flex shrink-0 @max-[7.25rem]/chip:basis-full">{valueBadge}</span> : null}
          </div>
          {footnote}
          {secondary ? <p className="mt-0.5 truncate text-xs text-fg-tertiary">{secondary}</p> : null}
        </div>
      </Card>
    </InfoPopup>
  );
}

const MARK_TONE: Record<SensorChipMark['tone'], string> = {
  success: 'text-status-positive',
  danger: 'text-status-danger',
  neutral: 'text-fg-tertiary',
};

function ChipMark({ mark, title, opensInfo }: { mark: SensorChipMark; title: string; opensInfo: boolean }) {
  const className = cn(
    'relative mr-auto inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded text-xs font-medium tabular-nums @min-[12rem]/chip:ml-1',
    MARK_TONE[mark.tone],
  );
  const content = (
    <>
      <AppIcon icon={mark.icon} aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {mark.text ? <span aria-hidden="true" className="self-baseline">{mark.text}</span> : null}
    </>
  );
  const label = `${title}: ${mark.label}`;
  // On a chip without a link a tap anywhere opens the popup, so the mark needs no larger target of its own.
  return opensInfo ? (
    <InfoPopupTrigger
      aria-label={label}
      data-testid="sensor-chip-mark"
      data-tone={mark.tone}
      className={cn(className, 'before:absolute before:-inset-1 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent')}
    >
      {content}
    </InfoPopupTrigger>
  ) : (
    <span data-testid="sensor-chip-mark" data-tone={mark.tone} className={className}>
      {content}
      <span className="sr-only">{label}</span>
    </span>
  );
}

export interface SensorChipValueProps {
  children: React.ReactNode;
  toneClass: string;
  style?: React.CSSProperties;
  size?: 'sm' | 'md' | 'lg';
  /** Leaves room for the card's `valueBadge` or `mark` on the same line. */
  besideBadge?: boolean;
}

/** Room for a badge as long as "10.2 low", in rem. */
const BADGE_ROOM_REM = 3.5;
/** The smallest a value gets to make that room. */
const BESIDE_BADGE_MIN_REM = 1;

// Each size keeps its type-scale step (xl, 2xl, 3xl) as the ceiling and a
// floor one step down. A text value takes the largest size between them at
// which it fits the chip's width on one line (see `valueWidthEm`), so a short
// reading such as "38 psi" stays full size in a narrow chip while "1,211.3
// kWh" shrinks just enough not to wrap onto the sparkline. A value given as
// elements instead of text shrinks with the chip's width by a fixed share.
const VALUE_SIZE = {
  sm: { min: 1, max: 1.25, className: 'text-[clamp(1rem,12.5cqi,1.25rem)] leading-[1.4]' },
  md: { min: 1.125, max: 1.5, className: 'text-[clamp(1.125rem,15cqi,1.5rem)] leading-[1.333]' },
  lg: { min: 1.25, max: 1.875, className: 'text-[clamp(1.25rem,16.5cqi,1.875rem)] leading-[1.2]' },
} as const;

// The value font (JetBrains Mono) advances 0.6em a character, 0.575em with
// the tight tracking; counting 0.6em leaves a little room. The unit is set
// at 0.6em, so each of its characters, and the space before it, takes 0.36em.
const FIGURE_CHAR_EM = 0.6;
const UNIT_CHAR_EM = 0.36;

// A number (with any leading sign or currency mark), a space, then a unit
// with no digits in it: "1,211.3 kWh", "2.4 mi/kWh", "62 F". Durations
// ("14h 6m"), percentages, money and words do not match and stay whole.
const AMOUNT_WITH_UNIT = /^(\S*\d[\d.,]*)\s+([^\d\s][^\d]*)$/u;

/** Splits a formatted value into its amount and trailing unit, if it has one. */
export function splitValueUnit(value: string): { amount: string; unit: string } | null {
  const match = AMOUNT_WITH_UNIT.exec(value.trim());
  if (!match) return null;
  return { amount: match[1]!, unit: match[2]!.trim() };
}

/** Width of a text value on one line, in ems of the value's font size. */
export function valueWidthEm(value: string): number {
  const parts = splitValueUnit(value);
  if (!parts) return value.trim().length * FIGURE_CHAR_EM;
  return parts.amount.length * FIGURE_CHAR_EM + (parts.unit.length + 1) * UNIT_CHAR_EM;
}

/**
 * The chip's headline value text. A trailing unit is set smaller and muted
 * beside the number and never wraps away from it; assistive technology
 * reads the value as one phrase.
 */
export function SensorChipValue({ children, toneClass, style, size = 'md', besideBadge = false }: SensorChipValueProps) {
  const text = typeof children === 'string' ? children : null;
  const parts = text === null ? null : splitValueUnit(text);
  const widthEm = text === null ? 0 : valueWidthEm(text);
  // Options are stored untyped, so an imported dashboard can name a size that
  // does not exist; it gets the default rather than failing the page.
  const { min, max, className } = VALUE_SIZE[size] ?? VALUE_SIZE.md;
  const room = besideBadge ? `(100cqi - ${BADGE_ROOM_REM}rem)` : '100cqi';
  const smallest = besideBadge ? BESIDE_BADGE_MIN_REM : min;
  return (
    <span
      className={cn(
        'font-mono font-semibold tabular-nums tracking-tight',
        parts && 'whitespace-nowrap',
        toneClass,
        className,
      )}
      style={{
        textShadow: 'var(--rm-value-halo)',
        ...(widthEm > 0 ? { fontSize: `clamp(${smallest}rem, calc(${room} / ${widthEm.toFixed(2)}), ${max}rem)` } : {}),
        ...style,
      }}
    >
      {parts ? (
        <>
          <span className="sr-only">{children}</span>
          {/* Not selectable, so copying the value copies the full text once. */}
          <span aria-hidden="true" data-testid="sensor-chip-amount" className="select-none">
            {parts.amount}
            <span className="text-[0.6em] font-medium tracking-normal text-fg-tertiary"> {parts.unit}</span>
          </span>
        </>
      ) : children}
    </span>
  );
}
