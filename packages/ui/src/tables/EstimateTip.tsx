import * as React from 'react';
import { ESTIMATE_HINT } from '../lib/chargeEnergy';
import { InfoTip } from '../primitives/InfoPopup';

/** The "i" after an energy figure marked "≈", saying where the figure comes from. */
export function EstimateTip() {
  return <InfoTip label="About this estimate" size="inline" surfaceClassName="w-56 px-3 py-2 font-sans text-[11px] font-normal" content={`${ESTIMATE_HINT}.`} />;
}
