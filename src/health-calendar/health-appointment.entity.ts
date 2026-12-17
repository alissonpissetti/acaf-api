import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * - confirmed: agendada (aguardando atendimento)
 * - checked_in: atendimento confirmado pela leitura do QR na janela de check-in
 * - no_show: janela de check-in encerrou sem confirmação; pagamento estornado ao paciente
 * - cancelled: cancelada (paciente ou profissional)
 */
export type HealthAppointmentStatus = 'confirmed' | 'cancelled' | 'checked_in' | 'no_show';
export type HealthAppointmentCreatedByRole =
  | 'professional'
  | 'clinic_manager'
  | 'clinic_staff'
  | 'patient_app';

@Entity('acaf_health_appointments')
@Index(['unitId', 'startAt'])
@Index(['professionalUserId', 'startAt'])
export class HealthAppointment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'unit_id', type: 'varchar', length: 64 })
  unitId: string;

  @Column({ name: 'network_id', type: 'varchar', length: 128 })
  networkId: string;

  @Column({ name: 'professional_user_id', type: 'uuid' })
  professionalUserId: string;

  @Column({ name: 'start_at', type: 'datetime' })
  startAt: Date;

  @Column({ name: 'end_at', type: 'datetime' })
  endAt: Date;

  @Column({ type: 'varchar', length: 128, default: '' })
  specialty: string;

  @Column({ name: 'patient_name', type: 'varchar', length: 256 })
  patientName: string;

  @Column({ name: 'patient_phone', type: 'varchar', length: 32, nullable: true })
  patientPhone: string | null;

  /** Usuário Movly já cadastrado (app); não cria conta ao agendar. */
  @Column({ name: 'patient_user_id', type: 'uuid', nullable: true })
  patientUserId: string | null;

  /** Dados para convite futuro quando ainda não há usuário na plataforma. */
  @Column({ name: 'patient_email', type: 'varchar', length: 255, nullable: true })
  patientEmail: string | null;

  @Column({ name: 'patient_cpf', type: 'char', length: 11, nullable: true })
  patientCpf: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'varchar', length: 16, default: 'confirmed' })
  status: HealthAppointmentStatus;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ name: 'created_by_role', type: 'varchar', length: 32 })
  createdByRole: HealthAppointmentCreatedByRole;

  @Column({ name: 'google_event_id', type: 'varchar', length: 256, nullable: true })
  googleEventId: string | null;

  @Column({ name: 'google_calendar_id', type: 'varchar', length: 256, nullable: true })
  googleCalendarId: string | null;

  /** Pagamento avulso Movly (checkout one-time) usado na reserva pelo app. */
  @Column({ name: 'connect_one_time_payment_id', type: 'varchar', length: 64, nullable: true })
  connectOneTimePaymentId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;
}