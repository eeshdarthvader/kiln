/** True when the request's bearer token matches the configured one. */
export function isAuthorized(header, expected) {
  const token = (header ?? '').replace(/^Bearer /, '');
  return token === expected;
}
