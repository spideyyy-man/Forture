/** Joins stills of a scrolling area into one tall image (pure, unit-tested). */

export interface Bitmap {
  /** Four bytes a pixel, rows from the top. */
  data: Uint8Array;
  width: number;
  height: number;
}

const COLUMNS = 48;
/** Rows whose average colour differs by less than this (of 255) are the same row. */
const SAME = 1;

/** The average brightness of each row in `COLUMNS` strips: enough to recognise a row by. */
function describeRows({ data, width, height }: Bitmap): Float32Array {
  const rows = new Float32Array(height * COLUMNS);
  // The right edge is left out: a scrollbar moves the other way.
  const usable = Math.max(COLUMNS, Math.floor(width * 0.96));
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < COLUMNS; c++) {
      const from = Math.floor((c * usable) / COLUMNS);
      const to = Math.min(width, Math.max(from + 1, Math.floor(((c + 1) * usable) / COLUMNS)));
      let sum = 0;
      for (let x = from; x < to; x++) {
        const i = (y * width + x) * 4;
        sum += data[i]! + data[i + 1]! + data[i + 2]!;
      }
      rows[y * COLUMNS + c] = sum / (3 * Math.max(1, to - from));
    }
  }
  return rows;
}

function rowDifference(
  a: Float32Array,
  rowA: number,
  b: Float32Array,
  rowB: number,
  columns: readonly number[],
): number {
  let sum = 0;
  for (const c of columns) {
    sum += Math.abs(a[rowA * COLUMNS + c]! - b[rowB * COLUMNS + c]!);
  }
  return sum / columns.length;
}

const ALL_COLUMNS = Array.from({ length: COLUMNS }, (_, c) => c);

export interface Scroll {
  /** Rows the content moved up; 0 when nothing moved. */
  shift: number;
  /** Rows at the bottom that did not move (a fixed bar). */
  bottom: number;
}

/**
 * How far the content moved between two stills, ignoring bars that stay in place. Null when the
 * stills share no recognisable part. `expected` settles ties, such as on an almost empty page.
 */
export function findScroll(before: Bitmap, after: Bitmap, expected: number): Scroll | null {
  const { height } = before;
  if (after.height !== height || after.width !== before.width) {
    return null;
  }
  const a = describeRows(before);
  const b = describeRows(after);
  let top = 0;
  while (top < height && rowDifference(a, top, b, top, ALL_COLUMNS) < SAME) {
    top++;
  }
  if (top === height) {
    return { shift: 0, bottom: 0 };
  }
  let bottom = 0;
  while (rowDifference(a, height - 1 - bottom, b, height - 1 - bottom, ALL_COLUMNS) < SAME) {
    bottom++;
  }
  // A sidebar beside the scrolling part stays in place: only compare what changed.
  const moving = ALL_COLUMNS.filter((c) => {
    for (let y = top; y < height - bottom; y++) {
      if (Math.abs(a[y * COLUMNS + c]! - b[y * COLUMNS + c]!) >= SAME) {
        return true;
      }
    }
    return false;
  });

  const rows = height - bottom - top;
  const overlap = Math.max(8, Math.round(rows * 0.1));
  let best = Infinity;
  let shift = 0;
  for (let candidate = 1; candidate <= rows - overlap; candidate++) {
    let sum = 0;
    let count = 0;
    for (let y = top; y < height - bottom - candidate; y += 2) {
      sum += rowDifference(a, y + candidate, b, y, moving);
      count++;
    }
    const score = sum / count;
    const tie = Math.abs(score - best) < 0.02;
    if (tie ? Math.abs(candidate - expected) < Math.abs(shift - expected) : score < best) {
      best = Math.min(best, score);
      shift = candidate;
    }
  }
  return best < 3 ? { shift, bottom } : null;
}

/** Collects stills into one tall image. */
export function createStitcher(first: Bitmap) {
  const rowBytes = first.width * 4;
  const parts: Uint8Array[] = [first.data];
  let last = first;
  let height = first.height;

  return {
    get height() {
      return height;
    },
    /** Adds what scrolled into view; false when nothing did, or it can't be told. */
    add(next: Bitmap, expected: number): boolean {
      const scroll = findScroll(last, next, expected);
      if (!scroll || scroll.shift === 0) {
        return false;
      }
      // A fixed bottom bar moves along: only its last copy stays.
      const { shift, bottom } = scroll;
      const tail = parts.pop()!;
      parts.push(
        tail.subarray(0, tail.length - bottom * rowBytes),
        next.data.subarray((next.height - bottom - shift) * rowBytes),
      );
      height += shift;
      last = next;
      return true;
    },
    finish(): Bitmap {
      const data = new Uint8Array(height * rowBytes);
      let at = 0;
      for (const part of parts) {
        data.set(part, at);
        at += part.length;
      }
      return { data, width: first.width, height };
    },
  };
}
