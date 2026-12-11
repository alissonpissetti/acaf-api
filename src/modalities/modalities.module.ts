import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Modality } from './modality.entity';
import { ModalityCatalogMigrationService } from './modality-catalog-migration.service';
import { ModalitiesService } from './modalities.service';

@Module({
  imports: [TypeOrmModule.forFeature([Modality])],
  providers: [ModalitiesService, ModalityCatalogMigrationService],
  exports: [ModalitiesService],
})
export class ModalitiesModule {}
