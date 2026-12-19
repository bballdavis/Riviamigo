/**
 * How to read a bundled chart, shown in a rich tooltip behind an info icon
 * beside the chart picker. Keyed by bundled chart slug, so a personal override
 * of a bundled chart keeps its help. Keep each entry to a few plain sentences;
 * the Efficiency guide carries the same explanations.
 */
export interface ChartHelp {
  paragraphs: readonly string[];
  /** Where the full explanation lives. */
  more?: string;
}

const RELATIVE_BARS: ChartHelp = {
  paragraphs: [
    'Each bar is sized against the largest value shown, not a fixed scale, so read the number beside it for the actual efficiency.',
    'A single full bar just means every trip in this range falls into one group.',
  ],
  more: 'More in the Efficiency guide, under Reading the grouped charts.',
};

const BAND_OVERLAP =
  'Highway trips tend to be both faster and longer, so speed and trip length overlap. Neither chart alone proves a cause; compare them side by side.';

function bandHelp(band: string): ChartHelp {
  return {
    paragraphs: [
      `Bars show the distance driven in each ${band} band; the line shows distance-weighted efficiency on the right axis. A band with little distance behind it is less reliable, and a gap in the line means no trips.`,
      BAND_OVERLAP,
    ],
    more: 'More in the Efficiency guide, under Efficiency by Speed and Trip Length.',
  };
}

const CHART_HELP: Readonly<Record<string, ChartHelp>> = {
  'efficiency-temperature': RELATIVE_BARS,
  'efficiency-mode': RELATIVE_BARS,
  'efficiency-tags': RELATIVE_BARS,
  'efficiency-trip-avg-speed': bandHelp('average-speed'),
  'efficiency-trip-length': bandHelp('trip-length'),
};

export function getChartHelp(slug: string | null | undefined): ChartHelp | undefined {
  return slug ? CHART_HELP[slug] : undefined;
}
