# Reporting a security problem

If you find a vulnerability in Slandr, please tell us privately first, so instances can be fixed before it's public.

**How:** open a private report through GitHub's **Report a vulnerability** button on [the repository's Security tab](https://github.com/slandrhq/slandr/security) (it reaches only the maintainers). If that's not possible, email the maintainer at the address on the profile of Slandr's GitHub organization, with "Slandr security" in the subject.

Please include what you found, how to reproduce it, which version (the Control panel shows it, and so does `deploy/slandr doctor`), and what you think it allows. Proof-of-concept code helps; running it against instances you don't own doesn't.

**What to expect:** an acknowledgement within 3 days, and an assessment within 10. A confirmed problem gets a fix in a release as soon as it's ready, with credit in the CHANGELOG if you'd like it, and a note on the GitHub advisory once instances have had time to update. We'll keep you informed along the way.

**Scope:** the server (`apps/server`), the web client (`apps/client`), the desktop app (`apps/desktop`), the shared, interface and plugin packages, the deployment scripts and container images under `deploy/` and `docker/`. Problems in dependencies are best reported to their maintainers, but tell us too if Slandr's use of one is what makes it exploitable.

**Out of scope:** instances run by others (report to their Admins), social engineering, denial of service by sheer volume, and findings that need physical access to the machine or an already compromised account with the permissions it holds.

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x | Yes |
| 0.x | No |

Fixes go into the newest release; `deploy/slandr update` goes there from the version you run. Older releases get fixes only when updating isn't reasonable for most instances.
