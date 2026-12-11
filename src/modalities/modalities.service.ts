import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Modality } from './modality.entity';
import { ModalityCatalog, parseModalityCatalog } from './modality-catalog';

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

@Injectable()
export class ModalitiesService {
  constructor(
    @InjectRepository(Modality)
    private readonly repo: Repository<Modality>,
  ) {}

  async findAll(catalog: ModalityCatalog = 'wellness'): Promise<Modality[]> {
    const cat = parseModalityCatalog(catalog);
    return this.repo.find({
      where: { catalog: cat },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  async listActiveNames(catalog: ModalityCatalog = 'wellness'): Promise<string[]> {
    const cat = parseModalityCatalog(catalog);
    const rows = await this.repo.find({
      where: { active: true, catalog: cat },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    return rows.map((row) => row.name);
  }

  private async findByIdOrThrow(id: string): Promise<Modality> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('Modalidade não encontrada.');
    return row;
  }

  private async assertUniqueName(
    name: string,
    catalog: ModalityCatalog,
    excludeId?: string,
  ): Promise<void> {
    const rows = await this.repo.find({
      where: { catalog },
      select: ['id', 'name'],
    });
    const key = name.toLowerCase();
    const clash = rows.find(
      (row) => row.id !== excludeId && row.name.toLowerCase() === key,
    );
    if (clash) {
      const label = catalog === 'health' ? 'especialidade' : 'modalidade';
      throw new ConflictException(`Já existe uma ${label} com este nome neste catálogo.`);
    }
  }

  async create(name: string, catalog: ModalityCatalog = 'wellness'): Promise<Modality> {
    const cat = parseModalityCatalog(catalog);
    const normalized = normalizeName(name);
    if (!normalized) {
      throw new BadRequestException(
        cat === 'health' ? 'Informe o nome da especialidade.' : 'Informe o nome da modalidade.',
      );
    }
    await this.assertUniqueName(normalized, cat);

    const [last] = await this.repo.find({
      where: { catalog: cat },
      order: { sortOrder: 'DESC' },
      take: 1,
    });
    const sortOrder = (last?.sortOrder ?? -1) + 1;

    return this.repo.save(
      this.repo.create({ name: normalized, sortOrder, active: true, catalog: cat }),
    );
  }

  async update(
    id: string,
    patch: { name?: string; sortOrder?: number; active?: boolean },
  ): Promise<Modality> {
    const row = await this.findByIdOrThrow(id);

    if (patch.name != null) {
      const normalized = normalizeName(patch.name);
      if (!normalized) {
        throw new BadRequestException(
          row.catalog === 'health'
            ? 'Informe o nome da especialidade.'
            : 'Informe o nome da modalidade.',
        );
      }
      await this.assertUniqueName(normalized, row.catalog, id);
      row.name = normalized;
    }
    if (patch.sortOrder != null) {
      row.sortOrder = patch.sortOrder;
    }
    if (patch.active != null) {
      row.active = patch.active;
    }

    return this.repo.save(row);
  }

  async remove(id: string): Promise<void> {
    const row = await this.findByIdOrThrow(id);
    await this.repo.remove(row);
  }

  async reorder(ids: string[], catalog: ModalityCatalog = 'wellness'): Promise<Modality[]> {
    if (!ids.length) {
      throw new BadRequestException('Informe a ordem das modalidades.');
    }

    const cat = parseModalityCatalog(catalog);
    const rows = await this.findAll(cat);
    const byId = new Map(rows.map((row) => [row.id, row]));

    for (const id of ids) {
      if (!byId.has(id)) {
        throw new BadRequestException('Lista de ordenação contém ID inválido.');
      }
    }

    if (ids.length !== rows.length) {
      throw new BadRequestException(
        cat === 'health'
          ? 'A ordenação deve incluir todas as especialidades.'
          : 'A ordenação deve incluir todas as modalidades.',
      );
    }

    await this.repo.manager.transaction(async (manager) => {
      for (let index = 0; index < ids.length; index += 1) {
        await manager.update(Modality, { id: ids[index] }, { sortOrder: index });
      }
    });

    return this.findAll(cat);
  }
}