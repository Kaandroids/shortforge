/**
 * The bookmarklet: a `javascript:` address that opens this site's quick-shorten page in a new tab,
 * with the address and title of the page it runs on. It carries no credential: the new tab sends
 * the session cookie itself, and the page's own request carries this site's `Origin`.
 *
 * `publicUrl` is the origin of the site (`GET /site`). It enters the code through `JSON.stringify`,
 * so no character of it can end the string. The page address and title are encoded with
 * `encodeURIComponent` when the bookmarklet runs. `noopener` keeps the new tab from reaching the
 * page it was opened from.
 */
export function bookmarkletCode(publicUrl: string): string {
  const target = JSON.stringify(`${publicUrl}/admin/new?url=`);
  return (
    `javascript:(function(){window.open(${target}+encodeURIComponent(location.href)` +
    `+'&title='+encodeURIComponent(document.title),'_blank','noopener')})();`
  );
}
