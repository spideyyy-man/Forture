import { Container, Graphics, Text } from 'pixi.js';
import { useStore } from '../../../store';
import type { PixiEffect, PixiEffectUpdater } from '../../pixi/types';
import { createLocalMsaaFilter } from '../../pixi/edgeSmoothing';
import type { CaptionSegment, CaptionSettings } from '../../../types';

/** The line to show. It stays up a little after its last word, so a quick "Yes." can be read. */
export function findActiveSegment(segments: CaptionSegment[], t: number): CaptionSegment | null {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid].start <= t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const seg = segments[lo - 1];
  return seg && t <= Math.max(seg.end + 0.3, seg.start + 0.8) ? seg : null;
}

/** Grows as a word is spoken, settles a little larger, and lets go when the next one starts. */
export function popScale(sinceStart: number, sinceNext: number): number {
  if (sinceStart < 0) {
    return 1;
  }
  const up = Math.min(1, sinceStart / 0.08);
  const settle = Math.min(1, Math.max(0, (sinceStart - 0.08) / 0.12));
  const held = Math.min(1, Math.max(0, 1 - sinceNext / 0.1));
  return 1 + (0.2 * up - 0.1 * settle) * held;
}

/** Without the words whose footage has been cut out of the video. */
export function keptWords(
  segment: CaptionSegment,
  media: readonly { sourceStart: number; sourceEnd: number }[],
): CaptionSegment | null {
  const words = segment.words.filter((w) => {
    const middle = (w.start + w.end) / 2;
    return (
      media.length === 0 || media.some((m) => middle >= m.sourceStart && middle <= m.sourceEnd)
    );
  });
  if (words.length === segment.words.length) {
    return segment;
  }
  return words.length === 0
    ? null
    : { ...segment, words, text: words.map((w) => w.word.trim()).join(' ') };
}

/** The few words around the one being spoken. */
export function kineticPage(
  segment: CaptionSegment,
  t: number,
  size = 3,
  upperCase = true,
): CaptionSegment {
  let last = 0;
  segment.words.forEach((w, i) => {
    if (w.start <= t) {
      last = i;
    }
  });
  const from = last - (last % size);
  const words = segment.words.slice(from, from + size).map((w) => {
    const word = w.word.trim();
    return { ...w, word: upperCase ? word.toLocaleUpperCase() : word };
  });
  return { ...segment, words, text: words.map((w) => w.word).join(' ') };
}

/** White for a colour that is still being typed: Pixi throws on one it cannot read. */
function hexToNumber(hex: string): number {
  return /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0xffffff;
}

function styleKey(s: CaptionSettings): string {
  return `${s.fontFamily}|${s.fontScale}|${s.bold}|${s.italic}|${s.textColor}|${s.highlightColor}|${s.textOpacity}|${s.backgroundEnabled}|${s.backgroundColor}|${s.backgroundOpacity}|${s.backgroundRadius}|${s.position}|${s.kinetic}`;
}

export const captionsPixiEffect: PixiEffect<null> = {
  id: 'captions',

  analyze() {
    return null;
  },

  setup(_data, _allData, scene): PixiEffectUpdater {
    const container = new Container();
    container.eventMode = 'none';
    container.visible = false;

    const background = new Graphics();
    background.eventMode = 'none';

    // Per-word text objects live in this container
    const wordContainer = new Container();
    wordContainer.eventMode = 'none';

    container.addChild(background, wordContainer);
    if (scene.edgeSmoothing === 'shader') {
      // No canvas MSAA: the pill's rounded ends get MSAA of their own.
      container.filters = [createLocalMsaaFilter()];
    }
    scene.overlayContainer.addChild(container);

    let lastText = '';
    let lastCanvasW = 0;
    let lastCanvasH = 0;
    let lastStyleKey = '';
    let lastActiveWordIdx = -2; // -2 = uninitialized sentinel

    // Cached layout so color-only updates skip geometry recalculation
    let cachedBgY = 0;
    let cachedBgH = 0;
    let cachedWordXOffsets: number[] = [];

    return (t) => {
      const { captions } = useStore.getState();
      if (!captions.captionsEnabled || captions.segments.length === 0) {
        container.visible = false;
        return;
      }

      const found = findActiveSegment(captions.segments, t);
      const active = found && keptWords(found, useStore.getState().mediaSegments);
      if (!active) {
        container.visible = false;
        lastActiveWordIdx = -2;
        return;
      }
      const canvasWidth = scene.app.renderer.width - 2 * scene.app.stage.x;
      const canvasHeight = scene.app.renderer.height - 2 * scene.app.stage.y;
      const vertical = canvasHeight > canvasWidth;
      // A whole line does not fit across a vertical video, so it goes by a few words at a time.
      const segment = captions.kinetic
        ? kineticPage(active, t)
        : vertical
          ? kineticPage(active, t, 5, false)
          : active;

      const fontSize = Math.round(
        // Relative to the picture only, so the preview and every export size look the same.
        Math.min(canvasHeight * 0.045, canvasWidth * 0.06) *
          captions.fontScale *
          (captions.kinetic ? 1.4 : 1),
      );
      const text = segment.text;
      const currentStyleKey = styleKey(captions);

      const layoutDirty =
        text !== lastText ||
        canvasWidth !== lastCanvasW ||
        canvasHeight !== lastCanvasH ||
        currentStyleKey !== lastStyleKey;

      if (layoutDirty) {
        const padX = Math.round(fontSize * 0.8);
        const padY = Math.round(fontSize * 0.45);
        // Short-video apps cover the bottom of a vertical video with their own buttons.
        const bottomMargin = Math.round(canvasHeight * (vertical ? 0.2 : 0.07));

        // Sync word Text pool size
        while (wordContainer.children.length > segment.words.length) {
          wordContainer.removeChildAt(wordContainer.children.length - 1);
        }
        while (wordContainer.children.length < segment.words.length) {
          const wt = new Text({ text: '', style: {} });
          wt.anchor.set(0, 0.5);
          wt.eventMode = 'none';
          wordContainer.addChild(wt);
        }

        // Apply typography and measure each word
        let totalWidth = 0;
        const wordWidths: number[] = [];

        segment.words.forEach((word, i) => {
          const wt = wordContainer.children[i] as Text;
          wt.style.fontSize = fontSize;
          wt.style.fontFamily = `${captions.fontFamily}, system-ui, ui-sans-serif, sans-serif`;
          wt.style.fontWeight = captions.bold ? '600' : '400';
          wt.style.fontStyle = captions.italic ? 'italic' : 'normal';
          wt.style.stroke = captions.kinetic
            ? { color: 0x000000, width: fontSize * 0.18, join: 'round' }
            : { width: 0 };
          wt.anchor.set(captions.kinetic ? 0.5 : 0, 0.5);
          wt.scale.set(1);
          // Trailing space on all but last word keeps inter-word spacing natural
          const last = i === segment.words.length - 1;
          wt.text = last || captions.kinetic ? word.word : `${word.word} `;
          // Kinetic words grow as they are spoken, so they sit further apart
          const gap = captions.kinetic && !last ? fontSize * 0.5 : 0;
          wordWidths.push(wt.width + gap);
          totalWidth += wt.width + gap;
        });

        const bgW = totalWidth + padX * 2;
        const bgH = Math.round(fontSize * 1.4) + padY * 2;
        const bgX = (canvasWidth - bgW) / 2;

        const bgY = (() => {
          if (captions.position === 'top') {
            return bottomMargin;
          }
          if (captions.position === 'center') {
            return (canvasHeight - bgH) / 2;
          }
          return canvasHeight - bgH - bottomMargin;
        })();

        // Cache layout for color-only updates
        cachedBgY = bgY;
        cachedBgH = bgH;
        cachedWordXOffsets = [];
        let wx = bgX + padX;
        wordWidths.forEach((w) => {
          cachedWordXOffsets.push(wx);
          wx += w;
        });

        // Draw background pill
        background.clear();
        if (captions.backgroundEnabled) {
          const radius = Math.min(
            (captions.backgroundRadius * Math.min(canvasWidth, canvasHeight)) / 1080,
            bgH / 2,
          );
          background.roundRect(bgX, bgY, bgW, bgH, radius);
          background.fill({
            color: hexToNumber(captions.backgroundColor),
            alpha: captions.backgroundOpacity / 100,
          });
        }

        // A line wider than the picture (vertical video) shrinks around its centre
        const fit = Math.min(1, (canvasWidth * 0.92) / bgW);
        container.scale.set(fit);
        container.position.set((canvasWidth / 2) * (1 - fit), (bgY + bgH / 2) * (1 - fit));

        // Set word positions
        segment.words.forEach((_, i) => {
          const wt = wordContainer.children[i] as Text;
          wt.x = cachedWordXOffsets[i] + (captions.kinetic ? wt.width / 2 : 0);
          wt.y = cachedBgY + cachedBgH / 2;
        });

        lastText = text;
        lastCanvasW = canvasWidth;
        lastCanvasH = canvasHeight;
        lastStyleKey = currentStyleKey;
        lastActiveWordIdx = -2; // force color refresh after layout rebuild
      }

      // Update word colors — only when the active word index changes
      // The last word begun, so a breath between words doesn't make the line flicker.
      const activeWordIdx = segment.words.findLastIndex((w) => w.start <= t);

      if (activeWordIdx !== lastActiveWordIdx) {
        const baseAlpha = captions.textOpacity / 100;

        segment.words.forEach((_, i) => {
          if (i >= wordContainer.children.length) {
            return;
          }
          const wt = wordContainer.children[i] as Text;

          if (activeWordIdx === -1) {
            // No word currently active — all fully visible
            wt.style.fill = hexToNumber(captions.textColor);
            wt.alpha = baseAlpha;
          } else if (i === activeWordIdx) {
            wt.style.fill = hexToNumber(captions.highlightColor);
            wt.alpha = baseAlpha;
          } else if (i < activeWordIdx) {
            // Already spoken
            wt.style.fill = hexToNumber(captions.textColor);
            wt.alpha = baseAlpha;
          } else {
            // Not yet spoken
            wt.style.fill = hexToNumber(captions.textColor);
            wt.alpha = baseAlpha * 0.4;
          }
        });

        lastActiveWordIdx = activeWordIdx;
      }

      if (captions.kinetic) {
        segment.words.forEach((word, i) => {
          const next = segment.words[i + 1];
          (wordContainer.children[i] as Text).scale.set(
            popScale(t - word.start, next ? t - next.start : 0),
          );
        });
      }

      container.visible = true;
    };
  },
};
