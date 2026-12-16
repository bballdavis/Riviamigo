/** Types shared by the Health page's explanation builders and cards. */
export type HealthTileKind = 'collector' | 'battery' | 'thermal' | 'tires';
export type HealthTileVariant = 'default' | 'accent' | 'success' | 'info' | 'warning' | 'danger';
export type HealthTileState = { label: string; variant: HealthTileVariant };

/** One reading shown in an explanation, such as "Rivian sign-in: Authorized". */
export type HealthFact = { label: string; value: string; tone?: HealthTileVariant | undefined };
