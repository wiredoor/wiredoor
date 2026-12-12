const forbiddenChars = new RegExp(`[\\s"'\`;&<>\\\\{}#]|[\\x00-\\x1F\\x7F]`);

export const isValidAuthBypassRoute = (route: string): boolean => {
  if (forbiddenChars.test(route)) return false;
  if (route.startsWith('/')) return true;
  if (!route.startsWith('^')) return false;

  try {
    new RegExp(route);
    return true;
  } catch {
    return false;
  }
};
