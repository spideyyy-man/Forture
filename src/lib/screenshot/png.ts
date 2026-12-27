/**
 * Screenshot pixels move between processes as PNG bytes and are shown through
 * blob: URLs, never base64 data: URLs (a third larger, and parsed in one
 * blocking pass).
 */

/**
 * Encodes a canvas as PNG bytes. Not with toBlob: Chromium runs that when the page is idle, and on a
 * busy PC a copy waited up to 7 s for it. toDataURL blocks for about 0.2 s at 4K, but starts at once.
 */
export async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const url = canvas.toDataURL('image/png');
  if (!url.startsWith('data:image/png')) {
    throw new Error('Could not encode the screenshot');
  }
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

/** A blob: URL for PNG bytes. Release it with releaseImageUrl once nothing shows it. */
export function createPngUrl(png: Uint8Array): string {
  return URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
}

/** Frees a URL from createPngUrl; data: URLs need nothing. */
export function releaseImageUrl(url: string | null | undefined): void {
  if (url?.startsWith('blob:')) {
    URL.revokeObjectURL(url);
  }
}
