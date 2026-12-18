import { z } from 'zod'
import { THEME_ACCENTS } from '@slandr/interface'
import { MEDIA_VIEWS } from './search.js'
import { AccountLanguageCodes } from '../i18n/languages.js'
import { tk } from '../i18n/index.js'

export const UserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  image: z.string().url().nullable().optional(),
  createdAt: z.coerce.date(),
})

// What other users can see — never includes email.
export const PublicUserSchema = UserSchema.pick({ id: true, name: true, image: true })

// A list entry for one of your sign-ins (Sessions, 5.7). No tokens.
export const SessionInfoSchema = z.object({
  id: z.string(),
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  createdAt: z.coerce.date(),
  lastActiveAt: z.coerce.date(),
  current: z.boolean(),
})
export type SessionInfo = z.infer<typeof SessionInfoSchema>

export const UserNameSchema = z.string().min(2, tk('Name must be at least 2 characters')).max(64)

export const RegisterSchema = z.object({
  name: UserNameSchema,
  email: z.string().email(tk('Invalid email address')),
  password: z.string().min(8, tk('Password must be at least 8 characters')).max(128),
})

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

// Body of Better Auth's POST /api/auth/update-user. Enforced server-side by
// a before-hook in apps/server/src/lib/auth.ts. No `image`: avatars are set
// by the upload route, never by URL.
export const BioSchema = z.string().trim().max(190, tk('Keep it under 190 characters'))

// Appearance (5.5); Midnight (0.7.7), true black with vibrant accents
// 'custom' (0.8.0): your own theme file (ThemeFileSchema), stored on the account
export const Themes = ['light', 'dark', 'midnight', 'system', 'custom'] as const
// What System uses on a dark device (0.7.7)
export const DarkThemes = ['dark', 'midnight'] as const
// Animated images (0.7.7): avatars, icons, banners, emoji and GIFs. Unset:
// When pointed at for anyone whose device asks for less motion, else Always.
export const AnimatedImages = ['always', 'hover', 'never'] as const
// Animated avatars: like every other image ('same', and unset), or only
// while their person is talking in your call, as the ring around them lights.
export const AnimatedAvatars = ['same', 'speaking'] as const
// In a call, while a share or the speaker is on stage (0.9.13): the others beside the
// picture, under it, or ('auto', and unset) wherever leaves the picture bigger in the window.
export const CallPeoplePlaces = ['auto', 'beside', 'under'] as const
// How much of the app moves (0.9.13): everything, fades without slides ('calm'), or nothing.
// Unset follows the device's reduce-motion setting: off where it asks for less, full elsewhere.
export const Motions = ['full', 'calm', 'off'] as const
// The brand kit's nine, in the order the Appearance page shows them: the Theming Interface's list (0.10.0), the names a
// theme file's shades are keyed by
export const Accents = THEME_ACCENTS
export const Densities = ['cozy', 'compact'] as const
export type Theme = (typeof Themes)[number]
export type Accent = (typeof Accents)[number]
export type Density = (typeof Densities)[number]
export type DarkTheme = (typeof DarkThemes)[number]
export type AnimatedImagesSetting = (typeof AnimatedImages)[number]
export type AnimatedAvatarsSetting = (typeof AnimatedAvatars)[number]
export type CallPeoplePlace = (typeof CallPeoplePlaces)[number]
export type MotionSetting = (typeof Motions)[number]
export const DEFAULT_APPEARANCE = { theme: 'system', darkTheme: 'dark', accent: 'plum', density: 'cozy' } as const
/** The themes drawn on charcoal or black. */
export const isDarkTheme = (theme: string | null | undefined) => theme === 'dark' || theme === 'midnight'

// Letter avatars (5.2): a letter on one of these light pastels, kept apart
// from the accents so a person never looks like part of the interface.
export const AvatarColors = ['gold', 'peach', 'salmon', 'rose', 'lilac', 'sky', 'mint', 'lime'] as const
export type AvatarColor = (typeof AvatarColors)[number]
export const AvatarStyles = ['letter', 'photo'] as const
export type AvatarStyle = (typeof AvatarStyles)[number]
// One letter, of any alphabet
export const AvatarLetterSchema = z.string().trim().regex(/^\p{L}$/u, tk('Use a single letter'))

export const UpdateProfileSchema = z.object({
  name: UserNameSchema.optional(),
  bio: BioSchema.nullable().optional(),
  theme: z.enum(Themes).optional(),
  darkTheme: z.enum(DarkThemes).optional(),
  accent: z.enum(Accents).optional(),
  density: z.enum(Densities).optional(),
  animatedImages: z.enum(AnimatedImages).nullable().optional(),
  animatedAvatars: z.enum(AnimatedAvatars).nullable().optional(),
  // Your accent over a theme's (0.9.8)
  accentOverTheme: z.boolean().optional(),
  // In a call, the others beside a share or under it (0.9.13)
  callPeoplePlace: z.enum(CallPeoplePlaces).nullable().optional(),
  speakMessages: z.boolean().optional(),
  // How much moves (0.9.13); null goes back to following the device
  motion: z.enum(Motions).nullable().optional(),
  // The app's language (0.9.20): one of shared's LANGUAGES (or en-XA, the suites' pseudo-language); null follows the browser
  language: z.enum(AccountLanguageCodes).nullable().optional(),
  // The Media view's masonry or square grid (0.9.18), the same in every server
  mediaView: z.enum(MEDIA_VIEWS).optional(),
  // A server's own theme while you're in it (0.9.18, part ten): on by default; off, every server is in your own
  useServerThemes: z.boolean().optional(),
  avatarLetter: AvatarLetterSchema.nullable().optional(),
  avatarColor: z.enum(AvatarColors).nullable().optional(),
  avatarStyle: z.enum(AvatarStyles).optional(),
  // Notifications (5.6): per account; desktop needs each browser's permission too
  notifyDesktop: z.boolean().optional(),
  notifySound: z.boolean().optional(),
  // Link previews for you (3.21), and pictures marked Sensitive shown unblurred (0.9.18)
  linkPreviews: z.boolean().optional(),
  showSensitive: z.boolean().optional(),
// Nothing else (0.10.0 F9a): a key no client sends (isAdmin, role, emailVerified…) is refused, 400 Validation failed,
// where Better Auth's additionalFields only left it out of the row. `image` is Better Auth's own, refused before this
// with its own words (avatars are uploaded)
}).strict()
/** Each field an account sets itself, for the server's Better Auth fields to check at sign-up as at update-user (0.9.20) */
export const ProfileFieldSchemas = UpdateProfileSchema.shape

export type User = z.infer<typeof UserSchema>
export type PublicUser = z.infer<typeof PublicUserSchema>
export type RegisterInput = z.infer<typeof RegisterSchema>
export type LoginInput = z.infer<typeof LoginSchema>
export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>

// Deactivation (5.8, 1.5): you can bring your own account back this long.
export const REACTIVATE_WINDOW_DAYS = 30
export const DeactivateSchema = z.object({ password: z.string().min(1).max(128) })

/** When a deactivated account stops being able to reactivate itself. */
export const reactivateUntil = (deactivatedAt: Date | string) =>
  new Date(new Date(deactivatedAt).getTime() + REACTIVATE_WINDOW_DAYS * 86_400_000)

// Your status (5.11). Away: chosen by hand (Online also shows Away after
// IDLE_AFTER_MS without activity on any device). Invisible: others see you offline.
export const PresenceStatuses = ['online', 'away', 'invisible'] as const
export type PresenceStatus = (typeof PresenceStatuses)[number]
export const SetStatusSchema = z.object({ status: z.enum(PresenceStatuses) })

// A custom status (0.7.7): an emoji and up to 128 characters, until it's
// cleared (expiresAt; null: until you clear it). Hidden while Invisible.
export const CUSTOM_STATUS_MAX = 128
export const CustomStatusSchema = z.object({
  emoji: z.string().trim().min(1).max(32).nullable().optional(),
  text: z.string().trim().max(CUSTOM_STATUS_MAX, tk('Keep it under 128 characters')).default(''),
  expiresAt: z.string().datetime().nullable().optional(),
}).refine((s) => !!s.emoji || !!s.text, tk('Write something, or choose an emoji'))
export type CustomStatusInput = z.infer<typeof CustomStatusSchema>
export interface CustomStatus { emoji: string | null; text: string; expiresAt: string | null }
/** A custom status that hasn't been cleared or run out, or null. */
export const liveStatus = (s: CustomStatus | null | undefined, now = Date.now()): CustomStatus | null =>
  s && (s.emoji || s.text) && (!s.expiresAt || new Date(s.expiresAt).getTime() > now) ? s : null

/**
 * One-time hints, each shown once per account until dismissed ('home': where Home is, 0.7.0; 'guide': the Guide's card on Home, 0.7.2;
 * 'notifications': the note offering to turn notifications on, or a choice already made in Settings → Notifications;
 * 'communities': Home's "Did you come from Discord?" card, 0.9.10).
 */
export const Tips = ['home', 'guide', 'notifications', 'communities'] as const
export type Tip = (typeof Tips)[number]
export const SeenTipSchema = z.object({ tip: z.enum(Tips) })
/** How others see someone (2.9): 'away' carries when they were last active. */
export type Presence = 'online' | 'away' | 'offline'
/** No activity for this long on a device, and it counts as idle. */
export const IDLE_AFTER_MS = 10 * 60_000

/**
 * Turning on push notifications on a device (0.7.1): the browser's
 * subscription (PushSubscription.toJSON()), as it gives it. The server
 * checks the address is a browser's push service.
 */
export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(64),
  }),
})
export const PushUnsubscribeSchema = z.object({ endpoint: z.string().max(2048) })
