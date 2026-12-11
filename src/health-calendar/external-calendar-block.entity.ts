import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('acaf_external_calendar_blocks')
@Index(['connectionId', 'externalEventId'], { unique: true })
@Index(['professionalUserId', 'startAt'])
export class ExternalCalendarBlock {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'connection_id', type: 'uuid' })
  connectionId: string;

  @Column({ name: 'professional_user_id', type: 'uuid' })
  professionalUserId: string;

  @Column({ name: 'external_event_id', type: 'varchar', length: 512 })
  externalEventId: string;

  @Column({ name: 'start_at', type: 'datetime' })
  startAt: Date;

  @Column({ name: 'end_at', type: 'datetime' })
  endAt: Date;

  @Column({ type: 'varchar', length: 512, nullable: true })
  title: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 512, nullable: true })
  location: string | null;

  @Column({ type: 'varchar', length: 16 })
  source: 'google' | 'ical';

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;
}