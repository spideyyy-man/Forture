import { describe, expect, it } from 'vitest';
import { createStitcher, findScroll, type Bitmap } from './scroll-stitch';

const WIDTH = 200;
const VIEW = 160;

/** A page of text-like rows: dark dashes on white, different on every line, blank in between. */
const pagePixel = (x: number, y: number) => {
  const line = Math.floor(y / 12);
  const inText = y % 12 < 7 && x > 20 && x < 60 + ((line * 37) % 110);
  return inText && (Math.floor(x / 5) * 31 + line * 17) % 7 < 4 ? 30 : 255;
};

/** What the area shows with the page scrolled to `scroll`, with optional fixed bars. */
const view = (scroll: number, { header = 0, footer = 0, sidebar = 0 } = {}): Bitmap => {
  const data = new Uint8Array(WIDTH * VIEW * 4);
  for (let y = 0; y < VIEW; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const fixed = y < header || y >= VIEW - footer || x < sidebar;
      const value = fixed ? (x * 7 + y * 13) % 200 : pagePixel(x, y + scroll);
      data.fill(value, (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4);
    }
  }
  return { data, width: WIDTH, height: VIEW };
};

const valueAt = (image: Bitmap, x: number, y: number) => image.data[(y * image.width + x) * 4];

describe('findScroll', () => {
  it('measures how far the page moved', () => {
    expect(findScroll(view(0), view(73), 80)).toMatchObject({ shift: 73 });
  });

  it('is not fooled by a fixed header, footer or sidebar', () => {
    const bars = { header: 20, footer: 15, sidebar: 40 };
    expect(findScroll(view(0, bars), view(50, bars), 50)).toEqual({ shift: 50, bottom: 15 });
  });

  it('sees that the page stopped, and that two stills have nothing in common', () => {
    expect(findScroll(view(40), view(40), 80)).toEqual({ shift: 0, bottom: 0 });
    expect(findScroll(view(0), view(5000), 80)).toBeNull();
  });
});

describe('createStitcher', () => {
  it('joins the stills into the page as it is, with one footer at the end', () => {
    const bars = { header: 20, footer: 15 };
    const stitcher = createStitcher(view(0, bars));
    for (const scroll of [70, 140, 171]) {
      expect(stitcher.add(view(scroll, bars), 70)).toBe(true);
    }
    expect(stitcher.add(view(171, bars), 70)).toBe(false);

    const page = stitcher.finish();
    expect(page.height).toBe(VIEW + 171);
    expect(page.data).toHaveLength(page.width * page.height * 4);
    for (let y = 20; y < page.height - 15; y += 3) {
      for (let x = 0; x < WIDTH; x += 7) {
        expect(valueAt(page, x, y)).toBe(pagePixel(x, y));
      }
    }
    expect(valueAt(page, 50, page.height - 1)).toBe((50 * 7 + (VIEW - 1) * 13) % 200);
  });
});
