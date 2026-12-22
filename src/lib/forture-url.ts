export const createFortureFileUrl = (filePath: string): string =>
  `forture://local/${encodeURIComponent(filePath)}`;
