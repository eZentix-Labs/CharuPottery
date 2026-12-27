/**
 * Remembering where the customer was, so sign-in / sign-up can send them back.
 * The page is carried in the router state as `from`.
 */
const AUTH_PAGES = /^\/(login|register|forgot-password|reset-password)/;

/** Where to go after signing in. Only in-app paths are accepted. */
export function returnPath(location) {
  const from = location.state?.from;
  const path = from?.pathname;
  if (!path || !path.startsWith('/') || path.startsWith('//') || AUTH_PAGES.test(path)) return '/';
  return `${path}${from.search || ''}${from.hash || ''}`;
}

/** Router state for a link to sign-in / sign-up from the current page. */
export function authState(location) {
  // Moving between the sign-in pages keeps the original page.
  if (AUTH_PAGES.test(location.pathname)) return location.state;
  const { pathname, search, hash } = location;
  return { from: { pathname, search, hash } };
}
