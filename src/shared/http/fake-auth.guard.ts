import {
  createParamDecorator,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';

/**
 * LEARNING STAND-IN for authentication: trusts the `x-user-id` header.
 * Never ship this: replace it with real authentication (e.g. verified JWT) that sets the same
 * `userId`. Business code only ever receives the id through `@CurrentUserId()`.
 */
interface AuthedRequest extends Request {
  userId?: string;
}

const userIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/)
  // `system:*` ids belong to internal actors (e.g. the payment provider); a caller must never be one.
  .refine((id) => !id.startsWith('system:'));

@Injectable()
export class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const parsed = userIdSchema.safeParse(request.headers['x-user-id']);
    if (!parsed.success) throw new UnauthorizedException();
    request.userId = parsed.data;
    return true;
  }
}

export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const userId = context.switchToHttp().getRequest<AuthedRequest>().userId;
    if (userId === undefined) throw new UnauthorizedException();
    return userId;
  },
);
