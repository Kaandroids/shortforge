import { BrowserRouter } from 'react-router';
import { PublicStatsPage } from './PublicStatsPage.js';

/** The keyword of a `/{keyword}+` path, or undefined for any other path. */
export function keywordOfPath(pathname: string): string | undefined {
  return /^\/([A-Za-z0-9_-]{1,100})(?:\+|%2B)\/?$/i.exec(pathname)?.[1];
}

/** The root of a path outside `/admin`: no shell and no session, its router has no basename. */
export default function PublicStatsRoot() {
  const keyword = keywordOfPath(window.location.pathname);
  return (
    <BrowserRouter>
      {keyword === undefined ? null : <PublicStatsPage keyword={keyword} />}
    </BrowserRouter>
  );
}
