# Two-factor authentication

With two-factor authentication (2FA) on, signing in with your password also asks for a 6-digit code from an authenticator app on your phone. Someone who learns your password still can't get in.

## Turning it on

1. Go to **Settings → Security → Two-factor authentication** and choose **Turn on 2FA**.
2. Enter your password.
3. In your authenticator app, add an account and scan the QR code. Any authenticator app works. If you can't scan, type the key shown under it.
4. Type the 6-digit code the app shows.
5. Save your **10 backup codes** somewhere other than your phone, then tick **I've saved them somewhere safe**. You won't see them again.

## Signing in

After your email and password, type the code from your app. Or choose to use a backup code: each one works once.

**Don't ask again on this device for 30 days** skips the code on that browser for 30 days. Only tick it on a device that's yours. From 0.10.0, signing any device out or signing out everywhere (**Settings → Sessions**), a new password with **Sign out of my other sessions** ticked, and deactivating your account all make every device ask again. Signing out on a device itself keeps its own "Don't ask again".

After 5 wrong codes, that sign-in ends and you start again with your password. After 10 wrong codes in 15 minutes, your codes are locked, and you have to wait before trying again.

## Backup codes

Security shows how many you have left. **New backup codes** makes 10 new ones, and the old ones stop working. It asks for your password, and from 0.10.0 also a code from your app unless you signed in with one in the last 5 minutes (signing in on a device that skips the code doesn't count). Your account is emailed when new codes are made (when your instance has email).

## Turning it off

**Turn off** in Security, then enter your password. From 0.10.0 it also asks for a code from your app, unless you signed in with one (or with a backup code) in the last 5 minutes: with your phone lost, sign in with a backup code and turn it off then. Your backup codes stop working too, and your account is emailed that 2FA was turned off (when your instance has email).

## Lost your phone and your backup codes?

Ask your instance's Admins. They can turn 2FA off for you from **Control panel → Users** so you can sign in with just your password, and then turn it on again with your new phone.

## A reset link and 2FA

A password reset link sets a new password and signs nobody in. With 2FA on, the next sign-in still asks for your code, so the link alone doesn't get anyone into your account, wherever it was sent. Without 2FA, the link is enough. That's why the Control panel asks the Creator, and everyone else it opens for, to turn 2FA on: a strip at the top of every page says so until it's on, with **Turn on 2FA**. It's a request, not a rule.

## What 2FA doesn't cover

- **[Passkeys](passkeys.md)** don't ask for a code: a passkey is already something only your device has.
- **[Other accounts](other-accounts.md)** (Google, Discord…) rely on that provider's own 2FA.
