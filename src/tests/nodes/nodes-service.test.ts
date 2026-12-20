import Container from 'typedi';
import { loadApp } from '../../main';
import { NodeRepository } from '../../repositories/node-repository';
import { NodesService } from '../../services/nodes-service';
import { DataSource } from 'typeorm';
import { HttpServicesService } from '../../services/http-services-service';
import { WgInterfaceRepository } from '../../repositories/wg-interface-repository';
import { HttpServiceRepository } from '../../repositories/http-service-repository';
import { makeNodeData } from './stubs/node.stub';
import WireguardService from '../../services/wireguard/wireguard-service';
import { NodeQueryFilter } from '../../repositories/filters/node-query-filter';
import {
  mockDumpRuntimeInfo,
  mockGenPreSharedKey,
  mockGenPrivateKey,
  mockGenPublicKey,
  mockNetAddRoute,
  mockPeerRuntimeInfo,
  mockRemoveFile,
  mockSaveToFile,
  mockSyncConf,
} from '../.jest/global-mocks';
import { ForbiddenError, NotFoundError } from 'routing-controllers';
import { HttpServiceQueryFilter } from '../../repositories/filters/http-service-query-filter';
import { PatService } from '../../services/pat-service';
import { PersonalAccessTokenRepository } from '../../repositories/personal-access-token-repository';
import { PatQueryFilter } from '../../repositories/filters/pat-query-filter';
import { TcpServicesService } from '../../services/tcp-services-service';
import { TcpServiceRepository } from '../../repositories/tcp-service-repository';
import { TcpServiceQueryFilter } from '../../repositories/filters/tcp-service-query-filter';
import { DomainRepository } from '../../repositories/domain-repository';
import { DomainsService } from '../../services/domains-service';
import { DomainQueryFilter } from '../../repositories/filters/domain-query-filter';
import { PagedData } from '../../repositories/filters/repository-query-filter';
import { NodeInfo } from '../../database/models/node';
import config from '../../config';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
let app;
let dataSource: DataSource;

beforeAll(async () => {
  app = await loadApp();
  dataSource = Container.get<DataSource>('dataSource');
});

afterAll(async () => {});

describe('Nodes Service', () => {
  let repository: NodeRepository;
  let service: NodesService;
  let filter: NodeQueryFilter;

  let httpServiceRepository: HttpServiceRepository;
  let tcpServiceRepository: TcpServiceRepository;
  let patRepository: PersonalAccessTokenRepository;
  let domainRepository: DomainRepository;
  let wireguardService: WireguardService;
  let httpServicesService: HttpServicesService;
  let tcpServicesService: TcpServicesService;
  let patService: PatService;
  let domainService: DomainsService;

  beforeEach(async () => {
    repository = new NodeRepository(dataSource);
    filter = new NodeQueryFilter(repository);

    httpServiceRepository = new HttpServiceRepository(dataSource);
    tcpServiceRepository = new TcpServiceRepository(dataSource);
    patRepository = new PersonalAccessTokenRepository(dataSource);
    domainRepository = new DomainRepository(dataSource);

    wireguardService = new WireguardService(
      new WgInterfaceRepository(dataSource),
      repository,
    );
    domainService = new DomainsService(
      domainRepository,
      new DomainQueryFilter(domainRepository),
    );
    httpServicesService = new HttpServicesService(
      httpServiceRepository,
      new HttpServiceQueryFilter(httpServiceRepository),
      repository,
      domainService,
    );
    tcpServicesService = new TcpServicesService(
      tcpServiceRepository,
      new TcpServiceQueryFilter(tcpServiceRepository),
      repository,
      domainService,
    );
    patService = new PatService(
      patRepository,
      new PatQueryFilter(patRepository),
    );

    service = new NodesService(
      repository,
      filter,
      wireguardService,
      httpServicesService,
      tcpServicesService,
      patService,
    );
  });

  afterEach(async () => {
    jest.clearAllMocks();
  });

  describe('Get Node List', () => {
    it('should filter nodes by both type and interface', async () => {
      const gateway = await service.createNode(makeNodeData());
      const peer = await service.createNode(makeNodeData());
      await repository.update(gateway.id, {
        wgInterface: 'wg1',
        isGateway: true,
      });
      await repository.update(peer.id, { wgInterface: 'wg1' });

      await expect(
        service.getNodes({ type: 'gateways', wgInterface: 'wg1' }),
      ).resolves.toEqual([expect.objectContaining({ id: gateway.id })]);
      await expect(
        service.getNodes({ wgInterface: 'wg2', type: 'gateways' }),
      ).resolves.toEqual([]);
    });

    it('should get all nodes', async () => {
      const data = makeNodeData();

      await service.createNode(data);

      const result = await service.getNodes({});

      expect((result as NodeInfo[]).length).toBeGreaterThanOrEqual(1);

      const result2 = await service.getAll();

      expect(result2.length).toBeGreaterThanOrEqual(1);
    });
    it('should get nodes paginated', async () => {
      const data = makeNodeData();

      await service.createNode(data);

      const result = await service.getNodes({ limit: 1 });

      expect((result as PagedData<NodeInfo>).data.length).toEqual(1);
      expect((result as PagedData<NodeInfo>).limit).toEqual(1);
    });
  });

  describe('Get Node Runtime Info', () => {
    it('should get runtime info for all nodes', async () => {
      const data1 = makeNodeData();
      const data2 = makeNodeData();

      await service.createNode(data1);
      await service.createNode(data2);

      const result = await service.getNodesRuntime();

      expect(mockDumpRuntimeInfo).toHaveBeenCalledTimes(1);

      expect(result.length).toBeGreaterThanOrEqual(2);
    });

    it('should get runtime info for specific nodes', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      const result = await service.getNodesRuntime([created]);

      expect(mockDumpRuntimeInfo).toHaveBeenCalledTimes(1);

      expect(result.length).toEqual(1);
      expect(result[0].name).toEqual(data.name);
    });
  });

  describe('Create Node', () => {
    it('should create node and update wireguard config', async () => {
      const data = makeNodeData();

      jest.clearAllMocks();

      const result = await service.createNode(data);

      expect(mockGenPublicKey).toHaveBeenCalledTimes(1);
      expect(mockGenPrivateKey).toHaveBeenCalledTimes(1);
      expect(mockGenPreSharedKey).toHaveBeenCalledTimes(1);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/wireguard/wg0.conf`,
        expect.stringContaining(`# Client (${result.id})\n[Peer]`),
        'utf-8',
        0o600,
      );
      expect(mockSyncConf).toHaveBeenCalledTimes(1);

      expect(result.name).toEqual(data.name);
      expect(result.id).toBeDefined();
      expect(result.address).toBeDefined();

      const createdNode = await repository.findOneBy({ id: result.id });

      expect(createdNode?.name).toEqual(data.name);
    });
    it('should create gateway node and update wireguard config', async () => {
      const fakerSubnet1 = '10.81.1.0/24';
      const fakerSubnet2 = '10.81.2.0/24';
      const data = makeNodeData({
        isGateway: true,
        gatewayNetworks: [
          { interface: 'eth0', subnet: fakerSubnet1 },
          { interface: 'eth1', subnet: fakerSubnet2 },
        ],
      });

      jest.clearAllMocks();

      const result = await service.createNode(data);

      expect(result.name).toEqual(data.name);
      expect(result.id).toBeDefined();
      expect(result.address).toBeDefined();

      expect(mockGenPublicKey).toHaveBeenCalledTimes(1);
      expect(mockGenPrivateKey).toHaveBeenCalledTimes(1);
      expect(mockGenPreSharedKey).toHaveBeenCalledTimes(1);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/wireguard/wg0.conf`,
        expect.stringContaining(
          `AllowedIPs = ${result.address}/32, ${fakerSubnet1}, ${fakerSubnet2}`,
        ),
        'utf-8',
        0o600,
      );
      expect(mockSyncConf).toHaveBeenCalledTimes(1);

      expect(mockNetAddRoute).toHaveBeenCalledTimes(2);
      expect(mockNetAddRoute).toHaveBeenCalledWith(
        fakerSubnet1,
        result.address,
        result.wgInterface,
      );
      expect(mockNetAddRoute).toHaveBeenCalledWith(
        fakerSubnet2,
        result.address,
        data.interface,
      );

      const createdNode = await repository.findOneBy({ id: result.id });

      expect(createdNode?.name).toEqual(data.name);
    });
  });

  // describe('Create Node With PAT', () => {
  //   it('should create node and update wireguard config', async () => {
  //     const data = makeNodeData();

  //     const result = await service.createNodeWithPAT(data);

  //     // expect(mockGenPublicKey).toHaveBeenCalledTimes(1);
  //     // expect(mockGenPrivateKey).toHaveBeenCalledTimes(1);
  //     // expect(mockGenPreSharedKey).toHaveBeenCalledTimes(1);

  //     // expect(mockSaveToFile).toHaveBeenCalledWith(
  //     //   `/etc/wireguard/wg0.conf`,
  //     //   expect.stringContaining(data.name),
  //     //   'utf-8',
  //     //   0o600
  //     // );
  //     // expect(mockSyncConf).toHaveBeenCalledTimes(1);

  //     const pat = result.personalAccessTokens[0] as PersonalAccessTokenWithToken;

  //     expect(result.name).toEqual(data.name);
  //     expect(result.id).toBeDefined();
  //     expect(result.address).toBeDefined();
  //     expect(pat?.token).toBeDefined();

  //     const createdNode = await repository.findOneBy({id: result.id});

  //     expect(createdNode.name).toEqual(data.name);
  //   });
  // });

  describe('Regenerate Node Keys', () => {
    it.each([
      { name: 'expired', expireAt: new Date('2000-01-01') },
      { name: 'revoked', revoked: true },
    ])('should reject a $name credential', async (params) => {
      const node = await service.createNode(makeNodeData());
      const pat = await patService.createNodePAT(node.id, params);

      await expect(service.regenerateNodeKeys(node.id, pat.id)).rejects.toThrow(
        ForbiddenError,
      );
      expect(await patService.getPatById(pat.id)).not.toBeNull();
    });

    it('should reject a credential belonging to another node', async () => {
      const node = await service.createNode(makeNodeData());
      const other = await service.createNode(makeNodeData());
      const pat = await patService.createNodePAT(other.id, { name: 'other' });

      await expect(service.regenerateNodeKeys(node.id, pat.id)).rejects.toThrow(
        ForbiddenError,
      );
    });

    it('should regenerate node keys and update wireguard config', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      jest.clearAllMocks();

      const pat = await patService.createNodePAT(created.id, {
        name: 'cli',
      });
      const result = await service.regenerateNodeKeys(created.id, pat.id);

      expect(mockGenPublicKey).toHaveBeenCalledTimes(1);
      expect(mockGenPrivateKey).toHaveBeenCalledTimes(1);
      expect(mockGenPreSharedKey).toHaveBeenCalledTimes(1);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/wireguard/wg0.conf`,
        expect.stringContaining(result.address),
        'utf-8',
        0o600,
      );
      expect(mockSyncConf).toHaveBeenCalledTimes(1);

      expect(result.name).toEqual(data.name);
    });
  });

  describe('Get Node by id', () => {
    it('should get node with given id', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      const result = await service.getNode(created.id);

      expect(result.name).toEqual(data.name);
    });
    it('should get node runtime info with given id', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      const result = await service.getNodeRuntime(created);

      expect(mockPeerRuntimeInfo).toHaveBeenCalledTimes(1);
      expect(mockPeerRuntimeInfo).toHaveBeenCalledWith(
        created.publicKey,
        created.wgInterface,
      );

      expect(result.name).toEqual(data.name);
      expect(result.address).toEqual(created.address);
    });
    it('should throw NotFoundError if node not found', async () => {
      await expect(service.getNode(9999)).rejects.toThrow(NotFoundError);
    });
  });

  describe('Get Node Config', () => {
    it('should get node config', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      const result = await service.getNodeConfig(created.id);

      expect(result).toContain(`[Interface]`);
      expect(result).toContain(`Address = ${created.address}/32`);
    });
    it('should get gateway node config', async () => {
      const fakerSubnet1 = '10.81.3.0/24';
      const fakerSubnet2 = '10.81.4.0/24';
      const data = makeNodeData({
        isGateway: true,
        gatewayNetworks: [
          { interface: 'eth0', subnet: fakerSubnet1 },
          { interface: 'eth1', subnet: fakerSubnet2 },
        ],
      });

      const created = await service.createNode(data);

      const result = await service.getNodeConfig(created.id);

      expect(result).toContain(`[Interface]`);
      expect(result).toContain(`Address = ${created.address}/32`);
      expect(result).toContain(
        `PostUp = iptables -A FORWARD -i ${created.wgInterface} -o eth0 -s ${config.wireguard.subnet} -d ${fakerSubnet1} -j ACCEPT; iptables -A FORWARD -i eth0 -o ${created.wgInterface} -s ${fakerSubnet1} -d ${config.wireguard.subnet} -j ACCEPT; iptables -t nat -A POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet1} -o eth0 -j MASQUERADE`,
      );
      expect(result).toContain(
        `PostDown = iptables -D FORWARD -i ${created.wgInterface} -o eth0 -s ${config.wireguard.subnet} -d ${fakerSubnet1} -j ACCEPT; iptables -D FORWARD -i eth0 -o ${created.wgInterface} -s ${fakerSubnet1} -d ${config.wireguard.subnet} -j ACCEPT; iptables -t nat -D POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet1} -o eth0 -j MASQUERADE`,
      );
      expect(result).toContain(
        `PostUp = iptables -A FORWARD -i ${created.wgInterface} -o eth1 -s ${config.wireguard.subnet} -d ${fakerSubnet2} -j ACCEPT; iptables -A FORWARD -i eth1 -o ${created.wgInterface} -s ${fakerSubnet2} -d ${config.wireguard.subnet} -j ACCEPT; iptables -t nat -A POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet2} -o eth1 -j MASQUERADE`,
      );
      expect(result).toContain(
        `PostDown = iptables -D FORWARD -i ${created.wgInterface} -o eth1 -s ${config.wireguard.subnet} -d ${fakerSubnet2} -j ACCEPT; iptables -D FORWARD -i eth1 -o ${created.wgInterface} -s ${fakerSubnet2} -d ${config.wireguard.subnet} -j ACCEPT; iptables -t nat -D POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet2} -o eth1 -j MASQUERADE`,
      );
    });
  });

  describe('Get Node WG Config', () => {
    it('should get node config', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      const result = await service.getNodeWGConfig(created.id);

      expect(result).toMatchObject({
        address: `${created.address}/32`,
      });
    });
    it('should get gateway node config', async () => {
      const fakerSubnet1 = '10.81.5.0/24';
      const fakerSubnet2 = '10.81.6.0/24';
      const data = makeNodeData({
        isGateway: true,
        gatewayNetworks: [
          { interface: 'eth0', subnet: fakerSubnet1 },
          { interface: 'eth1', subnet: fakerSubnet2 },
        ],
      });

      const created = await service.createNode(data);

      const result = await service.getNodeWGConfig(created.id);

      expect(result).toMatchObject({
        address: `${created.address}/32`,
        postUp: [
          `iptables -t nat -A POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet1} -o eth0 -j MASQUERADE`,
          `iptables -t nat -A POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet2} -o eth1 -j MASQUERADE`,
        ],
        postDown: [
          `iptables -t nat -D POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet1} -o eth0 -j MASQUERADE`,
          `iptables -t nat -D POSTROUTING -s ${config.wireguard.subnet} -d ${fakerSubnet2} -o eth1 -j MASQUERADE`,
        ],
      });
    });
  });

  describe('Update Node', () => {
    it('should update node and update wireguard config', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);

      jest.clearAllMocks();

      const update = makeNodeData();

      const result = await service.updateNode(created.id, update);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/wireguard/wg0.conf`,
        expect.stringContaining(update.address as string),
        'utf-8',
        0o600,
      );
      expect(mockSyncConf).toHaveBeenCalledTimes(1);

      expect(result.name).toEqual(update.name);
    });
  });

  describe('Delete Node', () => {
    it('should delete the node and its services and update WireGuard', async () => {
      const data = makeNodeData();

      const created = await service.createNode(data);
      const other = await service.createNode(makeNodeData());
      const domain = 'shared.example.test';
      await httpServiceRepository.save([
        { nodeId: created.id, name: 'app', domain, pathLocation: '/app' },
        { nodeId: other.id, name: 'api', domain, pathLocation: '/api' },
      ]);
      const streams = await tcpServiceRepository.save([
        {
          nodeId: created.id,
          name: 'db',
          proto: 'tcp',
          port: 15001,
          backendPort: 5432,
        },
        {
          nodeId: created.id,
          name: 'dns',
          proto: 'udp',
          port: 15002,
          backendPort: 53,
        },
        {
          nodeId: other.id,
          name: 'ssh',
          proto: 'tcp',
          port: 15003,
          backendPort: 22,
        },
      ]);

      jest.clearAllMocks();

      await service.deleteNode(created.id);

      expect(await httpServiceRepository.countBy({ nodeId: created.id })).toBe(
        0,
      );
      expect(await tcpServiceRepository.countBy({ nodeId: created.id })).toBe(
        0,
      );
      expect(await httpServiceRepository.countBy({ nodeId: other.id })).toBe(1);
      expect(await tcpServiceRepository.countBy({ nodeId: other.id })).toBe(1);
      expect(mockRemoveFile).toHaveBeenCalledTimes(3);
      expect(mockRemoveFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${domain}/app.conf`,
      );
      for (const stream of streams.filter((s) => s.nodeId === created.id)) {
        expect(mockRemoveFile).toHaveBeenCalledWith(
          `/etc/nginx/stream.d/n${created.id}s${stream.id}_stream.conf`,
        );
      }

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/wireguard/wg0.conf`,
        expect.any(String),
        'utf-8',
        0o600,
      );
      expect(mockSyncConf).toHaveBeenCalledTimes(1);

      await expect(service.getNode(created.id)).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  });
});
