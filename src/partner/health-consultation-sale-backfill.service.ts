import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HealthAppointment } from '../health-calendar/health-appointment.entity';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import {
  backfillHealthConsultationSaleDetails,
  type HealthConsultationSaleBackfillResult,
  type HealthConsultationSaleLookupRow,
} from './backfillHealthConsultationSaleDetails';
import { normalizeHolderKey } from './checkIn';
import { brDateKeyFromIso } from './gymLocalTime';
import { verticalForUnit } from './movly-vertical';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import { loadStore, updateStore } from './store';
import type { ApiStore } from './types';

@Injectable()
export class HealthConsultationSaleBackfillService implements OnModuleInit {
  private readonly logger = new Logger(HealthConsultationSaleBackfillService.name);
  private running = false;

  constructor(
    private readonly partnerStore: PartnerStorePersistenceService,
    @InjectRepository(HealthAppointment)
    private readonly appointments: Repository<HealthAppointment>,
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
  ) {}

  onModuleInit() {
    void this.run({ createMissingSales: true });
  }

  async run(options?: {
    createMissingSales?: boolean;
  }): Promise<HealthConsultationSaleBackfillResult> {
    if (this.running) {
      return { enriched: 0, created: 0, skippedFitness: 0 };
    }
    this.running = true;

    try {
      await this.partnerStore.whenReady();
      const lookup = await this.buildLookupFromDatabase();
      if (!lookup.length) {
        this.logger.warn(
          'Backfill extrato consultas: nenhum agendamento encontrado no banco (tabela acaf_health_appointments).',
        );
        return { enriched: 0, created: 0, skippedFitness: 0 };
      }

      let result: HealthConsultationSaleBackfillResult = {
        enriched: 0,
        created: 0,
        skippedFitness: 0,
      };

      updateStore((store) => {
        result = backfillHealthConsultationSaleDetails(store, lookup, {
          createMissingSales: options?.createMissingSales ?? false,
        });
      });

      if (result.enriched > 0 || result.created > 0) {
        this.logger.log(
          `Extrato consultas: ${result.enriched} lançamento(s) enriquecido(s), ${result.created} criado(s).`,
        );
        void this.partnerStore.whenPersisted();
      } else {
        this.logger.log(
          `Extrato consultas: ${lookup.length} agendamento(s) na base; nenhum lançamento novo para enriquecer (já preenchidos ou sem casamento).`,
        );
      }

      return result;
    } catch (err) {
      this.logger.error('Falha no backfill de consultas no extrato parceiro', err);
      return { enriched: 0, created: 0, skippedFitness: 0 };
    } finally {
      this.running = false;
    }
  }

  private async buildLookupFromDatabase(): Promise<HealthConsultationSaleLookupRow[]> {
    const rows = await this.appointments
      .createQueryBuilder('a')
      .where("a.status <> 'cancelled'")
      .getMany();

    if (!rows.length) return [];

    const pros = await this.professionals.find();
    const proByUserId = new Map(
      pros
        .filter((p) => p.userId)
        .map((p) => [p.userId!, { name: p.displayName?.trim() || '', specialtiesJson: p.specialtiesJson }]),
    );

    const store = loadStore();
    const checkouts = store.connectOneTimeCheckouts ?? {};

    const lookup: HealthConsultationSaleLookupRow[] = [];

    for (const row of rows) {
      const unit = store.units.find((u) => u.id === row.unitId);
      if (!unit || verticalForUnit(store, unit) !== 'health') continue;

      const paymentId =
        row.connectOneTimePaymentId?.trim() || `appt-${row.id}`;
      const checkout = checkouts[paymentId];
      let pricePaid =
        checkout && Number.isFinite(checkout.amount) ? checkout.amount : 0;
      if (pricePaid <= 0) {
        pricePaid = this.resolveSaleGrossFromStore(store, row.unitId, row.patientName, paymentId);
      }
      if (pricePaid <= 0 && unit.dailyPassPrice > 0) {
        pricePaid = unit.dailyPassPrice;
      }

      const proMeta = proByUserId.get(row.professionalUserId);
      let specialty = row.specialty?.trim() || '';
      if (!specialty && proMeta?.specialtiesJson?.trim()) {
        try {
          const parsed = JSON.parse(proMeta.specialtiesJson) as unknown;
          if (Array.isArray(parsed) && parsed[0] != null) {
            specialty = String(parsed[0]).trim();
          }
        } catch {
          /* ignore */
        }
      }

      lookup.push({
        paymentId,
        unitId: row.unitId,
        holderName: row.patientName.trim() || 'Paciente app',
        pricePaid,
        occurrenceDate: brDateKeyFromIso(row.startAt.toISOString()),
        appointmentStartAt: row.startAt.toISOString(),
        appointmentEndAt: row.endAt.toISOString(),
        professionalName: proMeta?.name ?? '',
        specialty,
      });
    }

    return lookup;
  }

  /** Valor já lançado no extrato (vendas legadas `sale-*` sem checkout no store). */
  private resolveSaleGrossFromStore(
    store: ApiStore,
    unitId: string,
    patientName: string,
    paymentId: string,
  ): number {
    const holderKey = normalizeHolderKey(patientName);
    const saleHcId = `sale-hc-${paymentId}`;
    const scan = (sales: { id: string; studentName: string; gross: number; unitId?: string }[]) => {
      for (const sale of sales) {
        if (sale.id === saleHcId) return sale.gross;
        if (sale.unitId && sale.unitId !== unitId) continue;
        if (normalizeHolderKey(sale.studentName) !== holderKey) continue;
        if (sale.gross > 0) return sale.gross;
      }
      return 0;
    };
    for (const payout of Object.values(store.payoutsByUnit ?? {})) {
      const g = scan(payout?.recentDailySales ?? []);
      if (g > 0) return g;
    }
    for (const history of Object.values(store.payoutHistoryByUnit ?? {})) {
      for (const month of history ?? []) {
        const g = scan(month.recentDailySales ?? []);
        if (g > 0) return g;
      }
    }
    return 0;
  }
}