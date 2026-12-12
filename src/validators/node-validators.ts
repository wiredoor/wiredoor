import { ObjectSchema } from 'joi';
import Joi from './joi-validator';
import { FilterQueryDto } from '../repositories/filters/repository-query-filter';
import IP_CIDR from '../utils/ip-cidr';
import config from '../config';
import Net from '../utils/net';
import { ValidationError } from '../utils/errors/validation-error';
import { isIPv4 } from 'node:net';
import { GatewayNetwork } from '../database/models/node';
import {
  NET_INTERFACE_PATTERN,
  NODE_NAME_PATTERN,
  ORDER_BY_PATTERN,
} from './regex';

export const gatewayInterfaceValidator = Joi.string()
  .max(15)
  .pattern(NET_INTERFACE_PATTERN)
  .invalid('.', '..');

const subnetValidator = Joi.string()
  .ip({ version: 'ipv4', cidr: 'required' })
  .custom((value: string) => {
    const [network] = IP_CIDR.cidrToRange(value);
    return IP_CIDR.longToIp(network) + '/' + Number(value.split('/')[1]);
  })
  .required();

export const gatewayNetworkValidator = subnetValidator
  .custom((value, helpers) => {
    const [start, end] = IP_CIDR.cidrToRange(value);
    const isPrivate = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some(
      (cidr) => {
        const [min, max] = IP_CIDR.cidrToRange(cidr);
        return start >= min && end <= max;
      },
    );
    return isPrivate ? value : helpers.error('any.invalid');
  })
  .messages({ 'any.invalid': 'Gateway updates require a private IPv4 subnet' });

export const gatewayNetworksValidator = Joi.array()
  .items(
    Joi.object({
      interface: gatewayInterfaceValidator.required(),
      subnet: subnetValidator,
    }),
  )
  .min(1)
  .unique('interface')
  .required();

export async function validateGatewayNetworks(
  networks: GatewayNetwork[],
  assigned: string[],
): Promise<GatewayNetwork[]> {
  const reject = (message: string): never => {
    throw new ValidationError({
      body: [{ field: 'gatewayNetworks', message }],
    });
  };
  const { error, value } = gatewayNetworksValidator.validate(networks);
  if (error) reject(error.message);

  const endpoint = await Net.getWireguardIP();
  const reserved = [
    '0.0.0.0/8',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '224.0.0.0/3',
    config.wireguard.subnet,
    ...IP_CIDR.connectedSubnets(),
    ...assigned,
  ];
  if (isIPv4(endpoint)) reserved.push(`${endpoint}/32`);

  for (const { subnet } of value) {
    if (
      reserved.some(
        (cidr) => !cidr.includes(':') && IP_CIDR.overlaps(subnet, cidr),
      )
    ) {
      reject(
        `Gateway subnet ${subnet} overlaps a reserved or assigned network`,
      );
    }
    reserved.push(subnet);
  }
  return value;
}

export interface NodeFilterQueryParams extends FilterQueryDto {
  limit?: number;
  page?: number;
  orderBy?: string;
  type?: 'nodes' | 'gateways';
  wgInterface?: string;
}

export interface NodeFilterStreamParams extends NodeFilterQueryParams {
  token?: string;
}

export interface CreateNodeType {
  name: string;
  dns?: string;
  keepalive?: number;
  address?: string;
  interface?: string;
  allowInternet?: boolean;
  advanced?: boolean;
  enabled?: boolean;
  gatewayNetworks?: GatewayNetwork[];
  isGateway?: boolean;
}

export interface NodeClientParams extends CreateNodeType {
  wgInterface: string;
  preSharedKey: string;
  publicKey: string;
  privateKey: string;
  clientIp?: string;
  latestHandshakeTimestamp?: number;
  transferRx?: number;
  transferTx?: number;
  status?: 'online' | 'offline' | 'idle';
}

export const nodeFilterValidator: ObjectSchema<NodeFilterQueryParams> =
  Joi.object({
    limit: Joi.number().optional(),
    page: Joi.number().optional(),
    orderBy: Joi.string().pattern(ORDER_BY_PATTERN).optional(),
    type: Joi.string().valid('nodes', 'gateways').optional(),
  });

export const createNodeValidator: ObjectSchema<CreateNodeType> = Joi.object({
  id: Joi.number().optional(),
  name: Joi.string()
    .max(253)
    .pattern(NODE_NAME_PATTERN)
    .messages({
      'string.pattern.base': '{{#label}} must be a valid hostname',
    })
    .required(),
  dns: Joi.string()
    .custom((value, helpers) => {
      const ips = value.split(/[,\s]+/).filter(Boolean);
      for (const ip of ips) {
        const valid = Joi.attempt(
          ip,
          Joi.string().ip({ version: ['ipv4', 'ipv6'], cidr: 'forbidden' }),
        );
        if (!valid) return helpers.error('any.invalid');
      }
      return value;
    }, 'DNS list validation')
    .optional()
    .allow('', null)
    .label('DNS Servers')
    .messages({
      'any.invalid': 'Each DNS entry must be a valid IP address (IPv4 or IPv6)',
    }),
  keepalive: Joi.number()
    .integer()
    .min(0)
    .max(120)
    .default(25)
    .optional()
    .label('Persistent Keepalive'),
  address: Joi.string()
    .allow('')
    .ip({ version: 'ipv4', cidr: 'forbidden' })
    .optional(),
  allowInternet: Joi.boolean().optional(),
  isGateway: Joi.boolean().optional(),
  advanced: Joi.boolean().optional(),
  gatewayNetworks: Joi.when('isGateway', {
    is: true,
    then: gatewayNetworksValidator,
    otherwise: Joi.valid(null).optional(),
  }),
  // interface: Joi.string().optional(),
  // enabled: Joi.boolean().optional(),
});
