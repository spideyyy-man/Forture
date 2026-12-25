import { mapSourceTimeToTimelineTime } from '../../helpers/segments';
import { Container, Graphics, Text } from 'pixi.js';
import { useStore } from '../../../store';
import type { PixiEffect, PixiEffectUpdater, PixiScene } from '../../pixi/types';
import { createLocalMsaaFilter } from '../../pixi/edgeSmoothing';
import type { TextClip } from '../../../types';

const REFERENCE_HEIGHT = 1080;

/** White for a colour that is still being typed: Pixi throws on one it cannot read. */
function hexToNumber(hex: string): number {
  return /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0xffffff;
}

function computeAlpha(clip: TextClip, t: number): number {
  let alphaIn = 1;
  let alphaOut = 1;

  if (clip.animationIn !== 'none') {
    alphaIn = Math.min(1, (t - clip.start) / Math.max(clip.animationInDuration, 0.001));
  }
  if (clip.animationOut !== 'none') {
    alphaOut = Math.min(1, (clip.end - t) / Math.max(clip.animationOutDuration, 0.001));
  }

  return Math.min(alphaIn, alphaOut);
}

/** Slides in to its place and out of it, each in the direction its name says. */
export function computeSlideOffset(clip: TextClip, t: number, scale: number): number {
  const left = (since: number, duration: number) =>
    1 - Math.min(1, Math.max(0, since / Math.max(duration, 0.001)));
  const entering = left(t - clip.start, clip.animationInDuration) ** 3;
  const leaving = left(clip.end - t, clip.animationOutDuration) ** 3;
  let offset = 0;
  if (clip.animationIn === 'slide-up') {
    offset += entering;
  } else if (clip.animationIn === 'slide-down') {
    offset -= entering;
  }
  if (clip.animationOut === 'slide-up') {
    offset -= leaving;
  } else if (clip.animationOut === 'slide-down') {
    offset += leaving;
  }
  return offset * 20 * scale;
}

let _sharedCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (!_sharedCtx) {
    const canvas = document.createElement('canvas');
    _sharedCtx = canvas.getContext('2d');
  }
  return _sharedCtx;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

interface ClipNode {
  container: Container;
  bg: Graphics;
  label: Text;
  ul: Graphics;
}

export const textPixiEffect: PixiEffect<null> = {
  id: 'text',

  analyze() {
    return null;
  },

  setup(_data, _allData, scene: PixiScene): PixiEffectUpdater {
    const root = new Container();
    root.eventMode = 'none';
    scene.overlayContainer.addChild(root);

    const nodes = new Map<string, ClipNode>();

    return (sourceTime) => {
      const { textClips, mediaSegments } = useStore.getState();
      // Clips are placed in timeline time; the renderer hands us video time.
      const t = mapSourceTimeToTimelineTime(mediaSegments, sourceTime) ?? sourceTime;

      const canvasWidth = scene.app.renderer.width - 2 * scene.app.stage.x;
      const canvasHeight = scene.app.renderer.height - 2 * scene.app.stage.y;
      const scale = canvasHeight / REFERENCE_HEIGHT;

      const activeIds = new Set(
        textClips.filter((c) => t >= c.start && t <= c.end).map((c) => c.id),
      );

      // Destroy nodes for clips that no longer exist at all
      for (const [id, node] of nodes) {
        if (!textClips.some((c) => c.id === id)) {
          root.removeChild(node.container);
          node.container.destroy({ children: true });
          nodes.delete(id);
        }
      }

      for (const clip of textClips) {
        if (!activeIds.has(clip.id)) {
          const node = nodes.get(clip.id);
          if (node) {
            node.container.visible = false;
          }
          continue;
        }

        const alpha = computeAlpha(clip, t);
        const slideOffset = computeSlideOffset(clip, t, scale);
        const fontSize = Math.round(clip.fontSize * scale);

        let node = nodes.get(clip.id);
        if (!node) {
          const container = new Container();
          container.eventMode = 'none';
          const bg = new Graphics();
          bg.eventMode = 'none';
          const label = new Text({ text: '', style: { fill: 0xffffff, fontSize } });
          label.eventMode = 'none';
          const ul = new Graphics();
          ul.eventMode = 'none';
          container.addChild(bg, label, ul);
          if (scene.edgeSmoothing === 'shader') {
            // No canvas MSAA: the background's rounded corners get MSAA of their own.
            container.filters = [createLocalMsaaFilter()];
          }
          root.addChild(container);
          node = { container, bg, label, ul };
          nodes.set(clip.id, node);
        }

        const { container, bg, label, ul } = node;
        container.visible = true;
        container.alpha = alpha;

        // Update text style
        label.style.fontSize = fontSize;
        label.style.fontFamily = `${clip.fontFamily}, sans-serif`;
        label.style.fontWeight = clip.bold ? 'bold' : 'normal';
        label.style.fontStyle = clip.italic ? 'italic' : 'normal';
        label.style.fill = { color: hexToNumber(clip.color), alpha: clip.colorOpacity / 100 };
        label.style.align = clip.align;
        label.style.wordWrap = true;
        label.style.breakWords = true;
        label.style.wordWrapWidth = clip.width * canvasWidth;
        label.style.lineHeight = Math.round(fontSize * 1.35);
        label.text = clip.content;

        const originX = clip.x * canvasWidth;
        const originY = clip.y * canvasHeight + slideOffset;

        const pad = Math.round(clip.backgroundPadding * scale);
        const radius = Math.round(clip.backgroundRadius * scale);
        const bgW = clip.width * canvasWidth + pad * 2;
        const bgH = clip.height !== undefined ? clip.height * canvasHeight : label.height + pad * 2;
        const bgX = originX - pad;

        const innerH = bgH - pad * 2;
        const va = clip.verticalAlign ?? 'top';
        const textOffsetY =
          va === 'middle'
            ? (innerH - label.height) / 2
            : va === 'bottom'
              ? innerH - label.height
              : 0;
        const textStartY = originY + textOffsetY;

        label.x =
          clip.align === 'center'
            ? originX + (clip.width * canvasWidth) / 2
            : clip.align === 'right'
              ? originX + clip.width * canvasWidth
              : originX;
        label.y = textStartY;
        label.anchor.x = clip.align === 'center' ? 0.5 : clip.align === 'right' ? 1 : 0;
        label.anchor.y = 0;

        bg.clear();
        bg.roundRect(bgX, originY - pad, bgW, bgH, radius);
        bg.fill({
          color: hexToNumber(clip.backgroundColor),
          alpha: clip.backgroundOpacity / 100,
        });

        ul.clear();
        if (clip.underline) {
          const mCtx = getMeasureCtx();
          if (mCtx) {
            const fontStyle = [
              clip.italic ? 'italic' : '',
              clip.bold ? 'bold' : '',
              `${fontSize}px`,
              `${clip.fontFamily}, sans-serif`,
            ]
              .filter(Boolean)
              .join(' ');
            mCtx.font = fontStyle;

            const maxWidth = clip.width * canvasWidth;
            const lineHeight = fontSize * 1.35;
            const lines = wrapLines(mCtx, clip.content, maxWidth);
            const decorH = Math.max(1, Math.round(fontSize * 0.07));
            const decorColor = hexToNumber(clip.color);
            const decorAlpha = clip.colorOpacity / 100;

            for (let i = 0; i < lines.length; i++) {
              const lineWidth = mCtx.measureText(lines[i]).width;
              const lineY = textStartY + i * lineHeight;
              const decorX =
                clip.align === 'center'
                  ? label.x - lineWidth / 2
                  : clip.align === 'right'
                    ? label.x - lineWidth
                    : label.x;

              ul.rect(decorX, lineY + fontSize + 1, lineWidth, decorH);
              ul.fill({ color: decorColor, alpha: decorAlpha });
            }
          }
        }
      }
    };
  },
};
