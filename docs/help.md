# Getting help

One person makes Slandr. So that the questions that matter get answered, this page says where each kind goes and what to expect there.

## Everyone, free

- **The docs and the [FAQ](faq.md)** answer most questions about trying and running Slandr. [Troubleshooting](self-hosting/troubleshooting.md) covers the commonest faults.
- **[GitHub Discussions](https://github.com/slandrhq/slandr/discussions)**, in Slandr's repository, for questions and free help: people who run Slandr help each other there. No reply time is promised.
- **The deployers' server**, on slandr.app, opens later. It will be where people who run Slandr meet, and where releases and new themes come first. Once it's open, `deploy/setup.sh` prints its invite as it finishes, and **Control panel → Health** shows it beside a newer release while **Check for a newer Slandr** is on, once that release's notes name it.
- **Issues are for bugs,** not questions.

When you ask, bring the support report: **Control panel → Health → Save a support report**, or `deploy/slandr report` on the machine. Nothing is sent anywhere; read it before you share it.

## Bugs

Bugs go to [GitHub issues](https://github.com/slandrhq/slandr/issues) in Slandr's repository. The bug form asks for what happened, the steps that make it happen, the version, and the support report. Issues are read once a week, on Friday, and a bug that can be made to happen again, with the report attached, is looked at first.

In Slandr's public images, each report in **Control panel → Problem reports** has **Send to Slandr's developers**, which opens the bug form in your browser with the report's technical details filled in, and sends nothing from your instance. An instance built from another copy of the code may not have the button. [Problem reports](admins/problem-reports.md#send-to-slandrs-developers) says what goes in it.

### Feature ideas

Ideas go to [Discussions](https://github.com/slandrhq/slandr/discussions), not to issues, so the people who run Slandr can weigh in on them. [ROADMAP.md](https://github.com/slandrhq/slandr/blob/main/ROADMAP.md) says what's coming.

## Security problems

Privately, never in an issue or a discussion: [SECURITY.md](../SECURITY.md) says how. You get an acknowledgement within 3 days and an assessment within 10.

## Slandr Enterprise customers

Slandr Enterprise, planned for 2027, is the paid edition for organizations and universities, sold by Candr Software. Its customers get help by email, at the address in their agreement, with a reply within two business days: Monday to Friday, Mountain time.

- **Covered:** installing, updating, and bugs in Slandr itself.
- **Not covered:** your network beyond advice, disputes between your members, and code you've written or had written.
- **Help is advice, on your own machines.** A university runs Slandr itself, so nobody from Candr Software signs in to its servers or holds its data; its members' messages stay with the university.

## What nobody here can do

- **See, recover or moderate anything on an instance Slandr's developers don't run.** A lost account, a ban or a report belongs to that instance's Admins and its servers' moderators: ask them. [Helping someone who's locked out](admins/locked-out.md) is the page to point them to.
- **Bring over a Discord server's messages.** Its structure comes across; its history stays on Discord ([What stays behind](moderators/moving-from-discord.md#what-stays-behind)).

## Versions

Fixes go into the newest release. `deploy/slandr update` goes there from the version you run, and [Updates](self-hosting/updates.md) says what each release changes on the way: read those for the releases you skip. Older releases get a fix only when updating isn't reasonable for most instances.

## Contributing

Bug fixes are welcome. Talk a feature over in [Discussions](https://github.com/slandrhq/slandr/discussions) before you write it: "no" is a normal answer there, and hearing it first saves you the work. [CONTRIBUTING.md](../CONTRIBUTING.md) has the setup and the checks.
