/** A project's name as a file name: "4:01 PM" and "a/b" are fine as names, not as files. */
export const toFileName = (name: string): string =>
  name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ')
    .trim();
