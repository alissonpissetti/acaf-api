import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type ClinicProfessionalLinkStatus = 'pending' | 'active' | 'removed';

@Entity('acaf_clinic_professional_links')
@Index(['networkId', 'professionalId'], { unique: true })
export class ClinicProfessionalLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'network_id', type: 'varchar', length: 128 })
  networkId: string;

  @Column({ name: 'professional_id', type: 'uuid' })
  professionalId: string;

  /** Unidade operacional no store JSON (agenda, diárias). */
  @Column({ name: 'unit_id', type: 'varchar', length: 64 })
  unitId: string;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: ClinicProfessionalLinkStatus;

  @Column({ name: 'visible_in_app', type: 'boolean', default: true })
  visibleInApp: boolean;

  @Column({ name: 'daily_pass_price', type: 'decimal', precision: 10, scale: 2, nullable: true })
  dailyPassPrice: string | null;

  @Column({ name: 'removed_at', type: 'datetime', nullable: true })
  removedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;
}