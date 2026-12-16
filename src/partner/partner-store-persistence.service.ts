import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PartnerStore } from './partner-store.entity';
import { registerStoreBackend, type StoreBackend } from './store';
import type { ApiStore } from './types';
import { createEmptyStore, normalizeStoreSnapshot } from './store-normalize';
import { mergeStoreOperationalData } from './store-merge';

const STORE_ID = 'main';

@Injectable()
export class PartnerStorePersistenceService implements OnModuleInit, StoreBackend {
  private readonly logger = new Logger(PartnerStorePersistenceService.name);
  private store: ApiStore = createEmptyStore();
  private ready = false;
  private readyPromise: Promise<void> | null = null;
  private saving = false;
  private pendingSave: ApiStore | null = null;
  private persistDone: Promise<void> = Promise.resolve();

  constructor(
    @InjectRepository(PartnerStore)
    private readonly repo: Repository<PartnerStore>,
  ) {}

  async onModuleInit() {
    this.readyPromise = this.bootstrap();
    await this.readyPromise;
    this.ready = true;
    registerStoreBackend(this);
  }

  async whenReady(): Promise<void> {
    if (this.ready) return;
    if (this.readyPromise) await this.readyPromise;
  }

  isReady(): boolean {
    return this.ready;
  }

  getStore(): ApiStore {
    return this.store;
  }

  setStore(store: ApiStore): void {
    this.store = store;
    this.schedulePersist(store);
  }

  /** Aguarda gravação pendente do store no MariaDB (checkout avulso / PIX). */
  async whenPersisted(): Promise<void> {
    await this.whenReady();
    await this.persistDone;
  }

  private async bootstrap() {
    const row = await this.repo.findOne({ where: { id: STORE_ID } });
    if (row?.data) {
      this.store = normalizeStoreSnapshot(row.data);
      this.logger.log('Store operacional carregado do MariaDB.');
      return;
    }

    this.store = createEmptyStore();
    await this.repo.save(this.repo.create({ id: STORE_ID, data: this.store }));
    this.logger.log('Store operacional vazio criado no MariaDB.');
  }

  private schedulePersist(store: ApiStore) {
    this.pendingSave = structuredClone(store);
    this.persistDone = this.persistDone.then(() => this.flushPersist());
  }

  private async flushPersist(): Promise<void> {
    while (this.pendingSave) {
      if (this.saving) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      this.saving = true;
      try {
        const snapshot = this.pendingSave;
        this.pendingSave = null;
        const row = await this.repo.findOne({ where: { id: STORE_ID } });
        const dbStore = row?.data
          ? normalizeStoreSnapshot(row.data)
          : createEmptyStore();
        const merged = normalizeStoreSnapshot(mergeStoreOperationalData(dbStore, snapshot));
        this.store = merged;
        await this.repo.save(this.repo.create({ id: STORE_ID, data: merged }));
      } catch (err) {
        this.logger.error('Falha ao persistir store no MariaDB', err);
      } finally {
        this.saving = false;
      }
    }
  }
}
