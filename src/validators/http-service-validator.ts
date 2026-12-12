import { ObjectSchema, ValidationError } from 'joi';
import Joi from './joi-validator';
import { isValidAuthBypassRoute } from './auth-bypass-route';
import { FilterQueryDto } from '../repositories/filters/repository-query-filter';
import { nslookupResolvesServerIp } from './domain-validator';
import Container from 'typedi';
import { DomainRepository } from '../repositories/domain-repository';
import {
  BACKEND_HOST_PATTERN,
  ORDER_BY_PATTERN,
  SAFE_NGINX_LOCATION_PATTERN,
} from './regex';

export const validateServiceDomain = async (c: string): Promise<string> => {
  if (!c) return c;

  const domain = await Container.get(DomainRepository).getDomainByName(c);

  if (domain) {
    return c;
  }

  const { error } = Joi.string().domain().validate(c);

  if (error) {
    throw new ValidationError(
      `invalid domain`,
      [
        {
          path: ['domain'],
          message: `This field must contain a valid domain name`,
          type: 'Error',
        },
      ],
      null,
    );
  }

  return nslookupResolvesServerIp(c);
};

const validateBypassPaths = (input: string): string => {
  if (!input) return '';

  const lines = input
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  for (const [i, line] of lines.entries()) {
    if (!isValidAuthBypassRoute(line)) {
      throw new ValidationError(
        `invalid authentication exception at line ${i + 1}`,
        [
          {
            path: ['skipAuthRoutes'],
            message: `Line ${i + 1} must be a safe path (/) or regular expression (^)`,
            type: 'bypass.path.invalid',
          },
        ],
        input,
      );
    }
  }

  return input;
};

const pathLocationSchema = Joi.string()
  .trim(false)
  .min(1)
  .max(40)
  .pattern(SAFE_NGINX_LOCATION_PATTERN)
  .messages({
    'string.pattern.base':
      'Path Location must be an absolute URL path containing only letters, numbers, "/", ".", "_", "~", and "-"',
  });

export const ttlValidator = Joi.string()
  .pattern(/^\d+\s*(s|m|h|d)$/)
  .allow('')
  .message('TTL must be a string like "30s", "10m", "2h", "1d"')
  .optional();

export interface HttpServiceType {
  name: string;
  domain?: string;
  pathLocation?: string;
  backendHost?: string;
  backendPort?: number;
  backendProto?: string;
  allowedIps?: string[];
  blockedIps?: string[];
  requireAuth?: boolean;
  skipAuthRoutes?: string;
  enabled?: boolean;
  ttl?: string;
  expiresAt?: Date;
}

export interface HttpServiceFilterQueryParams extends FilterQueryDto {
  limit?: number;
  page?: number;
  orderBy?: string;
  nodeId?: number;
  domain?: string;
}

export const httpServiceFilterValidator: ObjectSchema<HttpServiceFilterQueryParams> =
  Joi.object({
    limit: Joi.number().optional(),
    page: Joi.number().optional(),
    orderBy: Joi.string().pattern(ORDER_BY_PATTERN).optional(),
    nodeId: Joi.number().optional(),
    domain: Joi.string().optional(),
  });

export const httpServiceValidator: ObjectSchema<HttpServiceType> = Joi.object({
  id: Joi.any().strip(),
  name: Joi.string().required(),
  domain: Joi.string()
    .lowercase()
    .allow(null, '')
    .external(validateServiceDomain)
    .optional(),
  pathLocation: pathLocationSchema.optional(),
  backendProto: Joi.string().valid('http', 'https').allow(null).optional(),
  backendHost: Joi.string()
    .pattern(BACKEND_HOST_PATTERN)
    .allow(null)
    .invalid('localhost')
    .optional(),
  backendPort: Joi.number().port().optional(),
  allowedIps: Joi.array()
    .items(Joi.string().ip({ cidr: 'optional' }).optional())
    .allow(null)
    .optional(),
  blockedIps: Joi.array()
    .items(Joi.string().ip({ cidr: 'optional' }).optional())
    .allow(null)
    .optional(),
  requireAuth: Joi.boolean().when('domain', {
    is: Joi.string().required(),
    then: Joi.boolean().allow(null).optional(),
    otherwise: Joi.boolean().valid(false).allow(null).optional(),
  }),
  skipAuthRoutes: Joi.string().external(validateBypassPaths).allow('', null),
  ttl: ttlValidator,
}).or('domain', 'pathLocation');
