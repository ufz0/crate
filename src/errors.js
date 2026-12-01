export class HttpError extends Error {
  constructor(status, message, { title, hint } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.title = title;
    this.hint = hint;
  }
}

export function notFound(message = 'There is nothing at that address.') {
  return new HttpError(404, message, { title: 'Not found' });
}
