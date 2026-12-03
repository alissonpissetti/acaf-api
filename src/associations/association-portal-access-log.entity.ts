import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type AssociationPortalAccessEventType = 'login' | 'portal_view';

@Entity('association_portal_access_logs')
@Index('idx_assoc_portal_log_association_created', ['associationId', 'createdAt'])
export class AssociationPortalAccessLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'association_id', type: 'uuid' })
  associationId: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'user_name', type: 'varchar', length: 160, nullable: true })
  userName: string | null;

  @Column({ name: 'user_email', type: 'varchar', length: 320, nullable: true })
  userEmail: string | null;

  @Column({ name: 'event_type', type: 'varchar', length: 32 })
  eventType: AssociationPortalAccessEventType;

  @Column({ name: 'event_label', type: 'varchar', length: 200 })
  eventLabel: string;

  @Column({ name: 'ip_address', type: 'varchar', length: 64, nullable: true })
  ipAddress: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 500, nullable: true })
  userAgent: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}