import React from 'react';
import { Zap } from 'lucide-react';
import { AuthenticatedVehicleArtwork, getVehicleArtworkFallback, useAuth, useChargingSummary, useCurrentVehicleStatus, useVehicles } from '@riviamigo/hooks';
import { formatKwh, formatNumber, formatPercent as formatDashboardPercent } from '@riviamigo/ui/lib/utils';
import { AssistantWave, InfoMark } from '@riviamigo/ui/primitives';
import { isVehicleCharging } from '@riviamigo/types';
import type { VehicleStatus } from '@riviamigo/types';
import { StatInfo } from '../sensor/StatInfo';
import { chargingReason, loadReason, statusReason } from '../sensor/missingValueReasons';
import { registerWidget } from '../../registry';
import { readDecimals, type CardDecimals } from '../decimals';
import type { WidgetCtx, WidgetInstance } from '../../registry';
import { isVehiclePluggedIn } from '../../dashboardVisibility';
import { findBestChargingSideOverlay, findSideChargingImage } from './imageUtils';

type ChargingCropFamily = 'R1T' | 'R1S' | 'default';

interface ChargingCropConfig {
  translateX: number;
  scale: number;
  translateY?: number;
  objectPosition?: string;
}

// Each theme's artwork frame must stay a flex row while it is visible:
// `justify-end` is what pins the artwork's right edge to the card's right
// edge, where Rivian's charging art crops the vehicle body. A `block` display
// in either theme drops the artwork to the card's left and exposes that cut.
const CHARGING_ART_DISPLAY: Record<'light' | 'dark', string> = {
  light: 'flex dark:hidden',
  dark: 'hidden dark:flex',
};

// The image element spans the whole card, while object-contain places the
// artwork on its right. Anchor at the visible vehicle's lower-left position in
// that full element so the scale cannot turn the 20px nudge into a large shift.
const DEMO_CHARGING_FALLBACK_TRANSFORM = 'translate(20px, 5px) scale(2.25)';
const DEMO_CHARGING_FALLBACK_ORIGIN = '33% 95%';

const CHARGING_CROP_CONFIG: Record<ChargingCropFamily, ChargingCropConfig> = {
  R1T: {
    translateX: -34,
    translateY: 2,
    scale: 1.92,
    objectPosition: 'left center',
  },
  R1S: {
    // Preserve the original Rivian-provided charging-art composition.
    translateX: -12,
    scale: 1.12,
    objectPosition: 'left center',
  },
  default: {
    translateX: -12,
    scale: 1.12,
    objectPosition: 'left center',
  },
};

interface ChargingSummarySnapshot {
  session_count: number;
  total_energy_kwh: number | null;
  total_cost_usd: number | null;
  home_kwh: number | null;
  away_kwh: number | null;
  ac_kwh: number | null;
  dc_kwh: number | null;
  charging_cycles: number | null;
  charging_efficiency_pct: number | null;
  max_charge_rate_kw: number | null;
  max_charge_limit_pct: number | null;
}

function ChargingConnectionWidget({
  instance,
  ctx,
}: {
  instance: WidgetInstance;
  ctx: WidgetCtx;
}) {
  const { defaultVehicleId } = useAuth();
  const vehicleId = ctx.vehicleId ?? defaultVehicleId;
  const { data: status } = useCurrentVehicleStatus(vehicleId);
  const { data: vehicles } = useVehicles();
  const { data: summary, isFetching: summaryFetching } = useChargingSummary(ctx.vehicleId, ctx.from, ctx.to);
  const activeVehicle = vehicles?.find((vehicle) => vehicle.id === vehicleId);
  const decimals = readDecimals(instance.options);
  const pluggedIn = ctx.visibilityState
    ? ctx.visibilityState['vehicle-connection'] === 'plugged'
    : isVehiclePluggedIn(status);
  const charging = isActivelyCharging(status);
  const timeToFull = status?.time_to_end_of_charge_min;
  const snapshot = summary as ChargingSummarySnapshot | undefined;
  const isDemoVehicle = activeVehicle?.is_demo ?? activeVehicle?.rivian_vehicle_id?.startsWith('demo-') ?? false;
  const rivianChargingSideLight =
    findSideChargingImage(activeVehicle?.images?.all, 'light') ??
    findBestChargingSideOverlay(activeVehicle?.images?.all, 'light');
  const rivianChargingSideDark =
    findSideChargingImage(activeVehicle?.images?.all, 'dark') ??
    findBestChargingSideOverlay(activeVehicle?.images?.all, 'dark') ??
    rivianChargingSideLight;
  const cropFamily = chargingCropFamily(activeVehicle?.model);
  const fallbackChargingSource = getVehicleArtworkFallback(activeVehicle?.model, 'charging');
  const chargingSideLight = isDemoVehicle ? null : rivianChargingSideLight;
  const chargingSideDark = isDemoVehicle ? null : rivianChargingSideDark;
  const imageMode = 'side-charging';
  const displaySideLight = chargingSideLight ?? fallbackChargingSource;
  const displaySideDark = chargingSideDark ?? fallbackChargingSource;
  const summaryReason = snapshot ? chargingReason(snapshot) : loadReason(summaryFetching ? 'loading' : 'absent');
  const rows: Array<{ label: string; value: string; accent?: boolean; reason?: string | null }> = [
    {
      label: 'Status',
      value: charging ? 'Charging' : 'Standby',
      accent: charging,
    },
    {
      // The sidebar's figure, from the same live status.
      label: 'State of Charge',
      value: formatMaybePercent(status?.battery_level ?? null, 0),
      reason: statusReason('State of Charge', status, [], false),
    },
    {
      label: 'Charge Efficiency',
      value: snapshot ? formatMaybePercent(snapshot.charging_efficiency_pct, decimals ?? 1) : '-',
      reason: summaryReason,
    },
    {
      label: 'Avg / Session',
      value:
        snapshot && snapshot.session_count > 0 && snapshot.total_energy_kwh != null
          ? formatKwh(snapshot.total_energy_kwh / snapshot.session_count, decimals)
          : '-',
      reason: summaryReason,
    },
    {
      label: 'Max Charge Rate',
      value: formatMaybeKw(snapshot?.max_charge_rate_kw, decimals),
      reason: summaryReason,
    },
    {
      label: 'Max Charge Limit',
      value: formatMaybePercent(status?.battery_limit ?? snapshot?.max_charge_limit_pct ?? null, decimals ?? 0),
      reason: statusReason('Max Charge Limit', status, [], false),
    },
    {
      label: 'Charged In',
      value: formatTimeToFull(timeToFull),
      reason: status && !charging
        ? 'The vehicle is not charging right now.'
        : statusReason('Charged In', status, [], false),
    },
  ];

  if (!pluggedIn) return null;

  return (
    <section
      data-testid="charging-connection-chip"
      data-charging-state={charging ? 'charging' : 'connected'}
      data-crop-family={cropFamily}
      data-image-mode={imageMode}
      data-image-light={displaySideLight}
      data-image-dark={displaySideDark}
      data-fallback-image={fallbackChargingSource ?? undefined}
      data-artwork-variant={isDemoVehicle ? 'demo-charging-fallback' : 'rivian-charging'}
      className="relative h-full min-h-0 overflow-hidden rounded-2xl border border-border bg-[linear-gradient(135deg,var(--rm-bg-surface),var(--rm-bg-elevated))] shadow-lg"
    >
      <div className="absolute inset-0 flex items-stretch justify-end">
        {displaySideLight ? <VehicleSideImage source={chargingSideLight} fallbackSource={fallbackChargingSource} theme="light" cropConfig={CHARGING_CROP_CONFIG[cropFamily]} /> : null}
        {displaySideDark ? <VehicleSideImage source={chargingSideDark} fallbackSource={fallbackChargingSource} theme="dark" cropConfig={CHARGING_CROP_CONFIG[cropFamily]} /> : null}
      </div>

      <div className="pointer-events-none absolute inset-y-0 left-0 w-[62%] bg-gradient-to-r from-bg via-bg/88 to-transparent" />

      {/* In flow, not absolute, so the card grows to hold every row where its
          cell grows to fit (the narrow tiers) instead of clipping the last. */}
      <div className="relative z-10 ml-3 grid w-[40%] min-w-[194px] max-w-[260px] gap-1.5 pb-[max(12%,1.75rem)] pt-4">
        {rows.map((row) => (
          <ChargingSummaryRow key={row.label} label={row.label} value={row.value} accent={row.accent === true} reason={row.value === '-' ? row.reason ?? null : null} />
        ))}
      </div>

      <ChargingBatteryLedBar level={status?.battery_level} charging={charging} />
    </section>
  );
}

function ChargingSummaryRow({
  label,
  value,
  accent = false,
  reason,
}: {
  label: string;
  value: React.ReactNode;
  accent?: boolean;
  reason: string | null;
}) {
  return (
    <StatInfo
      title={label}
      value={value}
      reason={reason}
      className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-border bg-bg-elevated/90 px-3 py-1.5 text-xs backdrop-blur-sm"
    >
      <span className="inline-flex min-w-0 items-center gap-2 text-fg-tertiary">
        {accent ? <Zap className="h-3.5 w-3.5 shrink-0" /> : null}
        <span className="min-w-0 truncate">{label}</span>
        <InfoMark />
      </span>
      <span className={`shrink-0 font-mono font-medium tabular-nums ${accent ? 'text-accent' : 'text-fg'}`}>{value}</span>
    </StatInfo>
  );
}

function ChargingBatteryLedBar({
  level,
  charging,
}: {
  level: number | null | undefined;
  charging: boolean;
}) {
  const normalizedLevel = Math.max(0, Math.min(100, level ?? 0));
  const activeSegments = Math.round(normalizedLevel / 5);
  const segmentCount = 20;
  const segmentGapPx = 2;
  const segmentWidth = `calc((100% - ${segmentGapPx * (segmentCount - 1)}px) / ${segmentCount})`;
  const segmentGridStyle = {
    display: 'grid',
    gridTemplateColumns: `repeat(${segmentCount}, ${segmentWidth})`,
    gap: segmentGapPx,
    height: '100%',
  } as React.CSSProperties;

  return (
    <div
      data-testid="charging-battery-led-bar"
      aria-label={`Battery ${Math.round(normalizedLevel)} percent`}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: 14,
        zIndex: 100,
        pointerEvents: 'none',
      }}
    >
      <div style={{ position: 'relative', height: '100%', overflow: 'visible' }}>
        <div
          data-testid="charging-battery-led-segments"
          style={segmentGridStyle}
        >
          {Array.from({ length: 20 }, (_, index) => {
            const filled = index < activeSegments;
            return (
              <span
                key={index}
                data-testid="charging-battery-led-segment"
                data-filled={filled ? 'true' : 'false'}
                style={{
                  display: 'block',
                  height: '100%',
                  borderRadius: 4,
                  backgroundColor: filled ? 'var(--rm-status-positive)' : 'var(--rm-text-tertiary)',
                  boxShadow: filled ? '0 0 10px color-mix(in oklab, var(--rm-status-positive) 72%, transparent)' : 'none',
                }}
              />
            );
          })}
        </div>
        {charging ? (
          <div
            data-testid="charging-battery-led-sweep"
            className="charging-led-sweep"
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              display: 'block',
              width: segmentWidth,
            }}
          >
            <span
              style={{
                display: 'block',
                height: '100%',
                width: '100%',
                borderRadius: 4,
                backgroundColor: 'color-mix(in oklab, var(--rm-charging-done) 100%, white 15%)',
                boxShadow: '0 0 8px 2px color-mix(in oklab, var(--rm-charging-done) 100%, transparent), 0 0 24px 4px color-mix(in oklab, var(--rm-charging-done) 70%, transparent)',
                filter: 'brightness(1.35)',
              }}
            />
          </div>
        ) : null}
      </div>
      <style>{`
        @keyframes charging-led-sweep {
          0% { left: 0; }
          100% { left: calc(100% - ${segmentWidth}); }
        }

        .charging-led-sweep {
          animation: charging-led-sweep 14.25s steps(19, end) infinite;
        }
      `}</style>
    </div>
  );
}

function VehicleSideImage({
  source,
  fallbackSource,
  theme,
  cropConfig,
}: {
  source: string | null | undefined;
  fallbackSource?: string | null | undefined;
  theme: 'light' | 'dark';
  cropConfig: ChargingCropConfig;
}) {
  const translateY = cropConfig.translateY ?? 0;
  const transform =
    translateY === 0
      ? `translateX(${cropConfig.translateX}%) scale(${cropConfig.scale})`
      : `translate(${cropConfig.translateX}%, ${translateY}%) scale(${cropConfig.scale})`;
  return (
    <div
      data-testid="charging-side-image-frame"
      data-theme-variant={theme}
      className={`absolute inset-y-0 right-0 h-full w-full items-center justify-end ${CHARGING_ART_DISPLAY[theme]}`}
    >
      <AuthenticatedVehicleArtwork
        source={source}
        fallbackSource={fallbackSource}
        loadingIndicator={
          // Sits where the vehicle will appear: the right half of the card.
          <div className="absolute inset-y-0 right-0 flex w-3/5 items-center pr-[6%]">
            <AssistantWave label="Loading vehicle picture" />
          </div>
        }
        fallbackProps={{
          className: 'h-full w-full max-w-none object-contain object-right',
          style: {
            objectPosition: 'right center',
            transform: DEMO_CHARGING_FALLBACK_TRANSFORM,
            transformOrigin: DEMO_CHARGING_FALLBACK_ORIGIN,
          },
        }}
        alt="Vehicle side view showing charging port location"
        data-testid="charging-side-image"
        data-image-mode="charging"
        className="h-full w-auto max-w-none object-contain"
        style={{
          objectPosition: cropConfig.objectPosition ?? 'left center',
          transform,
          transformOrigin: 'left top',
        }}
      />
    </div>
  );
}

function chargingCropFamily(model: string | null | undefined): ChargingCropFamily {
  const normalized = (model ?? '').toUpperCase();
  if (normalized.includes('R1T')) return 'R1T';
  if (normalized.includes('R1S')) return 'R1S';
  return 'default';
}

function formatTimeToFull(minutes: number | null | undefined) {
  if (minutes === null || minutes === undefined || minutes <= 0) return '-';
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

function formatMaybePercent(value: number | null | undefined, digits: number) {
  return value == null ? '-' : formatDashboardPercent(value, digits);
}

function formatMaybeKw(value: number | null | undefined, decimals: CardDecimals | undefined) {
  return value == null ? '-' : `${formatNumber(value, decimals ?? 1)} kW`;
}

function isActivelyCharging(status: VehicleStatus | null | undefined) {
  return isVehicleCharging(status);
}

registerWidget({
  componentType: 'custom',
  definitionId: 'charging.connection',
  title: 'Charging Connection',
  defaultSize: { w: 6, h: 6 },
  minSize: { w: 5, h: 5 },
  defaultOptions: {},
  dataRequirements: () => ({ status: true, chargingSummary: true }),
  editor: {
    category: 'Charging',
    fixedSize: true,
    description: 'Custom charging chip with plug-aware artwork and fixed composition.',
  },
  supportsDecimals: () => true,
  component: ChargingConnectionWidget,
});
