import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { DraftExpiredError, DraftNotFoundError } from '../errors.js';

/** Maps the assistant module's expected errors to stable HTTP codes. */
@Catch(DraftNotFoundError, DraftExpiredError)
export class AssistantExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const expired = exception instanceof DraftExpiredError;
    const status = expired ? 410 : 404;
    response.status(status).json({
      statusCode: status,
      code: expired ? 'draft_expired' : 'draft_not_found',
      message: exception.message,
    });
  }
}
