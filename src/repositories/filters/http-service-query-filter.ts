import { Inject, Service } from 'typedi';
import { RepositoryQueryFilter } from './repository-query-filter';
import { HttpService } from '../../database/models/http-service';
import { HttpServiceRepository } from '../http-service-repository';

@Service()
export class HttpServiceQueryFilter extends RepositoryQueryFilter<HttpService> {
  constructor(@Inject() repository: HttpServiceRepository) {
    super(repository);
  }

  protected allowedRelations(): string[] {
    return ['node'];
  }

  protected applyConditions(): void {
    const { nodeId, domain } = this.filters;
    if (nodeId != null) {
      this.builder.andWhere({ nodeId });
    }
    if (domain) {
      this.builder.andWhere({ domain });
    }
  }
}
