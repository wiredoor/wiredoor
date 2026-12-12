import { Inject, Service } from 'typedi';
import { Response } from 'express';
import { NodeRepository } from '../repositories/node-repository';
import { Node, NodeInfo, NodeWithToken } from '../database/models/node';
import {
  CreateNodeType,
  NodeFilterQueryParams,
  validateGatewayNetworks,
} from '../validators/node-validators';
import WireguardService, {
  WGConfigObject,
} from './wireguard/wireguard-service';
import { HttpServicesService } from './http-services-service';
import { BaseServices } from './base-services';
import { TcpServicesService } from './tcp-services-service';
import { PatService } from './pat-service';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from 'routing-controllers';
import { NodeQueryFilter } from '../repositories/filters/node-query-filter';
import Net from '../utils/net';
import { Logger } from '../logger';
import { isDeepStrictEqual } from 'node:util';
import { PagedData } from '../repositories/filters/repository-query-filter';

type Rollback = () => Promise<unknown>;

@Service()
export class NodesService {
  constructor(
    @Inject() private readonly nodeRepository: NodeRepository,
    @Inject() private readonly nodeFilter: NodeQueryFilter,
    @Inject() private readonly wireguardService: WireguardService,
    @Inject() private readonly httpServicesService: HttpServicesService,
    @Inject() private readonly tcpServicesService: TcpServicesService,
    @Inject() private readonly patService: PatService,
  ) {}

  public async initialize(): Promise<void> {
    const gateways = await this.nodeRepository.find({
      where: { isGateway: true },
    });

    for (const gw of gateways) {
      if (gw.enabled) {
        await this.configureGateway(gw);
      }
    }
  }

  // Wait for the previous change, even if it failed. Each caller receives its own result.
  private pendingChange: Promise<unknown> = Promise.resolve();

  private serialize<T>(change: () => Promise<T>): Promise<T> {
    const result = this.pendingChange.then(change);
    this.pendingChange = result.catch(() => undefined);
    return result;
  }

  public async getAll(): Promise<Node[]> {
    return this.nodeRepository.find();
  }

  public async getNodes(
    filters: NodeFilterQueryParams,
  ): Promise<Node | Node[] | PagedData<Node>> {
    return this.nodeFilter.apply(filters);
  }

  public async getNodesRuntime(
    nodes?: Node[],
    wgInterface?: string,
    checkPing?: boolean,
  ): Promise<NodeInfo[]> {
    if (!nodes) {
      nodes = await this.getAll();
    }

    return this.wireguardService.getRuntimeInfo(nodes, wgInterface, checkPing);
  }

  public async createNode(params: CreateNodeType): Promise<Node> {
    return this.serialize(async () => {
      const client = await this.wireguardService.getClientParams(params);
      return this.saveNode(this.nodeRepository.create(client));
    });
  }

  public async createNodeWithPAT(
    params: CreateNodeType,
  ): Promise<NodeWithToken> {
    const node = await this.createNode(params);

    const pat = await this.patService.createNodePAT(node.id, {
      name: 'default',
    });

    return {
      ...node,
      token: pat.token,
    };
  }

  public async regenerateNodeKeys(
    id: number,
    patId: number,
  ): Promise<NodeWithToken> {
    const currentPat = await this.patService.getPatById(patId);

    if (
      !currentPat ||
      currentPat.nodeId !== id ||
      currentPat.revoked ||
      (currentPat.expireAt && currentPat.expireAt < new Date())
    ) {
      throw new ForbiddenError();
    }

    const node = await this.nodeRepository.findOne({
      where: { id },
    });

    if (node.isLocal) {
      throw new BadRequestError(`Local node can't be regenerated`);
    }

    const regeneratedData = await this.wireguardService.getClientParams(
      {
        name: node.name,
        address: node.address,
        allowInternet: node.allowInternet,
        enabled: node.enabled,
        gatewayNetworks: node.gatewayNetworks,
        isGateway: node.isGateway,
      },
      node.wgInterface,
    );

    await this.nodeRepository.update({ id }, regeneratedData);

    await this.wireguardService.loadConfig();

    const pat = await this.patService.createNodePAT(node.id, {
      name: currentPat.name,
      expireAt: currentPat.expireAt,
      revoked: currentPat.revoked,
    });

    await this.patService.deletePat(currentPat.id);

    return {
      ...node,
      token: pat.token,
    };
  }

  public async getNode(id: number, relations: string[] = []): Promise<Node> {
    const node = await this.nodeRepository.findOne({
      where: { id },
      relations,
    });

    if (!node) {
      throw new NotFoundError('Node not found!');
    }

    return node;
  }

  public async getNodeInfo(
    id: number,
    relations: string[] = [],
  ): Promise<NodeInfo> {
    const node = await this.getNode(id, relations);

    return this.wireguardService.getNodeRuntimeInfo(node);
  }

  public async getNodeRuntime(node: Node): Promise<NodeInfo> {
    return this.wireguardService.getNodeRuntimeInfo(node);
  }

  public async getNodeConfig(id: number): Promise<string> {
    const node = await this.getNode(id);

    if (node.isLocal) {
      throw new BadRequestError(`Local node doesn't have wireguard config`);
    }

    return this.wireguardService.getClientConfig(node);
  }

  public async getNodeWGConfig(id: number): Promise<WGConfigObject> {
    const node = await this.getNode(id);

    if (node.isLocal) {
      throw new BadRequestError(`Local node doesn't have wireguard config`);
    }

    const wgConfig = await this.wireguardService.getClientWGConfig(node);

    return wgConfig;
  }

  public async downloadNodeConfig(
    id: number,
    res: Response,
  ): Promise<Response> {
    const node = await this.getNode(id);

    if (node.isLocal) {
      throw new BadRequestError(`Local node doesn't have wireguard config`);
    }

    const config = await this.wireguardService.getClientConfig(node);

    res.set(
      'Content-Disposition',
      `attachment; filename="wiredoor-${node.name}-config.conf"`,
    );
    res.write(config);

    return res.send();
  }

  public updateGatewayNetwork(
    id: number,
    subnet: string,
    iface?: string,
  ): Promise<Node> {
    return this.serialize(async () => {
      const old = await this.getNode(id);
      if (!old.isGateway || old.isLocal) {
        throw new BadRequestError('This node is not a gateway');
      }
      const [primary, ...others] = old.gatewayNetworks ?? [];
      const network = {
        interface: iface ?? primary?.interface ?? 'eth0',
        subnet,
      };
      if (isDeepStrictEqual(primary, network)) return old;
      return this.saveNode(
        this.nodeRepository.create({
          ...old,
          gatewayNetworks: [network, ...others],
        }),
        old,
      );
    });
  }

  public updateNode(
    id: number,
    params: Partial<CreateNodeType>,
  ): Promise<Node> {
    return this.serialize(async () => {
      const old = await this.getNode(id);
      if (old.isLocal) throw new BadRequestError("Local node can't be updated");
      const next = this.nodeRepository.create({ ...old, ...params, id });
      return this.saveNode(next, old);
    });
  }

  private async saveNode(next: Node, old?: Node): Promise<Node> {
    const networksChanged = !isDeepStrictEqual(
      old?.gatewayNetworks,
      next.gatewayNetworks,
    );
    if (
      next.isGateway &&
      (!old?.isGateway || networksChanged || (!old.enabled && next.enabled))
    ) {
      const gateways = await this.nodeRepository.find({
        where: { isGateway: true },
        select: ['id', 'gatewayNetworks'],
      });
      const assigned = gateways
        .filter(({ id }) => id !== old?.id)
        .flatMap(({ gatewayNetworks }) => gatewayNetworks ?? []);
      next.gatewayNetworks = await validateGatewayNetworks(
        next.gatewayNetworks,
        assigned.map(({ subnet }) => subnet),
      );
    }

    const undo: Rollback[] = [];
    try {
      if (
        old?.isGateway &&
        next.isGateway &&
        this.changedSubnets(old, next).length
      ) {
        await this.reviewGatewayServices(next, undo);
      }
      const saved = await this.nodeRepository.save(next);
      undo.push(async () => {
        if (old) await this.nodeRepository.save(old);
        else await this.nodeRepository.delete(saved.id);
        await this.wireguardService.loadConfig();
      });

      if (old) await this.disableGateway(old, saved, undo);
      await this.wireguardService.loadConfig();
      await this.configureGateway(saved, old, undo);
      return saved;
    } catch (error) {
      for (const restore of undo.reverse()) {
        await restore().catch((err) =>
          Logger.error('Gateway rollback failed', err),
        );
      }
      throw error;
    }
  }

  private changedSubnets(node: Node, other?: Node): string[] {
    if (!node.isGateway) return [];
    const shared =
      other?.isGateway && node.address === other.address
        ? other.gatewayNetworks
        : [];
    return (node.gatewayNetworks ?? [])
      .map(({ subnet }) => subnet)
      .filter(
        (subnet) => !shared?.some((network) => network.subnet === subnet),
      );
  }

  private async reviewGatewayServices(
    node: Node,
    undo: Rollback[],
  ): Promise<void> {
    const { httpServices, tcpServices } = await this.getNode(node.id, [
      'httpServices',
      'tcpServices',
    ]);
    // Resolve all backends before disabling any service. DNS may still be starting.
    const services = [...httpServices, ...tcpServices];
    const affected: typeof services = [];
    for (const service of services) {
      if (!service.enabled || !service.backendHost) continue;
      if (
        !(await BaseServices.resolveGatewayBackend(node, service.backendHost))
      ) {
        affected.push(service);
      }
    }

    for (const service of affected) {
      if ('backendProto' in service) {
        undo.push(() => this.httpServicesService.enableService(service.id));
        await this.httpServicesService.updateHttpService(service.id, {
          enabled: false,
        });
      } else {
        undo.push(() => this.tcpServicesService.enableService(service.id));
        await this.tcpServicesService.disableService(service.id);
      }
      Logger.warn(
        `Disabled service ${service.name} outside gateway ${node.name} networks`,
      );
    }
  }

  public async enableNode(id: number): Promise<Node> {
    return this.updateNode(id, { enabled: true });
  }

  public async disableNode(id: number): Promise<Node> {
    return this.updateNode(id, { enabled: false });
  }

  public deleteNode(id: number): Promise<string> {
    return this.serialize(() => this.removeNode(id));
  }

  private async removeNode(id: number): Promise<string> {
    const old = await this.getNode(id, ['httpServices', 'tcpServices']);

    if (old.isLocal) {
      throw new BadRequestError(`Local node can't be deleted`);
    }

    // The database cascade alone would leave the Nginx configurations active.
    for (const service of old.httpServices) {
      await this.httpServicesService.deleteHttpService(service.id);
    }
    for (const service of old.tcpServices) {
      await this.tcpServicesService.deleteTcpService(service.id);
    }

    if (old.isGateway) {
      await this.disableGateway(old);
    }

    await this.nodeRepository.delete(id);

    await this.wireguardService.loadConfig();

    return 'Instance deleted';
  }

  private async disableGateway(
    node: Node,
    next?: Node,
    undo?: Rollback[],
  ): Promise<void> {
    if (!node.enabled) return;
    for (const subnet of this.changedSubnets(
      node,
      next?.enabled ? next : undefined,
    )) {
      const deleted = await Net.delRoute(
        subnet,
        node.address,
        node.wgInterface,
      );
      if (deleted)
        undo?.push(() => Net.addRoute(subnet, node.address, node.wgInterface));
    }
  }

  private async configureGateway(
    node: Node,
    old?: Node,
    undo?: Rollback[],
  ): Promise<void> {
    if (!node.enabled) return;
    for (const subnet of this.changedSubnets(
      node,
      old?.enabled ? old : undefined,
    )) {
      const added = await Net.addRoute(subnet, node.address, node.wgInterface);
      if (added)
        undo?.push(() => Net.delRoute(subnet, node.address, node.wgInterface));
    }
  }
}
