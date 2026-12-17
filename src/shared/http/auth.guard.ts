import {
  createParamDecorator,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ForbiddenException } from '@nestjs/common';
import type { Role } from '../auth/jwt.js';

export interface Identity {
  readonly userId: string;
  readonly roles: readonly Role[];
}

/** Turns a request into the authenticated identity, or undefined when it proves nothing. */
export type Authenticator = (
  request: Request,
) => Identity | undefined | Promise<Identity | undefined>;
export const AUTHENTICATOR = Symbol('AUTHENTICATOR');

interface AuthedRequest extends Request {
  userId?: string;
  roles?: readonly Role[];
}

/**
 * Every protected route goes through here. The user id comes ONLY from the authenticator
 * (production: a verified bearer token, see bearer-authenticator.ts); business code receives it
 * through `@CurrentUserId()` and never from the body, the query or a header it reads itself.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AUTHENTICATOR) private readonly authenticate: Authenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    // A failing check (for example the revocation store is down) is an error, never an open door.
    const identity = await this.authenticate(request);
    if (identity === undefined) throw new UnauthorizedException();
    request.userId = identity.userId;
    request.roles = identity.roles;
    return true;
  }
}

const ROLES_KEY = 'required-role';
/** Marks a route that only users with this role may call. Use together with AuthGuard and RolesGuard. */
export const RequireRole = (role: Role): ReturnType<typeof SetMetadata> =>
  SetMetadata(ROLES_KEY, role);

/** Must run after AuthGuard. A route without RequireRole stays open to every signed-in user. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.get<Role | undefined>(ROLES_KEY, context.getHandler());
    if (required === undefined) return true;
    const roles = context.switchToHttp().getRequest<AuthedRequest>().roles ?? [];
    if (!roles.includes(required)) throw new ForbiddenException();
    return true;
  }
}

/** The user the guard authenticated for this request, if it ran. Read-only; for logging. */
export const authenticatedUserId = (request: Request): string | undefined =>
  (request as AuthedRequest).userId;

export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const userId = context.switchToHttp().getRequest<AuthedRequest>().userId;
    if (userId === undefined) throw new UnauthorizedException();
    return userId;
  },
);
