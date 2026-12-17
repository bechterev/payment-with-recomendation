import { Module } from '@nestjs/common';
import { RevocationController } from './revocation.controller.js';

/** The routes that end sessions. Needs REVOCATION_STORE, AuthGuard's AUTHENTICATOR and RATE_LIMITER. */
@Module({ controllers: [RevocationController] })
export class RevocationModule {}
