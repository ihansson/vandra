# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. That opens a private advisory only the maintainers can read. Say what you found, how to reproduce it, which package and version or commit it is in, and what an attacker gains.

What to expect:

- An answer within five working days that says whether we can reproduce it.
- A fix or a plan within thirty days for a confirmed problem, sooner when it is being exploited.
- Credit in the advisory and the changelog, unless you ask not to be named.

We ask for ninety days, or until a fix is released if that is sooner, before you publish details.

## What is covered

The packages in this repository: the server, the Studio, the MCP server, the stores and asset stores, the auth and access plugins, and the command line. A report is in scope when it lets someone read or change content they should not, sign in as someone else, run code on the server or in another person's Studio, or reach an address the server should not reach.

Out of scope: a `committed` hook, a plugin or a `vandra.config.ts` doing what its author wrote it to do, since those are the server owner's own code; a local server (`vandra dev`) reached by another program on the same machine; and missing rate limiting, which the specification leaves to the host.

## Supported versions

Vandra is pre-release. Until 1.0 only the latest commit on `main`, and from the first release the latest published version, gets security fixes.

## What Vandra promises

The [specification](spec/README.md) says how sign-in, tokens, preview links, uploads and access rules are meant to behave, mostly in [section 08](spec/08-plugins-and-auth.md), and what is known to be weak in [section 13](spec/13-open-questions.md). Where the code does less than the specification says, that is a bug worth reporting.
