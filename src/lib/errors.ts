/**
 * Uniform error envelope: { error: { code, message, details, requestId } }.
 * Throw AppError anywhere; the error middleware serialises it.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const errors = {
  badRequest: (message = 'Bad request', details?: unknown) =>
    new AppError(400, 'BAD_REQUEST', message, details),
  unauthorized: (message = 'Unauthorized') => new AppError(401, 'UNAUTHORIZED', message),
  forbidden: (message = 'Forbidden') => new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'Not found') => new AppError(404, 'NOT_FOUND', message),
  conflict: (message = 'Conflict', details?: unknown) =>
    new AppError(409, 'CONFLICT', message, details),
  unprocessable: (message = 'Unprocessable entity', details?: unknown) =>
    new AppError(422, 'UNPROCESSABLE', message, details),
  internal: (message = 'Internal server error') => new AppError(500, 'INTERNAL', message),
};
