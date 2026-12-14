export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found`);
export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'bad_request', message, details);
export const conflict = (message: string) => new AppError(409, 'conflict', message);
export const preconditionFailed = () =>
  new AppError(412, 'precondition_failed', 'Resource has been modified (If-Match did not match)');
export const unauthorized = () => new AppError(401, 'unauthorized', 'Missing or invalid API key');
