/** Finds private details in recognised text and follows them over time (pure, unit-tested). */

/** A recognised word: text, then its box in image pixels. */
export type OcrWord = [text: string, x: number, y: number, width: number, height: number];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrivateTrack extends Box {
  start: number;
  end: number;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

const digitsOf = (text: string) => text.replace(/\D/g, '');

/** `accept` throws out look-alikes, such as an order number that is no card number. */
const PATTERNS: { pattern: RegExp; accept?: (match: string) => boolean }[] = [
  { pattern: /[\w.+-]+\s?@\s?[\w-]+(?:\.[\w-]+)+/g },
  {
    pattern: /\b\d(?:[ -]?\d){12,18}\b/g,
    accept: (match) => passesLuhn(digitsOf(match)),
  },
  // Keys and tokens by their well-known prefixes; recognition can split one into several words.
  {
    pattern:
      /\b(?:sk|pk|rk)[-_][\w-]{8,}(?: [\w-]{12,})*|\b(?:gh[opsu]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza|eyJ)[\w.-]{8,}(?: [\w.-]{12,})*/g,
  },
  { pattern: /\b(?:password|passwd|passcode|secret|token|api[ _-]?key)\s*[:=]\s*\S+/gi },
  {
    pattern: /(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,5}\)|\d{2,5})(?:[ .-]?\d{3,5}){2}\b/g,
    accept: (match) => /^\+|[ .()-]/.test(match) && digitsOf(match).length >= 10,
  },
  { pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
  // US social security, Indian Aadhaar and PAN numbers.
  { pattern: /\b\d{3}-\d{2}-\d{4}\b|\b\d{4} \d{4} \d{4}\b|\b[A-Z]{5}\d{4}[A-Z]\b/g },
];

const unite = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/** The boxes of private details in one image, 0–1 across it, with a little room around them. */
export function findPrivateBoxes(lines: OcrWord[][], width: number, height: number): Box[] {
  const boxes: Box[] = [];
  for (const words of lines) {
    const text = words.map((word) => word[0]).join(' ');
    for (const { pattern, accept } of PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        if (accept && !accept(match[0])) {
          continue;
        }
        const from = match.index;
        const to = from + match[0].length;
        let at = 0;
        let box: Box | null = null;
        for (const [word, x, y, w, h] of words) {
          if (at < to && at + word.length > from) {
            const wordBox = { x, y, width: w, height: h };
            box = box ? unite(box, wordBox) : wordBox;
          }
          at += word.length + 1;
        }
        if (box) {
          const pad = box.height * 0.4;
          const left = Math.max(0, box.x - pad);
          const top = Math.max(0, box.y - pad);
          boxes.push({
            x: left / width,
            y: top / height,
            width: (Math.min(width, box.x + box.width + pad) - left) / width,
            height: (Math.min(height, box.y + box.height + pad) - top) / height,
          });
        }
      }
    }
  }
  return boxes;
}

const overlaps = (a: Box, b: Box) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > 0.5 * Math.min(a.width * a.height, b.width * b.height);
};

/**
 * Joins the boxes of the sampled images into stretches of time. A stretch starts and ends a
 * sample and a half early and late: the text came and went somewhere between two samples.
 */
export function trackPrivateBoxes(
  samples: { time: number; boxes: Box[] }[],
  step: number,
): PrivateTrack[] {
  const margin = step * 1.5;
  const tracks: PrivateTrack[] = [];
  for (const { time, boxes } of samples) {
    for (const box of boxes) {
      const open = tracks.find((t) => t.end >= time && overlaps(t, box));
      if (open) {
        Object.assign(open, unite(open, box), { end: time + margin });
      } else {
        tracks.push({ ...box, start: Math.max(0, time - margin), end: time + margin });
      }
    }
  }
  return tracks;
}
