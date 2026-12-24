// Public exports of the api module. Other modules import only this file.
export { denyAll } from './auth.js';
export type { ApiRouteConfig, AuthContext, Authenticate, RouteLimit } from './auth.js';
export { registerApi, type ApiOptions } from './register.js';
export {
  ADDRESS_LIMIT,
  API_LIMIT,
  createAttemptLimit,
  PUBLIC_LIMIT,
  type AttemptLimit,
} from './rate-limit.js';
export { BODY_LIMIT, PUBLIC_ROUTES, type ApiFeature } from './route-rules.js';
export {
  listResponseSchema,
  pageInfo,
  pagedQuerySchema,
  pagedResponseSchema,
} from '../../shared/pagination.js';
