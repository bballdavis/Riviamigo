import { describe, expect, it } from 'vitest';
import { helpPageIdForSettingsSection } from '../lib/helpLinks';
import { settingsRoute } from '../routes/settings';

describe('help page coverage', () => {
  it('has a guide for every Settings section the route accepts', () => {
    const schema = settingsRoute.options.validateSearch as unknown as {
      shape: { section: { unwrap: () => { options: readonly string[] } } };
    };
    const sections = schema.shape.section.unwrap().options;
    expect(sections.length).toBeGreaterThan(10);
    for (const section of sections) {
      expect(helpPageIdForSettingsSection(section), `settings section "${section}" has no guide`).not.toBeNull();
    }
  });
});
