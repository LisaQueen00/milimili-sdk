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
- Avoid arbitrary delays as a mechanism for synchronizing asynchronous tests.

## 4. Stateful and Networked Components

Where applicable, verify:

- Connection loss and recovery.
- Repeated operations and duplicate input.
- Concurrent operations and state transitions.
- Timeouts and cancellation.
- Persistence and process restart recovery.
- Partial failures and resource cleanup.
- Error propagation across module boundaries.

## 5. Protocol Verification

- Derive protocol expectations from the supported specification and reference behavior.
- Use independent fixtures and officially established test vectors where available.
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
