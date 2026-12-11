import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('acaf_health_professionals')
@Index(['userId'], { unique: true })
export class HealthProfessional {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'display_name', type: 'varchar', length: 255 })
  displayName: string;

  @Column({ type: 'text', nullable: true })
  bio: string | null;

  /** Especialidades (nomes ou ids do catálogo health). */
  @Column({ name: 'specialties_json', type: 'text', nullable: true })
  specialtiesJson: string | null;

  @Column({ name: 'photo_path', type: 'varchar', length: 512, nullable: true })
  photoPath: string | null;

  /** Listagem individual no app (autônomo ou cartão próprio). */
  @Column({ name: 'public_listing', type: 'boolean', default: true })
  publicListing: boolean;

  /**
   * Rede «marca» do profissional autônomo (movlyVertical health).
   * Preenchido no onboarding solo; profissionais só em clínicas podem ficar nulos.
   */
  @Column({ name: 'solo_network_id', type: 'varchar', length: 128, nullable: true })
  soloNetworkId: string | null;

  @Column({ name: 'solo_unit_id', type: 'varchar', length: 64, nullable: true })
  soloUnitId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;
}