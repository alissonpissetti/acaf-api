import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { ModalityCatalog } from './modality-catalog';

@Entity('acaf_modalities')
@Unique('UQ_acaf_modalities_name_catalog', ['name', 'catalog'])
export class Modality {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 120 })
  name: string;

  /** `wellness` = academias; `health` = especialidades movly.saúde */
  @Column({ length: 16, default: 'wellness' })
  catalog: ModalityCatalog;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @Column({ default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
