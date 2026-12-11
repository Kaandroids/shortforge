import { z } from 'zod';
import { passwordSchema, usernameSchema } from './accounts.js';
import { t } from './strings.js';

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

/** The site name: 1 to 64 characters after trimming. */
export const siteNameSchema = z
  .string()
  .trim()
  .min(1, t('site.nameInvalid'))
  .max(64, t('site.nameInvalid'));

/** Whether first-run setup is still open, from `GET /setup`. */
export const setupStatusSchema = z.object({ required: z.boolean() }).meta({ id: 'SetupStatus' });

/**
 * The setup form. The username and password rules are applied by `createUser`, so the same
 * messages come back whichever way the user is made.
 */
export const setupBodySchema = z.strictObject({
  token: z.string().max(200).optional(),
  siteName: siteNameSchema,
  username: usernameSchema,
  password: passwordSchema,
});

/** The answer of `POST /setup`. */
export const setupDoneSchema = z.object({ username: z.string() }).meta({ id: 'SetupDone' });

export type SetupBody = z.infer<typeof setupBodySchema>;
