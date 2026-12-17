import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** `manager` = gestor completo da clínica; `secretary` = equipe administrativa (agenda/pacientes). */
export type ClinicAccessRole = 'manager' | 'secretary';

export const CLINIC_ACCESS_ROLE_MANAGER: ClinicAccessRole = 'manager';
export const CLINIC_ACCESS_ROLE_SECRETARY: ClinicAccessRole = 'secretary';

@Entity('acaf_clinic_manager_access')
@Index(['networkId', 'userId'], { unique: true })
export class ClinicManagerAccess {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'network_id', type: 'varchar', length: 128 })
  networkId: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** Papel na clínica. Linhas antigas assumem `manager` (default da coluna). */
  @Column({ name: 'role', type: 'varchar', length: 16, default: 'manager' })
  role: ClinicAccessRole;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;
}
