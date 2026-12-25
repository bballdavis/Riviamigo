import React from 'react';
import { InfoCard, infoToneText, type InfoCardContent } from '@riviamigo/ui/primitives';
import { SoftwareProgressBar } from './SoftwareProgressBar';

/**
 * The content of an explanation on the Health page. The layout is the shared
 * `InfoCard`; this adds the progress bar of an update under way.
 */
export type HealthInfo = Omit<InfoCardContent, 'detail'> & {
  /** A determinate progress bar under the facts, such as an update's download percent. */
  progress?: { label: string; percent: number } | null;
};

export const healthToneText = infoToneText;

export function HealthInfoCard({ info: { progress, ...info } }: { info: HealthInfo }) {
  return (
    <InfoCard
      info={{
        ...info,
        ...(progress ? { detail: <SoftwareProgressBar label={progress.label} percent={progress.percent} /> } : {}),
      }}
    />
  );
}
