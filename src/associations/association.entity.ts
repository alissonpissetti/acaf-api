import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('associations')
@Index('uq_associations_slug', ['slug'], { unique: true })
export class Association {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64 })
  slug: string;

  @Column({ type: 'varchar', length: 160 })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  @Column({ name: 'portal_public_url', type: 'varchar', length: 500, nullable: true })
  portalPublicUrl: string | null;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @Column({
    name: 'member_consult_api_base_url',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  memberConsultApiBaseUrl: string | null;

  @Column({ name: 'member_consult_api_key', type: 'text', nullable: true })
  memberConsultApiKey: string | null;

  @Column({ name: 'member_consult_auto_sync_enabled', type: 'boolean', default: false })
  memberConsultAutoSyncEnabled: boolean;

  @Column({ name: 'member_consult_auto_sync_last_run_at', type: 'datetime', nullable: true })
  memberConsultAutoSyncLastRunAt: Date | null;

  @Column({ name: 'member_consult_auto_sync_last_summary', type: 'text', nullable: true })
  memberConsultAutoSyncLastSummary: string | null;

  /** Último «desde» efetivo da listagem (AAAA-MM-DD) após prévia/aplicação com catálogo. */
  @Column({
    name: 'member_consult_catalog_list_desde',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  memberConsultCatalogListDesde: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
