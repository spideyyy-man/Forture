export interface PersonBox {
  /** Fractions of the frame's width and height. */
  cx: number;
  width: number;
  height: number;
}

const PERSON = 1; // COCO class id
const MIN_SCORE = 0.7;

/** People in one frame, from a DETR-style model's raw class scores and cx/cy/w/h boxes. */
export function readPeople(
  logits: ArrayLike<number>,
  boxes: ArrayLike<number>,
  classes: number,
): PersonBox[] {
  const people: PersonBox[] = [];
  for (let q = 0; q * classes < logits.length; q++) {
    let sum = 0;
    for (let c = 0; c < classes; c++) {
      sum += Math.exp(logits[q * classes + c]!);
    }
    if (Math.exp(logits[q * classes + PERSON]!) / sum >= MIN_SCORE) {
      people.push({ cx: boxes[q * 4]!, width: boxes[q * 4 + 2]!, height: boxes[q * 4 + 3]! });
    }
  }
  return people;
}

/**
 * Where the main person usually is: the largest one in each frame, then the middle value, so one
 * odd frame doesn't move the crop and two speakers don't average to the empty space between them.
 */
export function subjectCenter(frames: PersonBox[][]): number | null {
  const centers = frames
    .filter((people) => people.length > 0)
    .map((people) => people.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a)).cx)
    .sort((a, b) => a - b);
  return centers.length > 0 ? centers[Math.floor((centers.length - 1) / 2)]! : null;
}
