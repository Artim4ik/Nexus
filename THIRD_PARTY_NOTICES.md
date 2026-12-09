# Third-party notices

The root [MIT license](LICENSE) applies to original NEXUS source code and
documentation. Third-party dependencies and separately installed tools retain
their own licenses and copyright notices. The NEXUS license does not relicense
those components.

## Package dependencies

Direct dependencies are declared in the workspace `package.json` files; the
resolved dependency graph is recorded in `pnpm-lock.yaml`. Consult the license
and notice files supplied with each resolved package version, including
transitive dependencies.

The following components have attribution or distribution requirements that
are especially relevant to desktop packaging:

| Component | Upstream license information |
| --- | --- |
| Electron | [Electron's MIT license](https://github.com/electron/electron/blob/main/LICENSE). Preserve the additional third-party notices shipped with the Electron/Chromium distribution used for the build. |
| Onest font, installed through `@fontsource-variable/onest` | [SIL Open Font License 1.1 and Onest copyright notice](https://github.com/google/fonts/blob/main/ofl/onest/OFL.txt). The font remains under the OFL when bundled; it is not relicensed under NEXUS's MIT license. |
| Lucide, installed through `lucide-react` | [Upstream LICENSE](https://github.com/lucide-icons/lucide/blob/main/LICENSE), including the ISC notice and the MIT notice for icons derived from Feather. Preserve the applicable notices from the installed version. |

## Optional external tools

NEXUS integrates with the following tools as separate processes. Their source
code and executable distributions are not included in this source repository.

| Tool | Upstream license information |
| --- | --- |
| Graphify (`graphifyy`) | The adapter installs version 0.9.95 into a separate Python environment. That release declares [Apache-2.0 on PyPI](https://pypi.org/project/graphifyy/0.9.95/). Its dependencies retain their respective licenses. |
| FFmpeg / FFprobe | NEXUS invokes an existing installation. [FFmpeg's licensing information](https://ffmpeg.org/legal.html) explains that licensing depends on the build and enabled components, including LGPL and GPL variants. Check the exact distribution before redistributing binaries. |

Other optional command-line tools and external services retain their own
licenses and terms. Their integration with NEXUS does not grant a license to
redistribute them or imply endorsement by their authors.

## Building distributable packages

This document is an attribution index, not a complete license inventory for an
installer. A distributor must preserve the copyright notices, license texts,
and other materials required by the actual versions bundled in that installer.
Include any required source or corresponding-source materials when applicable.
Links in this document do not replace notices or license texts that must
accompany distributed copies.
