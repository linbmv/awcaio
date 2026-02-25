export class AppError extends Error {
  constructor({ message, statusCode = 500, code = 'APP_ERROR', metadata = {}, severity = 'error' } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.status = statusCode;
    this.code = code;
    this.metadata = metadata;
    this.severity = severity;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message, metadata = {}) {
    super({
      message,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      metadata,
      severity: 'warn'
    });
  }
}

export class AuthError extends AppError {
  constructor(message = '未授权', metadata = {}) {
    super({
      message,
      statusCode: 401,
      code: 'AUTH_ERROR',
      metadata,
      severity: 'warn'
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = '未找到资源', metadata = {}) {
    super({
      message,
      statusCode: 404,
      code: 'NOT_FOUND',
      metadata,
      severity: 'warn'
    });
  }
}

export class WhatsAppError extends AppError {
  constructor(message, metadata = {}) {
    super({
      message,
      statusCode: 503,
      code: 'WHATSAPP_ERROR',
      metadata,
      severity: 'error'
    });
  }
}