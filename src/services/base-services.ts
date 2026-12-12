import { Service } from 'typedi';
import { Node } from '../database/models/node';
import { isIP, isIPv4 } from 'node:net';
import { NodeRepository } from '../repositories/node-repository';
import { NotFoundError } from 'routing-controllers';
import IP_CIDR from '../utils/ip-cidr';
import Net from '../utils/net';
import { ValidationError } from '../utils/errors/validation-error';
import config from '../config';
import { DomainsService } from './domains-service';
import { Logger } from '../logger';

@Service()
export class BaseServices {
  constructor(
    private readonly nodeRepo: NodeRepository,
    private readonly domainSvc: DomainsService,
  ) {}

  protected async checkNodePort(
    nodeId: number,
    port: number | null,
    host?: string,
    ssl?: boolean,
  ): Promise<void> {
    const node = await this.nodeRepo.findOne({
      where: { id: nodeId },
    });

    if (!node) {
      throw new NotFoundError('Node not found!');
    }

    if (
      node.isLocal &&
      ['127.0.0.1', 'localhost'].includes(host) &&
      +port !== +config.app.port
    ) {
      throw new ValidationError({
        body: [
          {
            field: 'backendHost',
            message: `Cannot use localhost as backendHost for local node.`,
          },
        ],
      });
    }

    const server =
      (node.isGateway || node.isLocal) && host ? host : node.address;
    const address = node.isGateway
      ? await BaseServices.resolveGatewayBackend(node, host)
      : server;
    if (!address) {
      throw new ValidationError({
        body: [
          {
            field: 'backendHost',
            message:
              'Backend must resolve to addresses within the gateway networks.',
          },
        ],
      });
    }

    // UDP services only need destination validation.
    if (port === null) return;

    const portAvailable = await Net.checkPort(address, port, ssl);

    if (!portAvailable) {
      throw new ValidationError({
        body: [
          {
            field: 'backendPort',
            message: `Unable to connect to port ${port} in ${server}`,
          },
        ],
      });
    }
  }

  static async resolveGatewayBackend(
    node: Node,
    host?: string,
  ): Promise<string | null> {
    if (!host || host === node.address) return node.address;
    const addresses = isIP(host)
      ? [host]
      : await Net.nslookup(host, node.address);
    if (!addresses?.length) {
      throw new ValidationError({
        body: [
          {
            field: 'backendHost',
            message: `Cannot resolve ${host} through gateway ${node.name}. Check its DNS and retry.`,
          },
        ],
      });
    }
    const allowed = addresses.every(
      (ip) =>
        isIPv4(ip) &&
        node.gatewayNetworks?.some(
          ({ subnet }) =>
            !subnet.includes(':') && IP_CIDR.belongsToSubnet(ip, subnet),
        ),
    );
    return allowed ? addresses[0] : null;
  }

  protected async checkOrCreateDomain(domain: string): Promise<void> {
    if (domain) {
      try {
        await this.domainSvc.createDomainIfNotExists(domain);
      } catch (err: any) {
        Logger.error(
          `Error creating or checking domain ${domain}: ${err.message}`,
          err,
        );
        if (err instanceof ValidationError) {
          throw err;
        }
        throw new ValidationError({
          body: [
            {
              field: 'domain',
              message: `Unable to create or use this domain`,
            },
          ],
        });
      }
    }
  }
}
