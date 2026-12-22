export const createFramewrightFileUrl = (filePath: string): string =>
  `framewright://local/${encodeURIComponent(filePath)}`;
