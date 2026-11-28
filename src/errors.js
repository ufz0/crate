export class HttpError extends Error {
  constructor(status, message, { title, hint, expose = true } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.title = title;
    this.hint = hint;
    this.expose = expose;
  }
}

export function notFound(message = 'There is nothing at that address.') {
  return new HttpError(404, message, { title: 'Not found' });
}

export function forbidden(message = 'You cannot do that.') {
  return new HttpError(403, message, { title: 'Not allowed' });
}
