import { describe, expect, it } from 'vitest';
import { anchorRouteEndpoints } from './tripPresentation';

describe('anchorRouteEndpoints', () => {
  // A round trip whose first fix arrived about a mile into the drive (#158).
  const route = [
    { lat: 40.76, lng: -111.89 },
    { lat: 40.76, lng: -111.87 },
    { lat: 40.7451, lng: -111.89 },
  ];

  it('starts the route at the trip start when the first fix missed it', () => {
    const anchored = anchorRouteEndpoints(
      { start_lat: 40.745, start_lng: -111.89, end_lat: 40.7451, end_lng: -111.89 },
      route,
    );

    expect(anchored[0]).toEqual({ lat: 40.745, lng: -111.89 });
    // The last fix is already at the stored end, so nothing is appended.
    expect(anchored).toHaveLength(route.length + 1);
    expect(anchored.at(-1)).toEqual(route.at(-1));
  });

  it('ends the route at the trip end when the last fix missed it', () => {
    const anchored = anchorRouteEndpoints({ end_lat: 40.75, end_lng: -111.9 }, route);

    expect(anchored).toHaveLength(route.length + 1);
    expect(anchored.at(-1)).toEqual({ lat: 40.75, lng: -111.9 });
  });

  it('leaves the route alone without usable stored endpoints', () => {
    expect(anchorRouteEndpoints(undefined, route)).toEqual(route);
    expect(anchorRouteEndpoints({ start_lat: null, start_lng: null }, route)).toEqual(route);
    expect(anchorRouteEndpoints({ start_lat: 0, start_lng: 0 }, route)).toEqual(route);
    expect(anchorRouteEndpoints({ start_lat: 95, start_lng: -111.89 }, route)).toEqual(route);
  });

  it('does not mutate the route it was given', () => {
    const original = route.map((point) => ({ ...point }));
    anchorRouteEndpoints({ start_lat: 40.745, start_lng: -111.89 }, route);

    expect(route).toEqual(original);
  });
});
