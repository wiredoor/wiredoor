import { Inject, Service } from 'typedi';
import { RepositoryQueryFilter } from './repository-query-filter';
import { TcpService } from '../../database/models/tcp-service';
import { TcpServiceRepository } from '../tcp-service-repository';

@Service()
export class TcpServiceQueryFilter extends RepositoryQueryFilter<TcpService> {
  constructor(@Inject() repository: TcpServiceRepository) {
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
