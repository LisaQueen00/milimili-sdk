# Coding Standards

## 1. General Principles

- Prefer clear, explicit, and idiomatic code over clever or unnecessarily concise implementations.
- Optimize for correctness, readability, maintainability, and testability.
- Avoid premature optimization, speculative abstractions, and unnecessary design patterns.
- Choose functional or object-oriented approaches according to the problem being solved.
- Prefer established language features and standard libraries where appropriate.

## 2. Naming and Formatting

- Use descriptive and consistent English identifiers.
- Name components according to their responsibilities and domain concepts.
- Avoid ambiguous abbreviations and misleading names.
- Preserve externally defined protocol field names at serialization boundaries.
- Follow the established naming conventions of each language.
- Use a consistent, automated formatter and linter configuration.

## 3. Functions and Classes

- Give each function, class, and module a clear, cohesive responsibility.
- Prefer composition over inheritance unless inheritance expresses a genuine relationship.
- Prefer pure functions for deterministic transformations and validation.
- Use classes where state ownership, lifecycle management, or resource coordination benefits from encapsulation.
- Make dependencies and significant side effects explicit.
- Avoid unnecessary wrappers and indirection.

## 4. Type Safety

- Use the strongest practical type-checking configuration supported by the language.
- Define explicit contracts for public APIs and module boundaries.
- Validate external inputs at runtime before treating them as trusted domain objects.
- Model meaningful domain states explicitly.
- Avoid suppressing type errors or bypassing validation merely to make code compile.

## 5. Error Handling and Resource Management

- Do not silently swallow errors.
- Provide meaningful error messages and preserve underlying causes when appropriate.
- Distinguish recoverable failures from invalid states and unrecoverable errors.
- Define ownership and cleanup responsibilities for external resources.
- Handle asynchronous failures, cancellation, and concurrent state changes explicitly.
- Never expose sensitive credentials, keys, or private data through diagnostics.

## 6. Comments and API Documentation

- Write source comments primarily in English. Chinese may be used to explain complex principles when necessary.
- Explain intent, invariants, assumptions, and non-obvious decisions rather than restating the code.
- Document public APIs, including their behavior, constraints, side effects, and failure conditions.
- Keep comments and API documentation consistent with the actual implementation.

## 7. TypeScript Conventions

- Enable strict type checking, including `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`.
- Prefer `unknown` over `any` for values whose types are not yet established.
- Avoid unchecked type assertions and non-null assertions.
- Use explicit parameter and return types for public APIs.
- Allow local type inference when it improves readability.
- Prefer immutable values where mutation is unnecessary.
- Use discriminated unions where they make domain states clearer.
- Handle all promises intentionally, including errors from background operations.
- Use `import type` where appropriate.
- Keep unsafe interoperability code narrowly scoped and document its justification.
