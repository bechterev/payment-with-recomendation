import 'reflect-metadata';
import { Logger, type NestApplicationOptions } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';
import { systemClock } from './shared/clock.js';
import { AppLogger } from './shared/observability/app-logger.js';
import { stdoutSink } from './shared/observability/request-observer.js';

const config = loadConfig(process.env);
// rawBody: the webhook signature is computed over the exact bytes received.
// logger: Nest's own messages (start-up, the assistant's run line, unhandled errors) as JSON too.
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest's options type extends a class that only has plain fields
const options: NestApplicationOptions = {
  rawBody: true,
  logger: new AppLogger(stdoutSink, systemClock),
};
const app = await NestFactory.create(AppModule.register(config), options);
app.enableShutdownHooks();
await app.listen(config.port);
new Logger('Bootstrap').log(`listening on :${String(config.port)}`);
