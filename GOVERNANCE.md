# Governance

Vandra is a young project with one maintainer. This page says how decisions are made today and what will not change as more people join. The longer reasoning is in [section 11 of the specification](spec/11-packages-and-repository.md).

## Who decides

- **Maintainers** review and merge pull requests and cut releases. Today that is [@ihansson](https://github.com/ihansson). [`CODEOWNERS`](.github/CODEOWNERS) lists who reviews what.
- **Anyone** can open an issue, a pull request or an RFC.
- A contributor with a record of sound reviews and merged work in one area is invited to maintain it. There is no vote and no fixed number of maintainers.

## How decisions are made

- **Ordinary changes** are decided in pull request review.
- **Changes to a core interface** start as an RFC in [`rfcs/`](rfcs): the store interface, the JSON query form, the HTTP routes, the document format and the plugin API. An RFC is merged when the maintainers agree and no objection from the discussion is left unanswered.
- **Scope** is kept by one question: can this be a plugin? If it can, it is a plugin.
- From 1.0, a breaking change to a versioned interface needs an RFC and a deprecation period of one major version.

## What does not change

- **The licence stays MIT.** Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/) with no contributor licence agreement, so no single party holds the rights needed to relicense the code.
- **The interfaces are the same for everyone.** Anyone offering hosting, support or plugins around Vandra builds on the public interfaces, and nothing is held back from the open source core for them.
- **The name and logo belong to the project**, so a fork cannot pass itself off as Vandra. The code is free to fork.

## Security and conduct

See [SECURITY.md](SECURITY.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
