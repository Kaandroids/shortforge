// Public exports of the redirect module. Other modules import only this file.
export {
  CLICKS_PER_ADDRESS_PER_MINUTE,
  createRedirect,
  MAX_CONCURRENT_LOOKUPS,
  MAX_QUEUED_LOOKUPS,
  type Redirect,
  type RedirectDeps,
} from './feature.js';
export type { ClickJob } from './click-writer.js';
export { pages as errorPages } from './pages.js';
