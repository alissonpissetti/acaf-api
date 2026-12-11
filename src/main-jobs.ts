import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JobsAppModule } from './jobs/jobs-app.module';

async function bootstrap() {
  const app = await NestFactory.create(JobsAppModule, { bodyParser: true });

  const express = await import('express');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'ready', method: RequestMethod.GET },
      { path: 'test', method: RequestMethod.GET },
    ],
  });
  app.enableCors();

  // Não usar `PORT` do .env da API REST (8787) — evita conflito em dev com dois processos.
  const port = Number(process.env.JOBS_PORT ?? 8788);
  await app.listen(port);
}
bootstrap();