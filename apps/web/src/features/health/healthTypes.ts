import type { InfoFact, InfoTone } from '@riviamigo/ui/primitives';

/** Types shared by the Health page's explanation builders and cards. */
export type HealthTileKind = 'collector' | 'battery' | 'thermal' | 'tires';
export type HealthTileVariant = InfoTone;
export type HealthTileState = { label: string; variant: HealthTileVariant };

/** One reading shown in an explanation, such as "Rivian sign-in: Authorized". */
export type HealthFact = InfoFact;
