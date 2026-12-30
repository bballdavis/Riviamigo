import type { ChartView } from './chartView';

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

function bandDescription(band: string) {
  return `Bars show the distance driven in each ${band} band; the line shows distance-weighted efficiency on the right axis. A band with little distance behind it is less reliable, and a gap in the line means no trips.`;
}

function bandHelp(band: string): ChartHelp {
  return {
    paragraphs: [
      bandDescription(band),
      BAND_OVERLAP,
    ],
    more: 'More in the Efficiency guide, under Efficiency by Speed and Trip Length.',
  };
}

const CHART_HELP: Readonly<Record<string, ChartHelp>> = {
  'charging-weekly-energy': {
    paragraphs: [
      'Each bar is the energy delivered while charging, split into what reached the battery, what heated it, and what the vehicle used meanwhile.',
      'Rivian does not report that split for every session. Energy without one is shown whole, as Not split.',
    ],
    more: 'More in the Charging guide, under Charging charts.',
  },
  'charging-cost': {
    paragraphs: [
      'Each bar is what charging cost, with the average price per kWh below it. Home is any session at a place of type Home; the rest is split by charger type.',
      'A session with no recorded cost adds nothing to the bar and is left out of the average. Hover over a bar to see how many there were.',
    ],
    more: 'More in the Charging guide, under Charging charts.',
  },
  'cost-per-mile': {
    paragraphs: [
      'Each bar is the energy your trips used, at the average price you paid for charging in that day, week, or month, divided by the distance. Energy used while parked is stacked on top.',
      'A period without a priced charge uses the last one before it. Trips with no usable energy reading are left out. With a tag filter on, only driving is shown.',
    ],
    more: 'More in the Trips guide, under Energy Cost per Mile.',
  },
  'daily-driving': {
    paragraphs: [
      'Each bar is the distance of the trips that started in that day, week, or month. By day, each color in a bar is one trip. Hover over a bar for its trips, time, and speeds. On Trips, select one to list just those trips.',
      'Average speed is distance over time driving, so stops during a trip count.',
    ],
    more: 'More in the Trips guide, under Daily Driving.',
  },
  'efficiency-temperature': RELATIVE_BARS,
  'efficiency-mode': RELATIVE_BARS,
  'efficiency-tags': RELATIVE_BARS,
  'efficiency-trip-avg-speed': bandHelp('average-speed'),
  'efficiency-trip-length': bandHelp('trip-length'),
};

/** Efficiency by Temperature's bar + line view, whose bars are distance. */
const TEMPERATURE_BAR_LINE: ChartHelp = {
  paragraphs: [bandDescription('temperature')],
  more: 'More in the Efficiency guide, under Reading the grouped charts.',
};

export function getChartHelp(slug: string | null | undefined, view?: ChartView | null): ChartHelp | undefined {
  if (slug === 'efficiency-temperature' && view === 'bar-line') return TEMPERATURE_BAR_LINE;
  return slug ? CHART_HELP[slug] : undefined;
}
