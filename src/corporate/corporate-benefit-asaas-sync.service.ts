import { Injectable, Logger } from '@nestjs/common';
import { AsaasClient } from '../asaas/asaas.client';
import { findConnectMember, findConnectMemberByUserId } from '../partner/connectMember';
import { resolveConnectPlanQuote } from '../partner/connect-plan-pricing';
import { loadStore, updateStore } from '../partner/store';
import type { ConnectMemberRecord, ConnectPlanId } from '../partner/types';
import { buildCorporatePlanPriceQuote } from './connect-corporate-pricing';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import { currentMonthKey } from './corporate-domain';

@Injectable()
export class CorporateBenefitAsaasSyncService {
  private readonly log = new Logger(CorporateBenefitAsaasSyncService.name);

  constructor(
    private readonly policy: CorporateBenefitPolicyService,
    private readonly asaas: AsaasClient,
  ) {}

  private referenceCatalogPrice(member: ConnectMemberRecord): number {
    if (member.unitSubscription?.pricePerMonth != null) {
      return Number(member.unitSubscription.pricePerMonth);
    }
    try {
      return resolveConnectPlanQuote(member.connectPlanId).monthlyAmount;
    } catch {
      return member.planReferencePricePerMonth ?? 0;
    }
  }

  async syncCompanyMembersAfterPolicyChange(companyId: string, effectiveMonth: string): Promise<void> {
    if (effectiveMonth > currentMonthKey()) {
      return;
    }

    const subsidy = await this.policy.resolveAmountForMonth(companyId, effectiveMonth);
    const store = loadStore();
    const members = (store.connectMembers ?? []).filter(
      (m) => m.active && m.companyId === companyId && m.asaasSubscriptionId?.trim(),
    );

    for (const member of members) {
      await this.applyPricingToMember(member, subsidy).catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        this.log.warn(`Falha ao sincronizar assinatura de ${member.holderName}: ${msg}`);
      });
    }
  }

  async applyPricingToMember(member: ConnectMemberRecord, subsidyAmount: number): Promise<void> {
    const catalog = this.referenceCatalogPrice(member);
    const quote = buildCorporatePlanPriceQuote(catalog, subsidyAmount);
    const subscriptionId = member.asaasSubscriptionId?.trim();
    if (!subscriptionId) return;

    if (quote.employeeCharge > 0) {
      await this.asaas.updateSubscription(subscriptionId, { value: quote.employeeCharge });
    }

    updateStore((s) => {
      const idx = s.connectMembers?.findIndex((m) => m.holderKey === member.holderKey) ?? -1;
      if (idx < 0 || !s.connectMembers) return;
      s.connectMembers[idx] = {
        ...s.connectMembers[idx],
        companyId: member.companyId,
        corporateSubsidyPerMonth: quote.subsidyAmount,
        employeeChargePerMonth: quote.employeeCharge,
        planReferencePricePerMonth: quote.catalogPrice,
        corporateBenefitPerMonth: quote.subsidyAmount,
      };
    });
  }

  async refreshMemberFromCompany(
    holderKeyOrUserId: { holderName?: string; userId?: string },
    companyId: string,
    connectPlanId?: ConnectPlanId,
  ): Promise<void> {
    const store = loadStore();
    const member =
      (holderKeyOrUserId.userId
        ? findConnectMemberByUserId(store, holderKeyOrUserId.userId)
        : undefined) ??
      (holderKeyOrUserId.holderName
        ? findConnectMember(store, holderKeyOrUserId.holderName)
        : undefined);
    if (!member?.active) return;

    const monthKey = currentMonthKey();
    const subsidy = await this.policy.resolveAmountForMonth(companyId, monthKey);
    const planId = connectPlanId ?? member.connectPlanId;
    let catalog = this.referenceCatalogPrice(member);
    if (connectPlanId) {
      try {
        catalog = resolveConnectPlanQuote(connectPlanId).monthlyAmount;
      } catch {
        /* keep */
      }
    }
    const quote = buildCorporatePlanPriceQuote(catalog, subsidy);

    updateStore((s) => {
      const idx = s.connectMembers?.findIndex((m) => m.holderKey === member.holderKey) ?? -1;
      if (idx < 0 || !s.connectMembers) return;
      s.connectMembers[idx] = {
        ...s.connectMembers[idx],
        companyId,
        connectPlanId: planId,
        corporateSubsidyPerMonth: quote.subsidyAmount,
        employeeChargePerMonth: quote.employeeCharge,
        planReferencePricePerMonth: quote.catalogPrice,
        corporateBenefitPerMonth: quote.subsidyAmount,
      };
    });
  }
}