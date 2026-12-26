// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('../ffmpeg/index', () => ({ getFFmpegPath: vi.fn() }));
vi.mock('./service', () => ({ importVideoFromPath: vi.fn() }));

import { parseYouTubeUrl } from './youtube';

describe('parseYouTubeUrl', () => {
  it('accepts YouTube links', () => {
    expect(parseYouTubeUrl(' https://youtu.be/abc123 ')).toBe('https://youtu.be/abc123');
    expect(parseYouTubeUrl('https://www.youtube.com/watch?v=abc')).toContain('watch?v=abc');
  });

  it.each([
    '--exec=calc',
    'http://youtube.com/watch?v=a',
    'https://youtube.com.evil.example/a',
    'file:///C:/secret.mp4',
  ])('rejects %s', (input) => {
    expect(() => parseYouTubeUrl(input)).toThrow(/YouTube/);
  });
});
