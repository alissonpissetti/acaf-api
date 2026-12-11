import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ModalitiesService } from './modalities.service';

const HEALTH_SPECIALTY_SEED = [
  'Nutrição',
  'Psicologia',
  'Fisioterapia',
  'Medicina',
  'Enfermagem',
  'Fonoaudiologia',
  'Personal Trainer',
] as const;

/**
 * Garante coluna `catalog` em `acaf_modalities`, backfill wellness e índice (name, catalog).
 */
@Injectable()
export class ModalityCatalogMigrationService implements OnModuleInit {
  private readonly logger = new Logger(ModalityCatalogMigrationService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly modalities: ModalitiesService,
  ) {}

  async onModuleInit() {
    if (!(await this.tableExists('acaf_modalities'))) return;

    await this.ensureCatalogColumn();
    await this.backfillWellnessCatalog();
    await this.migrateUniqueIndex();
    await this.seedHealthSpecialtiesIfEmpty();
  }

  private async tableExists(name: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1`,
      [name],
    );
    return rows.length > 0;
  }

  private async columnExists(table: string, column: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1`,
      [table, column],
    );
    return rows.length > 0;
  }

  private async indexExists(table: string, indexName: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
      [table, indexName],
    );
    return rows.length > 0;
  }

  private async ensureCatalogColumn() {
    if (await this.columnExists('acaf_modalities', 'catalog')) return;

    await this.dataSource.query(`
      ALTER TABLE acaf_modalities
      ADD COLUMN catalog VARCHAR(16) NOT NULL DEFAULT 'wellness' AFTER name
    `);
    this.logger.log('Coluna acaf_modalities.catalog criada (default wellness).');
  }

  private async backfillWellnessCatalog() {
    const result = await this.dataSource.query(`
      UPDATE acaf_modalities
      SET catalog = 'wellness'
      WHERE catalog IS NULL OR catalog = '' OR catalog NOT IN ('wellness', 'health')
    `);
    const changed = Number(result?.affectedRows ?? result?.changedRows ?? 0);
    if (changed > 0) {
      this.logger.log(`Backfill catalog=wellness em ${changed} linha(s) de acaf_modalities.`);
    }
  }

  private async migrateUniqueIndex() {
    if (await this.indexExists('acaf_modalities', 'UQ_acaf_modalities_name')) {
      await this.dataSource.query(`ALTER TABLE acaf_modalities DROP INDEX UQ_acaf_modalities_name`);
      this.logger.log('Índice legado UQ_acaf_modalities_name removido.');
    }

    if (!(await this.indexExists('acaf_modalities', 'UQ_acaf_modalities_name_catalog'))) {
      await this.dataSource.query(`
        ALTER TABLE acaf_modalities
        ADD CONSTRAINT UQ_acaf_modalities_name_catalog UNIQUE (name, catalog)
      `);
      this.logger.log('Índice UQ_acaf_modalities_name_catalog criado.');
    }
  }

  private async seedHealthSpecialtiesIfEmpty() {
    const [{ cnt }] = await this.dataSource.query(
      `SELECT COUNT(*) AS cnt FROM acaf_modalities WHERE catalog = 'health'`,
    );
    if (Number(cnt) > 0) return;

    let added = 0;
    for (const name of HEALTH_SPECIALTY_SEED) {
      try {
        await this.modalities.create(name, 'health');
        added += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Seed especialidade "${name}" ignorada: ${message}`);
      }
    }
    if (added > 0) {
      this.logger.log(`Catálogo health: ${added} especialidade(s) iniciais cadastradas.`);
    }
  }
}