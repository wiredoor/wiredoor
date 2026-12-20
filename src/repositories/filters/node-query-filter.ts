import { Inject, Service } from 'typedi';
import { Node } from '../../database/models/node';
import { RepositoryQueryFilter } from './repository-query-filter';
import { NodeRepository } from '../node-repository';
import { Not } from 'typeorm';

@Service()
export class NodeQueryFilter extends RepositoryQueryFilter<Node> {
  constructor(@Inject() repository: NodeRepository) {
    super(repository);
  }

  protected applyConditions(): void {
    const { type, wgInterface } = this.filters;
    if (type) {
      this.builder.andWhere({ isGateway: type === 'gateways' });
    }
    if (wgInterface !== undefined) {
      this.builder.andWhere({ wgInterface: wgInterface || Not('') });
    }
  }
}
