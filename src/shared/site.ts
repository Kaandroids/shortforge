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
  .max(64, t('site.nameInvalid'))
  // No control or format characters (bidi overrides, zero-width): the name is shown on the public
  // sign-in page. U+2028 and U+2029 separate lines and are refused too.
  .refine((name) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name), t('site.nameInvalid'));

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

/** The body of `PATCH /site`. */
export const siteBodySchema = z.strictObject({ siteName: siteNameSchema });

/** The address of a package or of the geolocation database: http or https only. */
const httpUrlSchema = z.url({ protocol: /^https?$/ });

/** One entry of the third-party list. `date` (a release month) is for the geolocation database. */
export const componentSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    licence: z.string().min(1),
    url: httpUrlSchema,
    date: z.string().optional(),
  })
  .meta({ id: 'AboutComponent' });

export type Component = z.infer<typeof componentSchema>;

/** The answer of `GET /about`. */
export const aboutSchema = z
  .object({
    version: z.string(),
    yourls: z.object({ name: z.string(), url: httpUrlSchema, licence: z.string() }),
    components: z.array(componentSchema),
  })
  .meta({ id: 'About' });

export type About = z.infer<typeof aboutSchema>;
