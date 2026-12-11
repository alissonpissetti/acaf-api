import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('acaf_job_definitions')
export class JobDefinition {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id!: string;

  @Column({ type: 'varchar', length: 160 })
  name!: string;

  @Column({ type: 'text' })
  description!: string;

  @Column({ type: 'varchar', length: 32 })
  category!: 'cron' | 'manual';

  @Column({ type: 'int', nullable: true })
  intervalMs!: number | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  envFlag!: string | null;

  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  @UpdateDateColumn({ type: 'datetime', precision: 6 })
  updatedAt!: Date;
}