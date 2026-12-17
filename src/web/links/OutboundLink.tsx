import { Anchor } from '@mantine/core';
import type { ReactNode } from 'react';

/** Only an address of the web becomes an anchor: never `javascript:` or `data:`. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * A stored long URL. It is an anchor only when it starts with `http://` or `https://` (always true
 * for a stored link, checked again here); anything else is plain text. The anchor opens a new tab
 * that cannot reach this one and is sent no referrer.
 */
export function OutboundLink({
  url,
  children,
  c,
  size,
  truncate,
}: {
  url: string;
  children?: ReactNode;
  c?: string;
  size?: string;
  /** Cut a long address at the end of the line with an ellipsis. */
  truncate?: boolean;
}) {
  if (!isWebUrl(url)) return <span>{children ?? url}</span>;
  return (
    <Anchor
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      c={c}
      size={size}
      {...(truncate ? { truncate: 'end' as const, display: 'block' } : {})}
    >
      {children ?? url}
    </Anchor>
  );
}
