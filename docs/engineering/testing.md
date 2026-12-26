# Testing Standards

## 1. General Principles

- Treat testing as an integral part of implementation.
- Verify observable behavior, documented contracts, and meaningful invariants.
- Prefer deterministic, isolated, and reproducible tests.
- Do not weaken tests or modify expected results merely to accommodate incorrect implementations.
- Evaluate test quality by the behavior and failure conditions covered, not solely by coverage percentages.

## 2. Test Categories

Use the following categories where applicable:

- Unit tests verify individual functions and isolated components.
- Integration tests verify interactions between components and infrastructure.
- Protocol conformance tests verify externally defined behavior and compatibility.
- End-to-end tests verify complete workflows through public APIs.
- Regression tests reproduce previously identified defects.

## 3. Test Design

- Cover normal behavior, boundary conditions, invalid inputs, and relevant failure scenarios.
- Use descriptive test names that communicate expected behavior.
- Prefer assertions against observable outcomes over internal implementation details.
- Control time, randomness, and external dependencies when necessary for reproducibility.
- Use mocks and test doubles selectively. Do not substitute them for integration tests when real behavior must be verified.

### Test Harness Correctness

Integration and fault injection tests must establish that they exercised the intended behavior.

- Correlate asynchronous events with the operation under test using appropriate identifiers.
- Use deterministic synchronization where practical. Avoid relying on arbitrary delays or unrelated event ordering.
- Verify that each injected failure occurred at the intended execution boundary.
- Fail explicitly when required observations are missing.
- Distinguish test harness failures from product defects.
- Avoid exposing production APIs solely for test instrumentation.

## 4. Stateful and Networked Components

Where applicable, verify:

- Repeated operations and duplicate input.
- Concurrent operations and state transitions.
- Timeouts and cancellation.
- Persistence.
- Partial failures and resource cleanup.
- Error propagation across module boundaries.

### Failure Recovery

Test durability and recovery guarantees under relevant failure conditions. Depending on the guarantees, cover the following scenarios.

- Process termination and restart.
- Network interruption and reconnection.
- Lost acknowledgements and uncertain outcomes.
- Duplicate delivery and idempotent retries.
- Missing, incomplete, or corrupted persisted state.

Verify externally observable outcomes and relevant persisted state. Exercise the production recovery path without bypassing it.

Simulated failures may supplement integration tests. Claims of recovery across process termination require tests that actually terminate and restart a process.

## 5. Protocol Verification

- Derive protocol expectations from the supported specification and reference behavior.
- Validate protocol conformance against independent sources wherever practical. Use independently derived fixtures and official published test vectors where available.
- Cross-language implementations and interoperability with existing clients and servers can provide additional evidence.
- Never derive expected values solely from the implementation under test. Round-trip tests using the same implementation check internal consistency but cannot independently establish conformance.
- Test malformed and incompatible protocol inputs.
- Verify interoperability against an actual compatible server.
- Do not treat agreement between two implementations as sufficient evidence of protocol correctness.

## 6. Test Environments

- Keep development and test environments isolated from production.
- Use dedicated test credentials and temporary resources where possible.
- Make integration test prerequisites and commands explicit.
- Clean up test resources without affecting unrelated data.
- Never run destructive or experimental tests against production services.

## 7. Verification and Reporting

- Run the relevant automated checks before declaring an implementation complete.
- Report the checks actually executed, their outcomes, and known limitations.
- Clearly distinguish static analysis, simulated tests, and real integration verification.
- Do not claim that unexecuted tests have passed.
- Keep tests and verification instructions aligned with the implementation.
