# Helping someone who's locked out

## Forgotten password

If your instance sends email, people reset their own password with **Forgot?** on the sign-in page. A server invite's page has it too, on its sign-in form: from there, **Back to sign in** (or **Remembered it? Sign in**) signs them in and brings them back to the invite. The emailed link opens the reset page on its own, so after choosing a new password they open the invite again.

A reset link doesn't get anyone past 2FA; see [Email](email.md) for who can change where those links travel.

Without email, **Forgot?** sends their request to the Admins instead, in **Control panel → Reset requests**. From there, or from **Users**, you can hand them a one-time reset link, if they are ranked below you: an Admin's request is for the Creator, or someone ranked above that Admin, to answer. The Creator's own **Forgot?** reaches nobody, since no request is kept for their account: the Creator's **Security** page (and, on an instance without email, their **Profile**) gives the command instead, `deploy/slandr reset-link` with their own address, which whoever installed Slandr runs on the server to [print them a link](../self-hosting/troubleshooting.md#locked-out). With email the Creator's **Forgot?** emails them a link like anyone's, and **Security** names it first, with the command as the fallback.

## Lost their 2FA phone and backup codes

In **Control panel → Users**, find them and choose **Turn off 2FA**. They can then sign in with just their password, and turn 2FA on again in Security with their new phone.

Make sure it's really them first, the way you'd check before resetting a password. Anyone who knows their password can sign in until they turn 2FA back on.

**Who can:** Admins, and anyone whose instance role has **Reset passwords**, for people below them. It's in the audit log.

## Signs in only with a provider that's gone

If someone signed up with Google, Discord, GitHub or your own sign-in service, and that provider was turned off or removed, they have no password. Give them a reset link as above. It sets a password, and they sign in with their email from then on.

## Encrypted messages aren't part of this

Getting someone back into their account doesn't get them back into DMs they [encrypted](encryption.md) in an earlier version. Encrypted messages aren't in Slandr 1.0.0; when they come back, those open with a device that already holds their keys, or with their recovery key. If they have neither, they won't open.
