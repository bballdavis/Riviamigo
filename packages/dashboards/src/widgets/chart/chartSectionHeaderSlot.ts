import React from 'react';

export interface ChartSectionHeaderSlot {
  /** First in the section's top row, in place of its caption. */
  leading: React.ReactNode;
  /** A row of its own between the top row and the plot. */
  below?: React.ReactNode;
}

/** What a dashboard puts in a Charts section's header. Null, as for almost every section, leaves it alone. */
export const ChartSectionHeaderSlotContext = React.createContext<ChartSectionHeaderSlot | null>(null);
