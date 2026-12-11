import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Controller()
export class JobsHealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Get('health')
  health() {
    return { ok: true, service: 'acaf-jobs' };
  }

  @Get('ready')
  async ready() {
    if (!this.dataSource.isInitialized) {
      throw new ServiceUnavailableException('Banco não inicializado');
    }
    try {
      await this.dataSource.query('SELECT 1');
      return { ok: true };
    } catch {
      throw new ServiceUnavailableException('Banco indisponível');
    }
  }

  @Get('test')
  test() {
    return this.health();
  }
}