import { spawn } from 'node:child_process';
import { globalShortcut, nativeImage, screen } from 'electron';
import log from '../../lib/logger';
import type { ScreenshotCaptureData, ScreenshotCaptureRequest } from '../../../src/types/index';
import { resolveAreaDisplay } from './capture-geometry';
import { createStitcher, findScroll, type Bitmap } from './scroll-stitch';
import { captureStill } from './service';

/** Taller images can't be edited: Chromium's canvas ends at 16,384 pixels. */
const MAX_HEIGHT = 16_000;
const MAX_STEPS = 80;
/** What one notch of the wheel scrolls in most apps, in points. */
const NOTCH = 100;
const SETTLE_MS = 120;
const SETTLE_TRIES = 6;

/** Turns the mouse wheel at a place on screen, by the notches written to its stdin. */
const WHEEL_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Forture -Name Wheel -MemberDefinition '
[DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, int data, UIntPtr extra);'
[void][Forture.Wheel]::SetThreadDpiAwarenessContext([IntPtr](-4))
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $x, $y, $notches = $line.Split(' ') | ForEach-Object { [int]$_ }
  [void][Forture.Wheel]::SetCursorPos($x, $y)
  for ($i = 0; $i -lt $notches; $i++) { [Forture.Wheel]::mouse_event(0x0800, 0, 0, -120, [UIntPtr]::Zero) }
  [Console]::Out.WriteLine('ok')
}
`;

function openWheel(at: { x: number; y: number }) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WHEEL_SCRIPT],
    { windowsHide: true },
  );
  child.stdin.on('error', (): void => undefined);
  return {
    turn: (notches: number) =>
      new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', () => reject(new Error('Scrolling is not available')));
        child.stdout.once('data', () => {
          child.removeAllListeners('close');
          resolve();
        });
        child.stdin.write(`${at.x} ${at.y} ${notches}\n`);
      }),
    close: () => child.kill(),
  };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Scrolls what is under the area to its end and joins the stills into one tall image. Esc stops
 * early and keeps what was captured so far.
 */
export async function captureScrolling(
  request: ScreenshotCaptureRequest,
): Promise<ScreenshotCaptureData> {
  const { area } = request;
  const display =
    area && resolveAreaDisplay(area, screen.getAllDisplays(), screen.getPrimaryDisplay());
  if (!area || !display) {
    throw new Error('The display the area was selected on is gone or has changed');
  }
  const grab = async (): Promise<ScreenshotCaptureData & { bitmap: Bitmap }> => {
    const still = await captureStill(request);
    const data = nativeImage.createFromBuffer(Buffer.from(still.png)).toBitmap();
    return { ...still, bitmap: { data, width: still.width, height: still.height } };
  };

  const center = screen.dipToScreenPoint({
    x: Math.round(display.bounds.x + area.x + area.width / 2),
    y: Math.round(display.bounds.y + area.y + area.height / 2),
  });
  const wheel = openWheel(center);
  let stopped = false;
  globalShortcut.register('Escape', () => {
    stopped = true;
  });
  try {
    // Moves the pointer first, so what it highlights is the same in every still.
    await wheel.turn(0);
    await pause(SETTLE_MS);
    const first = await grab();
    const stitcher = createStitcher(first.bitmap);
    const notches = Math.max(1, Math.floor((area.height * 0.6) / NOTCH));
    const expected = notches * NOTCH * (first.height / area.height);
    for (let step = 0; step < MAX_STEPS && !stopped && stitcher.height < MAX_HEIGHT; step++) {
      await wheel.turn(notches);
      // Smooth scrolling takes a moment: wait for two stills alike (an animation never settles).
      await pause(SETTLE_MS);
      let still = await grab();
      for (let i = 0; i < SETTLE_TRIES; i++) {
        await pause(SETTLE_MS);
        const again = await grab();
        const settled = findScroll(still.bitmap, again.bitmap, 0)?.shift === 0;
        still = again;
        if (settled) {
          break;
        }
      }
      if (!stitcher.add(still.bitmap, expected)) {
        break;
      }
    }
    const { data, width, height } = stitcher.finish();
    const kept = Math.min(height, MAX_HEIGHT);
    const image = nativeImage.createFromBitmap(
      Buffer.from(data.buffer, data.byteOffset, width * kept * 4),
      { width, height: kept },
    );
    log.info('[screenshot] scrolled', { height: kept, stopped });
    return {
      kind: 'area',
      png: image.toPNG(),
      width,
      height: kept,
      scaleFactor: first.scaleFactor,
    };
  } finally {
    globalShortcut.unregister('Escape');
    wheel.close();
  }
}
