import fs from 'node:fs';
import { expect, it } from 'vitest';

it('loads nothing from the web, which would hold every window back until it answers', () => {
  expect(fs.readFileSync('src/index.css', 'utf8')).not.toMatch(/https?:\/\//);
});
