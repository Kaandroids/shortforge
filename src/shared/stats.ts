import { z } from 'zod';

// The click-field rules, used by deriveClickFields, by recordClick and by the statistics answers.

/** Browser names that are stored, as Bowser names them. Any other name is stored as `Other`. */
export const BROWSERS = [
  'Chrome',
  'Chromium',
  'Firefox',
  'Safari',
  'Microsoft Edge',
  'Opera',
  'Samsung Internet for Android',
  'Yandex Browser',
  'UC Browser',
  'Vivaldi',
  'Internet Explorer',
  'Android Browser',
  'Electron',
  'Other',
] as const;

/** Operating-system names that are stored, as Bowser names them. Any other name is `Other`. */
export const OPERATING_SYSTEMS = [
  'Windows',
  'macOS',
  'iOS',
  'Android',
  'Linux',
  'Chrome OS',
  'Windows Phone',
  'HarmonyOS',
  'Other',
] as const;

export const DEVICES = ['desktop', 'mobile', 'tablet', 'bot', 'other'] as const;

export type Device = (typeof DEVICES)[number];

/** The longest host name, in characters. */
export const MAX_REFERRER_HOST_LENGTH = 253;

/** The five coarse fields of one click; every one may be null. */
export const clickFieldsSchema = z.object({
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  referrerHost: z
    .string()
    .min(1)
    .max(MAX_REFERRER_HOST_LENGTH)
    .refine((host) => host === host.toLowerCase())
    .nullable(),
  browser: z.enum(BROWSERS).nullable(),
  os: z.enum(OPERATING_SYSTEMS).nullable(),
  device: z.enum(DEVICES).nullable(),
});

export type ClickFields = z.infer<typeof clickFieldsSchema>;
