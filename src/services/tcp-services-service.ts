import { Inject, Service } from 'typedi';
import { TcpServiceRepository } from '../repositories/tcp-service-repository';
import { TcpService } from '../database/models/tcp-service';
import {
  TcpServiceFilterQueryParams,
  TcpServiceType,
} from '../validators/tcp-service-validator';
import { TcpServiceQueryFilter } from '../repositories/filters/tcp-service-query-filter';
import { NotFoundError } from 'routing-controllers';
import { DomainsService } from './domains-service';
import { PagedData } from '../repositories/filters/repository-query-filter';
import { BaseServices } from './base-services';
import { NodeRepository } from '../repositories/node-repository';
import { calculateExpiresAtFromTTL } from '../utils/ttl-utils';
import { NginxTcpService } from './proxy-server/nginx-tcp-service';

@Service()
export class TcpServicesService extends BaseServices {
  private nginxTcpService: NginxTcpService;

  constructor(
    @Inject() private readonly tcpServiceRepository: TcpServiceRepository,
    @Inject() private readonly tcpServiceFilter: TcpServiceQueryFilter,
    @Inject() private readonly nodeRepository: NodeRepository,
    @Inject() private readonly domainsService: DomainsService,
  ) {
    super(nodeRepository, domainsService);
    this.nginxTcpService = new NginxTcpService();
  }

  public async initialize(): Promise<void> {
    const services = await this.tcpServiceRepository.find({
      relations: ['node'],
    });

    for (const service of services) {
      if (service.enabled) {
        await this.checkOrCreateDomain(service.domain);
        await this.buildServerConfig(service);
      }
    }
  }

  public async getTcpServices(
    params: TcpServiceFilterQueryParams,
  ): Promise<TcpService | TcpService[] | PagedData<TcpService>> {
    return this.tcpServiceFilter.apply(params);
  }

  public async getNodeTcpServices(
    nodeId: number,
    params: TcpServiceFilterQueryParams,
  ): Promise<TcpService | TcpService[] | PagedData<TcpService>> {
    return this.tcpServiceFilter.apply({ ...params, nodeId });
  }

  public async getTcpService(
    id: number,
    relations: string[] = [],
  ): Promise<TcpService> {
    return this.tcpServiceRepository.findOne({
      where: { id },
      relations,
    });
  }

  public async getNodeTcpService(
    id: number,
    nodeId: number,
    relations: string[] = [],
  ): Promise<TcpService> {
    const service = await this.tcpServiceRepository.findOne({
      where: { id, nodeId },
      relations,
    });

    if (!service) {
      throw new NotFoundError('Service not found');
    }

    return service;
  }

  public async createTcpService(
    nodeId: number,
    params: TcpServiceType,
  ): Promise<TcpService> {
    if (!params.port) {
      const port = await this.tcpServiceRepository.getAvailablePort();

      params.port = port;
    } else {
      await this.tcpServiceRepository.assertPortAvailable(params.port);
    }

    const expiresAt = calculateExpiresAtFromTTL(params.ttl);

    await this.checkNodePort(
      nodeId,
      params.proto === 'udp' ? null : params.backendPort,
      params.backendHost,
    );
    await this.checkOrCreateDomain(params.domain);

    const { id } = await this.tcpServiceRepository.save({
      ...params,
      nodeId,
      expiresAt,
    });

    const service = await this.getTcpService(id, ['node']);

    await this.buildServerConfig(service);

    return service;
  }

  public async updateTcpService(
    id: number,
    params: Partial<TcpServiceType>,
  ): Promise<TcpService> {
    const old = await this.getTcpService(id, ['node']);

    if (params.port && params.port !== old.port) {
      await this.tcpServiceRepository.assertPortAvailable(params.port, id);
    }

    if (params.backendHost || (old.node.isGateway && params.enabled)) {
      await this.checkNodePort(
        old.nodeId,
        (params.proto ?? old.proto) === 'udp'
          ? null
          : (params.backendPort ?? old.backendPort),
        params.backendHost ?? old.backendHost,
      );
    }
    await this.checkOrCreateDomain(params.domain);

    await this.nginxTcpService.remove(old, false);

    await this.tcpServiceRepository.save({
      id,
      ...params,
    });

    const service = await this.getTcpService(id, ['node']);

    await this.buildServerConfig(service);

    return service;
  }

  public async updateNodeTcpService(
    id: number,
    nodeId: number,
    params: Partial<TcpServiceType>,
  ): Promise<TcpService> {
    await this.getNodeTcpService(id, nodeId);

    return this.updateTcpService(id, params);
  }

  enableService(id: number): Promise<TcpService> {
    return this.updateTcpService(id, { enabled: true });
  }

  enableNodeService(
    id: number,
    nodeId: number,
    ttl = null,
  ): Promise<TcpService> {
    const expiresAt = calculateExpiresAtFromTTL(ttl);
    return this.updateNodeTcpService(id, nodeId, { enabled: true, expiresAt });
  }

  disableService(id: number): Promise<TcpService> {
    return this.updateTcpService(id, { enabled: false });
  }

  disableNodeService(id: number, nodeId: number): Promise<TcpService> {
    return this.updateNodeTcpService(id, nodeId, { enabled: false });
  }

  public async deleteTcpService(id: number): Promise<string> {
    const service = await this.getTcpService(id, ['node']);

    await this.nginxTcpService.remove(service);

    await this.tcpServiceRepository.delete(id);

    return 'Deleted!';
  }

  async buildServerConfig(
    tcpService: TcpService,
    restart = true,
  ): Promise<void> {
    await this.nginxTcpService.create(tcpService, restart);
  }
}
