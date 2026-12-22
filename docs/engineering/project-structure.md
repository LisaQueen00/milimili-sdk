# Project Structure

## 1. Repository Organization

- Organize the repository as a multi-language monorepo.
- Keep each language implementation independently buildable, testable, and packageable.
- Follow the established ecosystem conventions of each language.
- Keep shared protocol references and language-independent test fixtures at the repository level when appropriate.
- Separate production source code, tests, examples, documentation, and development tooling.

## 2. Module Organization

- Organize modules around cohesive responsibilities and domain concepts.
- Maintain explicit boundaries between protocol handling, application-facing APIs, and infrastructure concerns.
- Keep implementation-specific details behind well-defined interfaces where meaningful substitution is required.
- Avoid circular dependencies and uncontrolled coupling between modules.
- Introduce new abstraction layers only when they provide a clear benefit.

## 3. Public API

- Treat the public API as an explicit contract with SDK consumers.
- Export only intentionally supported interfaces, types, and functions.
- Keep internal implementation details private to their modules or packages.
- Avoid exposing third-party dependencies as part of the public API without a deliberate reason.
- Treat changes to established public behavior and compatibility as significant engineering decisions.

## 4. Dependency Management

- Prefer maintained dependencies with appropriate licenses and clear purposes.
- Evaluate dependencies according to their necessity, reliability, security, and maintenance cost.
- Use reproducible dependency resolution and commit applicable lockfiles.
- Keep runtime dependencies separate from development dependencies.
- Do not introduce dependencies merely to avoid small, straightforward implementations.

## 5. Configuration and Generated Files

- Separate configuration from implementation.
- Provide safe and documented configuration examples.
- Never commit real secrets, private credentials, local databases, or machine-specific configuration.
- Exclude generated artifacts unless versioning them serves an explicit engineering purpose.
- Document significant build-time and runtime requirements.

## 6. TypeScript Package Conventions

- Keep source code under `src/`, tests under `tests/`, and runnable examples under `examples/` when applicable.
- Define package entry points explicitly through `package.json`.
- Use package exports to establish the supported public API.
- Provide TypeScript declarations for distributed JavaScript packages.
- Keep build, type-checking, linting, and testing commands reproducible.
