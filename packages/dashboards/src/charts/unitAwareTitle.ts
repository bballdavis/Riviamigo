import { distanceUnitWord } from '@riviamigo/ui/lib/utils';

/** The stock name of the Energy Cost per Mile card and chart. */
const COST_PER_MILE_TITLE = 'Energy Cost per Mile';

/** A stock title that names the distance unit, in the user's unit. A title someone wrote stays. */
export function unitAwareTitle(title: string): string {
  return title === COST_PER_MILE_TITLE && distanceUnitWord() === 'km' ? 'Energy Cost per km' : title;
}

/** The label of a distance driven, in the user's unit. */
export function distanceDrivenLabel(): string {
  return distanceUnitWord() === 'km' ? 'Kilometers driven' : 'Miles driven';
}
