import {
  createParamDecorator,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';

/** Turns a request into the id of the authenticated user, or undefined when it proves nothing. */
export type Authenticator = (request: Request) => string | undefined;
export const AUTHENTICATOR = Symbol('AUTHENTICATOR');

interface AuthedRequest extends Request {
  userId?: string;
}

/**
 * Every protected route goes through here. The user id comes ONLY from the authenticator
 * (production: a verified bearer token, see bearer-authenticator.ts); business code receives it
 * through `@CurrentUserId()` and never from the body, the query or a header it reads itself.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AUTHENTICATOR) private readonly authenticate: Authenticator) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const userId = this.authenticate(request);
    if (userId === undefined) throw new UnauthorizedException();
    request.userId = userId;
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
