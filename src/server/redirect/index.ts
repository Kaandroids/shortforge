// Public exports of the redirect module. Other modules import only this file.
export { createRedirect, type Redirect, type RedirectDeps } from './feature.js';
export type { ClickJob } from './click-writer.js';
export { pages as errorPages } from './pages.js';
