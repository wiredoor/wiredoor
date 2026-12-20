import Container from 'typedi';
import { loadApp } from '../../main';
import { DataSource } from 'typeorm';
import { HttpServicesService } from '../../services/http-services-service';
import { HttpServiceRepository } from '../../repositories/http-service-repository';
import { HttpServiceQueryFilter } from '../../repositories/filters/http-service-query-filter';
import { NodeRepository } from '../../repositories/node-repository';
import { NodesService } from '../../services/nodes-service';
import { NodeQueryFilter } from '../../repositories/filters/node-query-filter';
import WireguardService from '../../services/wireguard/wireguard-service';
import { WgInterfaceRepository } from '../../repositories/wg-interface-repository';
import { makeNodeData } from './stubs/node.stub';
import { Node } from '../../database/models/node';
import { makeHttpServiceData } from './stubs/http-service.stub';
import {
  mockCLIExec,
  mockIsPath,
  mockNslookup,
  mockRemoveFile,
  mockSaveToFile,
} from '../.jest/global-mocks';
import { PatService } from '../../services/pat-service';
import { PersonalAccessTokenRepository } from '../../repositories/personal-access-token-repository';
import { PatQueryFilter } from '../../repositories/filters/pat-query-filter';
import { TcpServiceRepository } from '../../repositories/tcp-service-repository';
import { TcpServicesService } from '../../services/tcp-services-service';
import { TcpServiceQueryFilter } from '../../repositories/filters/tcp-service-query-filter';
import { DomainRepository } from '../../repositories/domain-repository';
import { DomainsService } from '../../services/domains-service';
import { DomainQueryFilter } from '../../repositories/filters/domain-query-filter';
import { PagedData } from '../../repositories/filters/repository-query-filter';
import { HttpService } from '../../database/models/http-service';
import ServerUtils from '../../utils/server';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
let app;
let dataSource: DataSource;

beforeAll(async () => {
  app = await loadApp();
  dataSource = Container.get<DataSource>('dataSource');
});

afterAll(async () => {});

describe('HTTP Services Service', () => {
  let repository: HttpServiceRepository;
  let service: HttpServicesService;
  let filter: HttpServiceQueryFilter;

  let node: Node;
  let nodeRepository: NodeRepository;
  let tcpServiceRepository: TcpServiceRepository;
  let patRepository: PersonalAccessTokenRepository;
  let domainRepository: DomainRepository;
  let nodesService: NodesService;
  let tcpServicesService: TcpServicesService;
  let patService: PatService;
  let domainService: DomainsService;

  beforeEach(async () => {
    repository = new HttpServiceRepository(dataSource);
    filter = new HttpServiceQueryFilter(repository);

    nodeRepository = new NodeRepository(dataSource);
    tcpServiceRepository = new TcpServiceRepository(dataSource);
    patRepository = new PersonalAccessTokenRepository(dataSource);
    domainRepository = new DomainRepository(dataSource);

    patService = new PatService(
      patRepository,
      new PatQueryFilter(patRepository),
    );
    domainService = new DomainsService(
      domainRepository,
      new DomainQueryFilter(domainRepository),
    );
    tcpServicesService = new TcpServicesService(
      tcpServiceRepository,
      new TcpServiceQueryFilter(tcpServiceRepository),
      nodeRepository,
      domainService,
    );
    service = new HttpServicesService(
      repository,
      filter,
      nodeRepository,
      domainService,
    );

    nodesService = new NodesService(
      nodeRepository,
      new NodeQueryFilter(nodeRepository),
      new WireguardService(
        new WgInterfaceRepository(dataSource),
        nodeRepository,
      ),
      service,
      tcpServicesService,
      patService,
    );

    node = await nodesService.createNode(makeNodeData());

    jest.clearAllMocks();
  });

  afterEach(async () => {
    await repository.clear();
    await nodeRepository.clear();
    jest.clearAllMocks();
  });

  describe('Initialization', () => {
    it('should update server configuration files for all HTTP Services when initialize', async () => {
      const serviceData1 = makeHttpServiceData({ backendPort: 80 });
      const serviceData2 = makeHttpServiceData({ backendPort: 81 });
      const serviceData3 = makeHttpServiceData({ backendPort: 82 });

      const httpService1 = await repository.save({
        ...serviceData1,
        nodeId: node.id,
      });
      const httpService2 = await repository.save({
        ...serviceData2,
        domain: '',
        pathLocation: '/custom',
        nodeId: node.id,
      });
      const httpService3 = await repository.save({
        ...serviceData3,
        pathLocation: '/path/to/location',
        nodeId: node.id,
      });

      mockNslookup.mockImplementation(
        jest.fn(() => {
          return true;
        }),
      );

      await service.initialize();

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/conf.d/${serviceData1.domain}.conf`,
        expect.stringContaining(` ${httpService1.domain};`),
      );
      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData1.domain}/__main.conf`,
        expect.stringContaining(
          `${serviceData1.backendProto}://$node${node.id}service${httpService1.id}:${serviceData1.backendPort}`,
        ),
      );
      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/default/custom.conf`,
        expect.stringContaining(
          `${serviceData2.backendProto}://$node${node.id}service${httpService2.id}:${serviceData2.backendPort}`,
        ),
      );
      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/conf.d/${serviceData3.domain}.conf`,
        expect.stringContaining(` ${httpService3.domain};`),
      );
      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData3.domain}/path-to-location.conf`,
        expect.stringContaining(
          `${serviceData3.backendProto}://$node${node.id}service${httpService3.id}:${serviceData3.backendPort}`,
        ),
      );
    });
  });

  describe('List HTTP Services', () => {
    it('should apply both node and domain filters in either order', async () => {
      const other = await nodesService.createNode(makeNodeData());
      const own = await repository.save({
        ...makeHttpServiceData(),
        nodeId: node.id,
      });
      const foreign = await repository.save({
        ...makeHttpServiceData({ domain: 'other.example' }),
        nodeId: other.id,
      });

      for (const params of [
        { domain: foreign.domain, nodeId: other.id },
        { nodeId: other.id, domain: foreign.domain },
      ]) {
        await expect(
          service.getNodeHttpServices(node.id, { ...params, limit: 1 }),
        ).resolves.toMatchObject({ data: [], total: 0 });
      }
      await expect(
        service.getNodeHttpServices(node.id, { domain: own.domain }),
      ).resolves.toEqual([expect.objectContaining({ id: own.id })]);
    });

    it('should list all HTTP Services for certain node', async () => {
      const serviceData = makeHttpServiceData();
      const httpService = await repository.save({
        ...serviceData,
        nodeId: node.id,
      });

      const result = await service.getNodeHttpServices(node.id, {});

      expect((result as HttpService[]).length).toEqual(1);
      expect(result[0].name).toEqual(httpService.name);
    });
    it('should list HTTP Services paginated for certain node', async () => {
      const serviceData = makeHttpServiceData();
      await repository.save({
        ...serviceData,
        nodeId: node.id,
      });

      const result = await service.getNodeHttpServices(node.id, { limit: 1 });

      expect((result as PagedData<HttpService>).data.length).toEqual(1);
    });
  });

  describe('Create HTTP Service', () => {
    it('should create HTTP Service and save server configuration file', async () => {
      const serviceData = makeHttpServiceData({
        blockedIps: ['192.0.2.0/24'],
      });

      mockNslookup.mockImplementation(
        jest.fn(() => {
          return false;
        }),
      );
      jest.spyOn(ServerUtils, 'verifyDomainHttp01').mockResolvedValue(false);

      const result = await service.createHttpService(node.id, serviceData);

      expect(result.id).toBeDefined();
      expect(result.domain).toEqual(serviceData.domain);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/conf.d/${serviceData.domain}.conf`,
        expect.stringContaining(` ${serviceData.domain};`),
      );

      expect(mockCLIExec.mock.calls).toEqual([
        [
          expect.stringMatching(
            new RegExp(`openssl.*${serviceData.domain?.replace('.', '\\.')}.*`),
          ),
        ],
        [
          expect.stringMatching(
            new RegExp(`openssl.*${serviceData.domain?.replace('.', '\\.')}.*`),
          ),
        ],
        [
          expect.stringMatching(
            new RegExp(`openssl.*${serviceData.domain?.replace('.', '\\.')}.*`),
          ),
        ],
        ['nginx -t'],
        ['nginx -t'],
        ['nginx -s reload'],
      ]);

      const location = `/etc/nginx/locations/${serviceData.domain}/__main.conf`;
      const config = mockSaveToFile.mock.calls.find(
        ([file, content]) =>
          file === location && content.includes('proxy_pass'),
      )?.[1];
      expect(config).toContain(
        `${serviceData.backendProto}://$node${node.id}service${result.id}:${serviceData.backendPort}`,
      );
      expect(config).toMatch(/deny\s+192\.0\.2\.0\/24;/);
      expect(config).not.toMatch(/deny\s+all;/);
    });
    it('should create HTTP Service and call certbot', async () => {
      const serviceData = makeHttpServiceData();

      mockNslookup.mockImplementation(
        jest.fn(() => {
          return true;
        }),
      );

      const result = await service.createHttpService(node.id, serviceData);

      expect(result.id).toBeDefined();
      expect(result.domain).toEqual(serviceData.domain);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/conf.d/${serviceData.domain}.conf`,
        expect.stringContaining(` ${serviceData.domain};`),
      );

      expect(mockCLIExec.mock.calls).toEqual([
        [
          expect.stringMatching(
            new RegExp(`certbot.*${serviceData.domain?.replace('.', '\\.')}.*`),
          ),
        ],
        ['nginx -t'],
        ['nginx -t'],
        ['nginx -s reload'],
      ]);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData.domain}/__main.conf`,
        expect.stringContaining(
          `${serviceData.backendProto}://$node${node.id}service${result.id}:${serviceData.backendPort}`,
        ),
      );
    });

    it('should allow multiple HTTP services to share the same backend target', async () => {
      const sharedBackend = {
        backendHost: '10.99.80.131',
        backendPort: 443,
        backendProto: 'https',
      } as const;

      const serviceData1 = {
        ...makeHttpServiceData({
          ...sharedBackend,
          name: 'argocd',
          domain: 'argocd.example.test',
          pathLocation: '/',
        }),
        backendHost: sharedBackend.backendHost,
      };
      const serviceData2 = {
        ...makeHttpServiceData({
          ...sharedBackend,
          name: 'headlamp',
          domain: 'headlamp.example.test',
          pathLocation: '/',
        }),
        backendHost: sharedBackend.backendHost,
      };

      mockNslookup.mockImplementation(
        jest.fn(() => {
          return true;
        }),
      );

      const created1 = await service.createHttpService(node.id, serviceData1);
      const created2 = await service.createHttpService(node.id, serviceData2);

      expect(created1.backendHost).toEqual(sharedBackend.backendHost);
      expect(created2.backendHost).toEqual(sharedBackend.backendHost);
      expect(created1.backendPort).toEqual(sharedBackend.backendPort);
      expect(created2.backendPort).toEqual(sharedBackend.backendPort);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData1.domain}/__main.conf`,
        expect.stringContaining(
          `${serviceData1.backendProto}://$node${node.id}service${created1.id}:${serviceData1.backendPort}`,
        ),
      );
      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData2.domain}/__main.conf`,
        expect.stringContaining(
          `${serviceData2.backendProto}://$node${node.id}service${created2.id}:${serviceData2.backendPort}`,
        ),
      );
    });
  });

  describe('Update HTTP Service', () => {
    it('should reject a conflicting route before removing the old configuration', async () => {
      await service.createHttpService(node.id, {
        name: 'dashboard',
        pathLocation: '/',
        backendPort: 8080,
      });
      const other = await service.createHttpService(node.id, {
        name: 'other',
        pathLocation: '/app',
        backendPort: 8081,
      });
      jest.clearAllMocks();
      await expect(
        service.updateHttpService(other.id, { pathLocation: '/' }),
      ).rejects.toMatchObject({ httpCode: 422 });
      expect(mockRemoveFile).not.toHaveBeenCalled();
      expect(mockSaveToFile).not.toHaveBeenCalled();
      expect((await repository.findOneBy({ id: other.id })).pathLocation).toBe(
        '/app',
      );
    });

    it('should disable auth when the domain is cleared', async () => {
      const created = await service.createHttpService(node.id, {
        name: 'auth service',
        pathLocation: '/app',
        backendPort: 8080,
      });
      await repository.update(created.id, { requireAuth: true });
      const updated = await service.updateHttpService(created.id, {
        domain: '',
      });
      expect(updated.domain).toBeFalsy();
      expect(updated.requireAuth).toBe(false);
    });
    it('should update HTTP Service and save server configuration file', async () => {
      const serviceData = makeHttpServiceData();

      const created = await service.createHttpService(node.id, serviceData);

      jest.clearAllMocks();

      const update = makeHttpServiceData({
        backendProto: 'https',
        backendPort: 443,
      });

      const result = await service.updateHttpService(created.id, update);

      expect(result.domain).toEqual(update.domain);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/conf.d/${update.domain}.conf`,
        expect.stringContaining(` ${update.domain};`),
      );

      expect(mockCLIExec.mock.calls).toEqual([
        [
          expect.stringMatching(
            new RegExp(`certbot.*${update.domain?.replace('.', '\\.')}.*`),
          ),
        ],
        ['nginx -t'],
        [
          `conntrack -D -p tcp --dst ${created.node.address} --dport ${created.backendPort}`,
        ],
        ['nginx -t'],
        ['nginx -s reload'],
      ]);
    });
  });

  describe('HTTP route ownership', () => {
    it.each([undefined, null, ''])(
      'should reject a second root route with domain %p',
      async (domain) => {
        await service.createHttpService(node.id, {
          name: 'dashboard',
          pathLocation: '/',
          backendPort: 8080,
        });
        const otherNode = await nodesService.createNode(makeNodeData());
        jest.clearAllMocks();
        await expect(
          service.createHttpService(otherNode.id, {
            name: 'collision',
            domain,
            pathLocation: '/',
            backendPort: 8081,
          }),
        ).rejects.toMatchObject({ httpCode: 422 });
        expect(mockSaveToFile).not.toHaveBeenCalled();
        expect(mockCLIExec).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['/', '/__main'],
      ['/a/b', '/a-b'],
    ])('should reject filename aliases %s and %s', async (first, second) => {
      await service.createHttpService(node.id, {
        name: 'existing',
        pathLocation: first,
        backendPort: 8080,
      });
      jest.clearAllMocks();
      await expect(
        service.createHttpService(node.id, {
          name: 'collision',
          pathLocation: second,
          backendPort: 8081,
        }),
      ).rejects.toMatchObject({ httpCode: 422 });
      expect(mockSaveToFile).not.toHaveBeenCalled();
    });

    it('should allow separate paths on the default host', async () => {
      const root = await service.createHttpService(node.id, {
        name: 'root',
        pathLocation: '/',
        backendPort: 8080,
      });
      const appService = await service.createHttpService(node.id, {
        name: 'app',
        domain: '',
        pathLocation: '/app',
        backendPort: 8081,
      });
      expect(root.id).not.toBe(appService.id);
      expect(appService.domain).toBeFalsy();
    });
  });

  describe('Disable HTTP Service', () => {
    it('should disable HTTP Service and remove server configuration file', async () => {
      const serviceData = makeHttpServiceData();

      const created = await service.createHttpService(node.id, serviceData);

      jest.clearAllMocks();

      const result = await service.disableService(created.id);

      expect(result.enabled).toEqual(false);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData.domain}/__main.conf`,
        expect.stringMatching(
          /root\s+\/etc\/nginx\/default_pages;\s+return\s+404;/,
        ),
      );

      expect(mockRemoveFile).toHaveBeenCalledWith(
        expect.stringContaining('__main.conf'),
      );

      expect(mockCLIExec.mock.calls).toEqual([
        [
          `conntrack -D -p tcp --dst ${created.node.address} --dport ${created.backendPort}`,
        ],
        ['nginx -s reload'],
      ]);
    });
  });

  describe('Enable HTTP Service', () => {
    it('should enable HTTP Service and create server configuration file', async () => {
      const serviceData = makeHttpServiceData();

      const created = await service.createHttpService(node.id, serviceData);

      await service.disableService(created.id);

      jest.clearAllMocks();

      const result = await service.enableService(created.id);

      expect(result.enabled).toEqual(true);

      expect(mockSaveToFile).toHaveBeenCalledWith(
        `/etc/nginx/locations/${serviceData.domain}/__main.conf`,
        expect.stringContaining(
          `${serviceData.backendProto}://$node${node.id}service${result.id}:${serviceData.backendPort}`,
        ),
      );

      expect(mockCLIExec.mock.calls).toEqual([
        [
          `conntrack -D -p tcp --dst ${created.node.address} --dport ${created.backendPort}`,
        ],
        ['nginx -t'],
        ['nginx -s reload'],
      ]);
    });
  });

  describe('Delete HTTP Service', () => {
    it('should delete HTTP Service and server config file', async () => {
      const serviceData = makeHttpServiceData();

      mockIsPath.mockImplementation(() => {
        return true;
      });
      const created = await service.createHttpService(node.id, serviceData);

      jest.clearAllMocks();

      await service.deleteHttpService(created.id);

      let transformed = serviceData.pathLocation?.replace(/^\//, '');

      if (!transformed) {
        transformed = '__main';
      } else {
        transformed = transformed.replace(/\//g, '-');
      }

      expect(mockRemoveFile).toHaveBeenCalledWith(
        expect.stringContaining(
          `locations/${serviceData.domain}/${transformed}.conf`,
        ),
      );

      expect(mockCLIExec).toHaveBeenCalledWith('nginx -s reload');
    });
  });

  describe('Ping HTTP Backend Service', () => {
    it('should request backend service', async () => {
      const serviceData = makeHttpServiceData();

      const created = await service.createHttpService(node.id, serviceData);

      jest.clearAllMocks();

      const result = await service.pingHttpServiceBackend(created.id);

      expect(result?.status).toEqual(200);
    });
  });
});
