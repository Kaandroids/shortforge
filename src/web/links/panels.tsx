import type { ReactNode } from 'react';
import type { LinkBody } from '../../shared/links.js';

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

/** The registered panels. Empty until a module registers one: the page then says so. */
export const linkDetailPanels: LinkDetailPanel[] = [];
