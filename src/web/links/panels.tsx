import type { ReactNode } from 'react';
import type { LinkBody } from '../../shared/links.js';
import { LinkStatsPanel } from '../stats/LinkStatsPanel.js';

/**
 * A panel of the statistics section of the link detail page. A module that has statistics to show
 * adds its panel by adding an entry to `linkDetailPanels`; the detail page is not edited.
 */
export interface LinkDetailPanel {
  /** Unique; the React key of the panel. */
  id: string;
  /** Panels render in ascending `order`. */
  order: number;
  render(link: LinkBody): ReactNode;
}

/** The registered panels. Empty when no module registers one: the page then says so. */
export const linkDetailPanels: LinkDetailPanel[] = [
  { id: 'stats', order: 10, render: (link) => <LinkStatsPanel link={link} /> },
];
