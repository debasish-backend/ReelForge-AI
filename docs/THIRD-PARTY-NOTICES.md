# Third-party notices

ReelForge is distributed as source; setup installs pinned JavaScript and Python dependencies from the lockfiles and generates the local font bundle. These notices summarize direct runtime dependencies used by this repository, not every transitive package. Refer to package metadata and the lockfiles for exact resolved versions and transitive notices. Dependencies retain their own copyright and license terms.

## Runtime packages

| Component                                                   | License                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| React, React DOM, TanStack Query, Zustand, Socket.IO client | MIT                                                                                  |
| NestJS core, common, config and Express platform            | MIT                                                                                  |
| Prisma Client                                               | Apache-2.0                                                                           |
| AJV and AJV Formats                                         | MIT                                                                                  |
| Archiver                                                    | MIT                                                                                  |
| dotenv                                                      | BSD-2-Clause                                                                         |
| reflect-metadata, RxJS                                      | Apache-2.0                                                                           |
| FastAPI, Pydantic                                           | MIT                                                                                  |
| Uvicorn, Starlette                                          | BSD-3-Clause                                                                         |
| Pillow                                                      | HPND/MIT-CMU; see the installed Pillow license file                                  |
| FontTools                                                   | MIT (with separate licenses for some included external tables; see its distribution) |
| `regex`                                                     | Apache-2.0 AND CNRI-Python                                                           |

License identifiers were checked against the currently installed package metadata on 2026-11-27. The full package lockfiles and installed distribution license files are authoritative for the exact versions used in a given installation.

## Generated Noto Sans fonts

Setup combines the pinned `@fontsource/noto-sans`, `@fontsource/noto-sans-devanagari` and `@fontsource/noto-sans-oriya` subsets. Noto Sans is distributed under the SIL Open Font License 1.1. Fontsource's package `LICENSE` files are copied to `STORAGE_ROOT/fonts/licenses/` on setup beside the generated merged font. Do not remove those notices when redistributing that generated font.

## External executables and optional services

FFmpeg and ffprobe are prerequisites and are not downloaded or bundled by setup. Install them from a source whose build and licensing terms you have reviewed; FFmpeg's license depends on the build configuration and enabled libraries. Piper and voice models, if installed, are external and retain their own code, model and voice licenses. Ollama, OpenAI-compatible endpoints and Pexels are optional external providers governed by their respective current terms. ReelForge does not include provider software, model files or stock media.

## ReelForge source license

No root `LICENSE` file or project license declaration is present in this checkout. This notice does not grant a license to ReelForge source code. The project owner must choose and add a source license before publishing or redistributing the application as open source. This is a release-publishing limitation, not a blocker for local use.
