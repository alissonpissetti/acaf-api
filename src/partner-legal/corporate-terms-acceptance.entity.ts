import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('acaf_corporate_terms_acceptances')
@Index(['corporateUserId', 'companyId', 'documentId'], { unique: true })
@Index(['corporateUserId', 'companyId', 'slug'])
export class CorporateTermsAcceptance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'corporate_user_id', type: 'uuid' })
  corporateUserId: string;

  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ type: 'varchar', length: 64 })
  slug: string;

  @Column({ name: 'document_id', type: 'uuid' })
  documentId: string;

  @Column({ type: 'int' })
  version: number;

  @CreateDateColumn({ name: 'accepted_at', type: 'datetime' })
  acceptedAt: Date;

  @Column({ name: 'ip_address', type: 'varchar', length: 64, nullable: true })
  ipAddress: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 512, nullable: true })
  userAgent: string | null;

  @Column({ name: 'signed_name', type: 'varchar', length: 256, nullable: true })
  signedName: string | null;

  @Column({ name: 'signed_document', type: 'varchar', length: 32, nullable: true })
  signedDocument: string | null;

  @Column({ name: 'signature_image_base64', type: 'text', nullable: true })
  signatureImageBase64: string | null;

  @Column({ name: 'rendered_html_snapshot', type: 'mediumtext', nullable: true })
  renderedHtmlSnapshot: string | null;
}