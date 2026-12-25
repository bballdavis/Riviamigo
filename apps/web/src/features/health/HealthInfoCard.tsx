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
  /** Technical details, one line each, in quieter text at the end. */
  diagnostics?: string[] | undefined;
};

export const healthToneText = infoToneText;

export function HealthInfoCard({ info: { progress, diagnostics, ...info } }: { info: HealthInfo }) {
  return (
    <InfoCard
      info={{
        ...info,
        ...(diagnostics?.length ? {
          caveat: (
            <span className="grid gap-0.5 border-t border-border pt-2 break-words" data-testid="info-diagnostics">
              {diagnostics.map((line) => <span key={line}>{line}</span>)}
            </span>
          ),
        } : {}),
        ...(progress ? { detail: <SoftwareProgressBar label={progress.label} percent={progress.percent} /> } : {}),
      }}
    />
  );
}
