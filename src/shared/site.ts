import { z } from 'zod';

/** The public facts about the site, from `GET /site`. */
export const siteSchema = z
  .object({
    siteName: z.string(),
    publicUrl: z.string(),
    publicStats: z.boolean(),
    siteTimezone: z.string(),
  })
  .meta({ id: 'Site' });

export type Site = z.infer<typeof siteSchema>;
