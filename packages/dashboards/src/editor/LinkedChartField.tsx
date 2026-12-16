import React from 'react';
import { SelectPicker } from '@riviamigo/ui/primitives';
import type { LinkedChartOption, WidgetInstance } from '../schema';
import { readLinkedChart } from '../widgets/chart/chartLinks';
import {
  isChartSectionWidget,
  useChartSectionCharts,
  type ChartSectionCharts,
} from '../widgets/chart/chartSectionCatalog';

export const NO_CHART_SECTION_NOTE = 'Add a Charts widget to this dashboard to link a chart.';

const NO_CHART = '';
const MISSING_SECTION = '__missing-section__';
const MISSING_CHART = '__missing-chart__';

interface LinkedChartFieldProps {
  /** The card's stored options. */
  options: Record<string, unknown>;
  /** Every widget on the dashboard being edited, including ones a preview hides. */
  dashboardWidgets: readonly WidgetInstance[];
  dashboardSlug: string | undefined;
  onChange: (next: LinkedChartOption | null) => void;
}

/**
 * The Linked chart setting on a card: which Charts section on this dashboard
 * shows the chart, and which of that section's charts. The chart list is the
 * section's own dropdown list (`useChartSectionCharts`), so it follows the
 * section's Group and Available charts and includes the editor's personal
 * charts assigned to that group.
 */
export function LinkedChartField({
  options,
  dashboardWidgets,
  dashboardSlug,
  onChange,
}: LinkedChartFieldProps) {
  const link = readLinkedChart(options);
  const sections = [...dashboardWidgets]
    .filter(isChartSectionWidget)
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  const sectionLabels = chartSectionLabels(sections);
  const linkedSection = link ? sections.find((section) => section.id === link.sectionWidgetId) : undefined;
  const sectionMissing = Boolean(link && !linkedSection);
  // A section picked before any chart is chosen lives here until a chart completes the link.
  const [pendingSectionId, setPendingSectionId] = React.useState<string | null>(null);
  const pendingSection = pendingSectionId
    ? sections.find((section) => section.id === pendingSectionId)
    : undefined;
  const selectedSection =
    linkedSection ??
    (sectionMissing ? undefined : pendingSection ?? (sections.length === 1 ? sections[0] : undefined));
  const body = (sectionCharts: ChartSectionCharts) => (
    <LinkedChartFieldBody
      link={link}
      sections={sections}
      sectionLabels={sectionLabels}
      linkedSection={linkedSection}
      selectedSection={selectedSection}
      sectionCharts={sectionCharts}
      onSelectSection={setPendingSectionId}
      onChange={onChange}
    />
  );

  // Only a chosen section looks up its charts, so cards on dashboards
  // without one never query the chart catalog.
  return selectedSection ? (
    <SectionCharts section={selectedSection} dashboardSlug={dashboardSlug}>
      {body}
    </SectionCharts>
  ) : (
    body({ status: 'none', charts: [] })
  );
}

function SectionCharts({
  section,
  dashboardSlug,
  children,
}: {
  section: WidgetInstance;
  dashboardSlug: string | undefined;
  children: (charts: ChartSectionCharts) => React.ReactNode;
}) {
  const charts = useChartSectionCharts(section, dashboardSlug);
  return <>{children(charts)}</>;
}

function LinkedChartFieldBody({
  link,
  sections,
  sectionLabels,
  linkedSection,
  selectedSection,
  sectionCharts: { status, charts },
  onSelectSection,
  onChange,
}: {
  link: LinkedChartOption | null;
  sections: readonly WidgetInstance[];
  sectionLabels: ReadonlyMap<string, string>;
  linkedSection: WidgetInstance | undefined;
  selectedSection: WidgetInstance | undefined;
  sectionCharts: ChartSectionCharts;
  onSelectSection: (sectionId: string) => void;
  onChange: (next: LinkedChartOption | null) => void;
}) {
  const sectionMissing = Boolean(link && !linkedSection);
  const chartMissing = Boolean(
    link && linkedSection && status === 'ready' && !charts.some((chart) => chart.value === link.chartSlug)
  );

  if (sections.length === 0) {
    return (
      <div className="grid gap-2" data-testid="linked-chart-field" data-state="unavailable">
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Charts section">
            <SelectPicker
              className="w-full"
              value=""
              onChange={() => {}}
              disabled
              aria-label="Linked chart section"
              placeholder="None"
              options={[]}
            />
          </Labeled>
          <Labeled label="Chart">
            <SelectPicker
              className="w-full"
              value=""
              onChange={() => {}}
              disabled
              aria-label="Linked chart"
              placeholder="None"
              options={[]}
            />
          </Labeled>
        </div>
        <p className="text-[11px] text-fg-tertiary">{NO_CHART_SECTION_NOTE}</p>
        {link ? (
          <MissingNote onClear={() => onChange(null)}>
            The linked Charts section is no longer on this dashboard.
          </MissingNote>
        ) : null}
      </div>
    );
  }

  const sectionValue = linkedSection?.id ?? (sectionMissing ? MISSING_SECTION : selectedSection?.id ?? '');
  const sectionOptions = [
    ...(sectionMissing ? [{ value: MISSING_SECTION, label: 'Missing section', disabled: true }] : []),
    ...sections.map((section) => ({ value: section.id, label: sectionLabels.get(section.id) ?? 'Charts' })),
  ];
  const chartValue = link && linkedSection ? (chartMissing ? MISSING_CHART : link.chartSlug) : NO_CHART;
  const chartOptions = [
    { value: NO_CHART, label: 'No linked chart' },
    ...(chartMissing ? [{ value: MISSING_CHART, label: 'Missing chart', disabled: true }] : []),
    ...charts,
  ];
  const chartPlaceholder =
    !selectedSection
      ? 'Choose a section first'
      : status === 'loading'
        ? 'Loading charts…'
        : status === 'error'
          ? 'Charts unavailable'
          : 'No linked chart';

  function selectSection(sectionId: string) {
    if (sectionId === MISSING_SECTION) return;
    onSelectSection(sectionId);
    // A chart the new section does not list cannot stay linked.
    if (link && sectionId !== link.sectionWidgetId) onChange(null);
  }

  function selectChart(chartSlug: string) {
    if (chartSlug === MISSING_CHART) return;
    if (!chartSlug || !selectedSection) {
      onChange(null);
      return;
    }
    onChange({ sectionWidgetId: selectedSection.id, chartSlug });
  }

  return (
    <div
      className="grid gap-2"
      data-testid="linked-chart-field"
      data-state={sectionMissing || chartMissing ? 'missing' : link ? 'linked' : 'unlinked'}
    >
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="Charts section">
          <SelectPicker
            className="w-full"
            value={sectionValue}
            onChange={selectSection}
            aria-label="Linked chart section"
            placeholder="Choose a section"
            options={sectionOptions}
          />
        </Labeled>
        <Labeled label="Chart">
          <SelectPicker
            className="w-full"
            value={selectedSection && status === 'ready' ? chartValue : NO_CHART}
            onChange={selectChart}
            disabled={!selectedSection || status !== 'ready'}
            aria-label="Linked chart"
            placeholder={chartPlaceholder}
            searchable={chartOptions.length > 8}
            searchPlaceholder="Search charts"
            options={selectedSection && status === 'ready' ? chartOptions : []}
          />
        </Labeled>
      </div>
      {sectionMissing ? (
        <MissingNote onClear={() => onChange(null)}>
          The linked Charts section is no longer on this dashboard. Choose another section or remove
          the link.
        </MissingNote>
      ) : chartMissing ? (
        <MissingNote onClear={() => onChange(null)}>
          The linked chart is no longer offered by this section. Choose another chart or remove the
          link.
        </MissingNote>
      ) : (
        <p className="text-[11px] text-fg-tertiary">
          Outside edit mode, selecting this card shows the chart in that section.
        </p>
      )}
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 text-xs font-medium text-fg-secondary">
      <span>{label}</span>
      {children}
    </div>
  );
}

function MissingNote({ children, onClear }: { children: React.ReactNode; onClear: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2" data-testid="linked-chart-missing">
      <p className="text-[11px] text-status-warning">{children}</p>
      <button
        type="button"
        onClick={onClear}
        className="-my-1 shrink-0 py-1 text-[11px] font-medium text-fg-tertiary underline-offset-2 hover:text-fg hover:underline"
      >
        Remove link
      </button>
    </div>
  );
}

/** Section names for the picker; untitled or same-named sections get a number. */
function chartSectionLabels(sections: readonly WidgetInstance[]) {
  const base = sections.map((section) => section.title?.trim() || 'Charts');
  const counts = new Map<string, number>();
  for (const name of base) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  sections.forEach((section, index) => {
    const name = base[index]!;
    if ((counts.get(name) ?? 0) > 1) {
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      labels.set(section.id, `${name} (${nth})`);
    } else {
      labels.set(section.id, name);
    }
  });
  return labels;
}
