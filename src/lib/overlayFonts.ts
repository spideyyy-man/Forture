/** Fonts every Windows PC and Mac has, so a pick in the list always changes the text. */
const OVERLAY_FONTS = [
  'system-ui',
  'Arial',
  'Arial Black',
  'Courier New',
  'Georgia',
  'Impact',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
];

/** The list, plus the font a saved project already uses. */
export const overlayFonts = (current: string) =>
  OVERLAY_FONTS.includes(current) ? OVERLAY_FONTS : [current, ...OVERLAY_FONTS];
