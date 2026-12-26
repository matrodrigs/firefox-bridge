export function errorInfo(error: unknown) {
  const source = error && typeof error === 'object' ? error : {};
  const message =
    'message' in source && typeof source.message === 'string'
      ? source.message
      : String(error ?? 'The operation did not return a valid result.');
  const code = 'code' in source && typeof source.code === 'string' ? source.code : undefined;
  const details =
    'details' in source && source.details && typeof source.details === 'object'
      ? source.details
      : undefined;
  return { code, message, details };
}
