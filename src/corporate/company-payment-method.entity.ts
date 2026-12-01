import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from './company.entity';

@Entity('acaf_company_payment_methods')
@Index(['companyId', 'isDefault'])
export class CompanyPaymentMethod {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @Column({ name: 'credit_card_token', type: 'varchar', length: 64 })
  creditCardToken: string;

  @Column({ name: 'holder_name', type: 'varchar', length: 120 })
  holderName: string;

  @Column({ name: 'last_four_digits', type: 'char', length: 4 })
  lastFourDigits: string;

  @Column({ type: 'varchar', length: 32, nullable: true })
  brand: string | null;

  @Column({ name: 'expiry_month', type: 'char', length: 2 })
  expiryMonth: string;

  @Column({ name: 'expiry_year', type: 'char', length: 4 })
  expiryYear: string;

  @Column({ name: 'is_default', type: 'boolean', default: false })
  isDefault: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}