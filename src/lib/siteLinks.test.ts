import { describe, expect, it } from 'vitest';
import { CHANGELOG_URL, SITE_URL } from './siteLinks';

describe('site links', () => {
  it('point at the project repository', () => {
    expect(SITE_URL).toBe('https://github.com/spideyyy-man/ScreenForge');
    expect(CHANGELOG_URL).toBe(`${SITE_URL}/releases`);
  });
});
