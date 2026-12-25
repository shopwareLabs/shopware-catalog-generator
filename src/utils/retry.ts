/**
 * Retry utilities for handling rate limits and transient failures
 */

import { logger } from "./logger.js";

/** Default maximum retry attempts */
export const DEFAULT_MAX_RETRIES = 5;

/** Default base delay for exponential backoff (ms) - 10s to handle 10/60s rate limits */
export const DEFAULT_BASE_DELAY_MS = 10000;

/** Default timeout for operations (ms) - 2 minutes */
export const DEFAULT_TIMEOUT_MS = 120000;

/** Options for retry behavior */
export interface RetryOptions {
    /** Maximum number of retry attempts (default: 5) */
    maxRetries?: number;
    /** Base delay in ms for exponential backoff (default: 10000) */
    baseDelay?: number;
    /** Timeout in ms for each attempt (default: 120000). Set to 0 to disable. */
    timeout?: number;
    /** Optional callback when retrying */
    onRetry?: (attempt: number, delay: number, error: Error) => void;
}

/**
 * Error thrown when an operation times out
 */
export class TimeoutError extends Error {
    constructor(
        message: string,
        public readonly timeoutMs: number
    ) {
        super(message);
        this.name = "TimeoutError";
    }
}

/**
 * Execute a function with a timeout using Promise.race pattern
 *
 * @param fn - The async function to execute (can optionally accept AbortSignal for cancellation)
 * @param timeoutMs - Timeout in milliseconds
 * @returns The result of the function
 * @throws TimeoutError if the operation times out
 */
export async function withTimeout<T>(
    fn: (signal?: AbortSignal) => Promise<T>,
    timeoutMs: number
): Promise<T> {
    if (timeoutMs <= 0) {
        return fn();
    }

    const controller = new AbortController();

    // Create a timeout promise that rejects after the specified time
    const timeoutPromise = new Promise<never>((_, reject) => {
        const timeoutId = setTimeout(() => {
            controller.abort(); // Signal cancellation to the function if it supports it
            reject(new TimeoutError(`Operation timed out after ${timeoutMs}ms`, timeoutMs));
        }, timeoutMs);

        // Clean up timeout if the function completes first
        // We need to store the timeoutId for cleanup, but we can't do it here
        // Instead, we'll let the timeout be garbage collected
        controller.signal.addEventListener("abort", () => clearTimeout(timeoutId), { once: true });
    });

    // Race the function against the timeout
    try {
        return await Promise.race([fn(controller.signal), timeoutPromise]);
    } finally {
        // Cancel the timeout if function completed
        controller.abort();
    }
}

/**
 * Execute a function with retry logic and exponential backoff for rate limits
 *
 * @param fn - The async function to execute (can optionally accept AbortSignal for timeout support)
 * @param options - Retry configuration options
 * @returns The result of the function
 * @throws The last error if all retries are exhausted
 */
export async function executeWithRetry<T>(
    fn: ((signal?: AbortSignal) => Promise<T>) | (() => Promise<T>),
    options: RetryOptions = {}
): Promise<T> {
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    const timeout = options.timeout ?? 0; // Default: no timeout (0 = disabled)
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await (timeout > 0 ? withTimeout(fn, timeout) : fn());
        } catch (error) {
            lastError = error as Error;
            // Only rate limits and timeouts are retried
            if (!isRetriableError(error) || attempt >= maxRetries) throw error;
            await waitBeforeRetry(lastError, attempt, maxRetries, options);
        }
    }

    throw lastError;
}

function isRetriableError(error: unknown): boolean {
    return isRateLimitError(error) || error instanceof TimeoutError;
}

/** Wait for retry-after when the error has a valid one, otherwise back off exponentially */
async function waitBeforeRetry(
    error: Error,
    attempt: number,
    maxRetries: number,
    options: RetryOptions
): Promise<void> {
    const retryAfterMs = getRetryAfterMs(error);
    const baseDelay = options.baseDelay ?? DEFAULT_BASE_DELAY_MS;
    const delay = retryAfterMs > 0 ? retryAfterMs : baseDelay * Math.pow(2, attempt);

    if (options.onRetry) {
        options.onRetry(attempt + 1, delay, error);
    } else {
        const reason = error instanceof TimeoutError ? "Timeout" : "Rate limit hit";
        logger.warn(
            `${reason}, waiting ${delay / 1000}s before retry ${attempt + 1}/${maxRetries}...`,
            { cli: true }
        );
    }

    await sleep(delay);
}

/**
 * Extract retry-after delay from error headers (in milliseconds)
 * Returns 0 if not found or invalid
 *
 * Note: Only uses 'retry-after' header, NOT 'x-ratelimit-timeremaining'
 * which represents time until window reset (could be hours for daily limits)
 */
export function getRetryAfterMs(error: unknown): number {
    if (
        error &&
        typeof error === "object" &&
        "headers" in error &&
        error.headers &&
        typeof error.headers === "object"
    ) {
        // Check for retry-after header (OpenAI style)
        const retryAfter = (error.headers as Record<string, string>)["retry-after"];
        if (retryAfter) {
            const seconds = parseInt(retryAfter, 10);
            // Only use reasonable values (max 5 minutes)
            if (!isNaN(seconds) && seconds > 0 && seconds <= 300) {
                return seconds * 1000;
            }
        }
    }

    return 0;
}

/**
 * Check if an error indicates a rate limit
 * Handles both string messages and Error objects (including OpenAI's RateLimitError)
 */
export function isRateLimitError(error: unknown): boolean {
    // Check Error object properties (OpenAI library)
    if (error && typeof error === "object") {
        if ("status" in error && error.status === 429) return true;
        if ("code" in error && error.code === "RateLimitReached") return true;
        if ("name" in error && error.name === "RateLimitError") return true;
    }

    // Fallback to string matching
    const errorMessage = String(error).toLowerCase();
    return (
        errorMessage.includes("429") ||
        errorMessage.includes("ratelimitreached") ||
        errorMessage.includes("rate limit") ||
        errorMessage.includes("too many requests")
    );
}

/**
 * Sleep for a specified duration
 *
 * @param ms - Duration in milliseconds
 */
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** fetch error codes where the request got no response (Bun sets `code` on the TypeError) */
const CONNECTION_ERROR_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE"]);

/** Default attempts for {@link retryOnConnectionError} */
export const CONNECTION_RETRY_ATTEMPTS = 3;

/** Default first delay for {@link retryOnConnectionError}, doubled per retry (ms) */
export const CONNECTION_RETRY_DELAY_MS = 250;

/**
 * True for a refused or reset connection. A server can close an idle keep-alive
 * socket just as the client reuses it; the request then fails without a response.
 */
export function isConnectionError(error: unknown): boolean {
    if (!(error instanceof Error) || !("code" in error)) return false;
    return typeof error.code === "string" && CONNECTION_ERROR_CODES.has(error.code);
}

/**
 * Run `fn` again when it fails with a connection error. Only use it for requests
 * that are safe to repeat (reads, upserts with IDs, deletes): a reset can in
 * theory also happen after the server handled the request.
 */
export async function retryOnConnectionError<T>(
    fn: () => Promise<T>,
    label: string,
    attempts = CONNECTION_RETRY_ATTEMPTS,
    baseDelayMs = CONNECTION_RETRY_DELAY_MS
): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            if (attempt >= attempts || !isConnectionError(error)) throw error;
            const delay = baseDelayMs * 2 ** (attempt - 1);
            logger.warn(
                `${label}: connection lost, retry ${attempt}/${attempts - 1} in ${delay}ms`,
                {
                    data: error,
                }
            );
            await sleep(delay);
        }
    }
}

/** Shopware sync errors that succeed when retried (MySQL deadlocks, lock timeouts) */
export function isTransientShopwareSyncError(errorText: string): boolean {
    const normalized = errorText.toLowerCase();
    return (
        normalized.includes("deadlock found when trying to get lock") ||
        normalized.includes("sqlstate[40001]") ||
        normalized.includes("savepoint doctrine_") ||
        normalized.includes("lock wait timeout exceeded")
    );
}
