/**
 * A minimal `Result` type for expected failure (AGENTS.md §3).
 *
 * File parsing, decode, storage access, and import all return `Result<T, E>`
 * rather than throwing: a corrupt document or a full disk is a condition the
 * user can act on, not a programmer error. Throwing is reserved for broken
 * invariants, where a crash is the honest signal.
 *
 * A discriminated union rather than an exception wrapper, so the compiler forces
 * every caller to handle the failure branch (AGENTS.md §3, "discriminated unions
 * over boolean flags").
 */

/** A successful outcome carrying `T`. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** A failed outcome carrying `E`. */
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

/** Either a success or an expected failure. */
export type Result<T, E> = Ok<T> | Err<E>;

/**
 * Wraps a success.
 *
 * @param value - The value produced.
 * @returns A successful result.
 */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/**
 * Wraps a failure.
 *
 * @param error - The expected failure.
 * @returns A failed result.
 */
export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/**
 * Narrows a result to its success branch.
 *
 * @param result - The result to test.
 * @returns True when the result is an {@link Ok}.
 */
export function isOk<T, E>(result: Result<T, E>): result is Ok<T> {
  return result.ok;
}

/**
 * Narrows a result to its failure branch.
 *
 * @param result - The result to test.
 * @returns True when the result is an {@link Err}.
 */
export function isErr<T, E>(result: Result<T, E>): result is Err<E> {
  return !result.ok;
}

/**
 * Transforms a success while passing a failure through untouched.
 *
 * @param result - The input result.
 * @param transform - Maps the success value.
 * @returns A new result.
 */
export function mapResult<T, U, E>(result: Result<T, E>, transform: (value: T) => U): Result<U, E> {
  return result.ok ? ok(transform(result.value)) : result;
}

/**
 * Returns the success value, or a fallback for a failure.
 *
 * @param result - The input result.
 * @param fallback - Returned when the result is a failure.
 * @returns The value or the fallback.
 */
export function unwrapOr<T, E>(result: Result<T, E>, fallback: T): T {
  return result.ok ? result.value : fallback;
}
