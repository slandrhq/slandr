# Signing in with other accounts

If your instance's Admins have set them up, you can sign in with **Google, Discord, GitHub**, or your community's own sign-in service, as well as with your email and password. Their buttons show on the sign-in page, in the order Google, Discord, GitHub, then any others.

## Signing up with one

Choose **Continue with…** on the sign-in page or on an invite. After the provider, you pick the name people see here, and that's your account.

- **Invites still count.** If the instance is invite-only, open your invite link first and sign up from there.
- **Your email** comes from the provider. It counts as confirmed only if the provider says it has checked it.

## If you already have an account

Accounts never join up on their own, even with the same email. If the provider's email already has an account here, you're asked to **sign in with your password** (and your 2FA code, if it's on) to connect it. After that, the provider signs you in to that account.

## Connecting and disconnecting

In **Settings → Security → Connected accounts**:

- **Connect** adds one. You're sent to the provider and back.
- **Disconnect** removes one. You can't disconnect your only way to sign in: set a password or connect another first.

A provider account can sign in to only one account here. To move it, disconnect it from the other account first.

## Signing in without a password

If you signed up through a provider, you have no password until you set one: **Security → Password → Set a password**. Then you can sign in with your email too. Setting that first password needs a fresh sign-in: if you signed in more than 5 minutes ago, sign out, sign in again through your provider, and set it within 5 minutes. That way someone using a session you left open can't give your account a password of theirs.

## When the instance moves a provider

If an Admin points one of the instance's OpenID Connect sign-ins (your community's own service) at a different address, the connections made through the old one are removed, and you get a notice saying so. Another service at that address could otherwise sign in as you. Connect it again from **Security → Connected accounts** if you still want to use it. If it was your only way to sign in, the notice says how to get a password: **Forgot password** on the sign-in page sends you a link when the instance has email; otherwise ask an Admin for a reset link. If you're still signed in somewhere, **Security → Set a password** sends that link to your address too.

## Two-factor authentication and providers

[2FA](two-factor.md) guards signing in with a password. Signing in through a provider relies on the provider's own checks, so turn on 2FA there too. Security reminds you when that applies.
