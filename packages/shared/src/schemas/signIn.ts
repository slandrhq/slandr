import { z } from 'zod'
import { tk } from '../i18n/index.js'

// Signing in with other accounts (0.6.0): Google, Discord and GitHub, and
// any OpenID Connect provider (Authentik, Keycloak, Authelia, Zitadel…).
export const SignInProviderKinds = ['google', 'discord', 'github', 'oidc'] as const
export type SignInProviderKind = (typeof SignInProviderKinds)[number]

// The order they're always listed in: the three built in, then OIDC ones.
export const BUILTIN_PROVIDERS = [
  { kind: 'google', name: 'Google' },
  { kind: 'discord', name: 'Discord' },
  { kind: 'github', name: 'GitHub' },
] as const

/** A way to sign in the sign-in, invite and Security pages offer. */
export interface SignInProvider {
  id: string
  kind: SignInProviderKind
  name: string
}

/** How Instance admin → Sign-in shows one (never the secret). */
export interface SignInProviderSettings extends SignInProvider {
  issuer: string | null
  clientId: string
  enabled: boolean
  // How many people have it connected, and how many sign in only with it
  connected: number
  onlyWay: number
  // Where the provider sends people back, to paste into its settings
  redirectUrl: string
}

const clientId = z.string().trim().min(1, tk('The client ID is required')).max(255)
const clientSecret = z.string().trim().max(512)

/**
 * Saving a provider (6.10). The secret may be left empty when editing, to
 * keep the saved one. OIDC ones also need a name for the button and the
 * issuer's address.
 */
export const SaveSignInProviderSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(['google', 'discord', 'github']),
    clientId,
    clientSecret: clientSecret.optional().default(''),
    enabled: z.boolean().optional().default(true),
  }),
  z.object({
    kind: z.literal('oidc'),
    name: z.string().trim().min(1, tk('A name for the button is required')).max(40),
    issuer: z.string().trim().url(tk('The issuer’s full address, starting with https://')).max(500),
    clientId,
    clientSecret: clientSecret.optional().default(''),
    enabled: z.boolean().optional().default(true),
  }),
])

export type SaveSignInProviderInput = z.infer<typeof SaveSignInProviderSchema>

/** An OIDC provider's id: its name in lower case, letters, digits and dashes. */
export function providerSlug(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'oidc'
}

// Never a built-in provider's id, 'credential' (passwords) or a word Better Auth uses.
const RESERVED_IDS = ['google', 'discord', 'github', 'credential', 'oidc', 'email']

/** The id a new OIDC provider gets from its name (and so its redirect address). */
export function oidcProviderId(name: string) {
  const slug = providerSlug(name)
  return RESERVED_IDS.includes(slug) ? `${slug}-oidc` : slug
}

/** Your connected accounts (5.13) and what you can do with them. */
export interface ConnectedAccounts {
  hasPassword: boolean
  twoFactorEnabled: boolean
  // Backup codes you haven't used yet (while 2FA is on)
  backupCodesLeft: number | null
  // id: the connected account's own id (what disconnecting names)
  providers: (SignInProvider & { connected: { id: string; since: string } | null })[]
}

/**
 * A provider sign-in that couldn't finish (1.8, 1.9): nobody here uses that
 * account yet ('new'), or its email already has an account ('exists').
 */
export interface PendingProviderSignIn {
  provider: SignInProvider
  reason: 'new' | 'exists'
  login: string | null
  name: string
  email: string
  emailVerified: boolean
  inviteCode: string | null
}

/** Roles that follow people from Discord (0.9.10): Security's view of it. */
export interface DiscordRolesLook { at: string; state: 'granted' | 'none' | 'not-member' | 'needs-scope'; roles: string[] }
export interface DiscordRolesView {
  /** Discord is connected to this account */
  connected: boolean
  /** …with the scope that lets it share their membership of one server (a connection from before 0.9.10 hasn't) */
  hasScope: boolean
  /** …and the scope that lists their Discord servers (Find my communities asks for it on a button) */
  hasGuilds: boolean
  /** This instance has a server that moved from Discord */
  imported: boolean
  /** The ones this person is in, with the last look at each */
  servers: { id: string; name: string; look: DiscordRolesLook | null }[]
}
/** Find my communities from Discord (0.9.10): the servers here that came from Discord servers you're in. */
export interface DiscordCommunity { id: string; name: string; description: string | null; iconUrl: string | null; iconColor: string | null; iconLabel: string | null; iconStyle: 'made' | 'upload' | null; public: boolean; member: boolean }
