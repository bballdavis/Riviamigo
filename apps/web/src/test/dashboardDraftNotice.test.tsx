import React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { DashboardConfig } from '@riviamigo/dashboards';
import { DashboardDraftNotice } from '../components/dashboard/DashboardDraftNotice';

const bundled: DashboardConfig = {
  schemaVersion: 2, id: '00000000-0000-0000-0000-000000000002', slug: 'battery', name: 'Battery',
  isDefault: true, isLocked: true, ownerId: null, controls: { dateRange: true }, widgets: [],
};

it.each([
  [true, 'Save changes the default for everyone.'],
  [false, 'Save replaces your copy if you have one.'],
])('warns what Save does when the saved page could not load (admin: %s)', (isAdmin, text) => {
  render(<DashboardDraftNotice draft={bundled} saved={bundled} refused={null} notLoaded isAdmin={isAdmin} />);
  expect(screen.getByRole('status')).toHaveTextContent(text);
});
