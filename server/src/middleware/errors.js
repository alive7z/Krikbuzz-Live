export function notFoundHandler(req, res, next) {
  const err = new Error('Not found');
  err.status = 404;
  next(err);
}

// Single Express error handler: always returns {"error":"message"}, never a stack trace.
export function errorHandler(err, req, res, _next) {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON' });
  }

  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({ error: 'Request body too large' });
  }

  const rawStatus = Number(err?.status ?? err?.statusCode ?? 500);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;

  if (status >= 500) {
    console.error(err);
    return res.status(status).json({ error: 'Internal server error' });
  }

  const message = typeof err?.message === 'string' && err.message.trim()
    ? err.message
    : 'Request failed';

  return res.status(status).json({ error: message });
}
