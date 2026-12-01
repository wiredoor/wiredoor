import { Repository, SelectQueryBuilder } from 'typeorm';
import { BadRequestError } from 'routing-controllers';
import { ORDER_BY_PATTERN } from '../../validators/regex';

export interface FilterQueryDto {
  id?: number;
  page?: number;
  limit?: number;
  orderBy?: string;
  relations?: string[];
  [field: string]: string | string[] | number | undefined;
}

export interface PagedData<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
}

export abstract class RepositoryQueryFilter<T> {
  protected filters: FilterQueryDto;
  protected builder: SelectQueryBuilder<T>;

  constructor(protected repository: Repository<T>) {}

  private initBuilder(): void {
    this.builder = this.repository.createQueryBuilder();
  }

  public before(): void {
    // To use if necessary in child classes
  }

  protected allowedRelations(): string[] {
    return [];
  }

  public apply(filters: FilterQueryDto): Promise<T | T[] | PagedData<T>> {
    this.filters = filters;
    this.initBuilder();

    this.before();

    this.applyRelations();

    for (const [method, arg] of Object.entries(this.filters)) {
      if (typeof this[method] === 'function') {
        this.builder = this[method](arg);
      }
    }

    this.applyOrdering();

    return this.finish();
  }

  protected applyRelations(): void {
    const allowed = this.allowedRelations();
    const relations = this.filters.relations;

    if (Array.isArray(relations) && relations.length > 0) {
      for (const relation of relations) {
        if (allowed.includes(relation)) {
          this.builder = this.builder.leftJoinAndSelect(
            `${this.builder.alias}.${relation}`,
            relation,
          );
        }
      }
    }
  }

  protected applyOrdering(): void {
    const orderBy = this.filters.orderBy;
    if (orderBy === undefined) return;

    if (orderBy !== undefined && typeof orderBy == 'string') {
      if (!ORDER_BY_PATTERN.test(orderBy)) {
        throw new BadRequestError(
          'orderBy must have the format column,asc or column,desc',
        );
      }

      const [field, direction] = orderBy.split(',');
      const column = this.repository.metadata.columns.find(
        (column) => column.propertyPath === field,
      );

      if (!column) {
        throw new BadRequestError('Invalid orderBy column');
      }

      this.builder = this.builder.orderBy(
        `${this.builder.alias}.${column.propertyPath}`,
        direction === 'asc' ? 'ASC' : 'DESC',
      );
    }
  }

  protected async finish(): Promise<T | T[] | PagedData<T>> {
    if (this.filters.id) {
      return this.builder.getOne();
    } else if (this.filters.limit) {
      const page = +this.filters?.page || 1;
      const limit = +this.filters?.limit || 12;
      const offset = (page - 1) * limit;

      const [data, total] = await this.builder
        .skip(offset)
        .take(limit)
        .getManyAndCount();

      return {
        data,
        page,
        limit,
        total,
      };
    }
    return this.builder.getMany();
  }
}
