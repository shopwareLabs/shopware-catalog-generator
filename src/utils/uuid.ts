/**
 * UUID Generation Utilities
 *
 * Provides UUID generation functions for Shopware entities.
 */

import { createHash } from "node:crypto";

/**
 * Generate a 32-character UUID for Shopware entities
 *
 * Uses crypto.randomUUID() for cryptographically secure randomness.
 *
 * @returns A 32-character hexadecimal string (UUID without dashes)
 *
 * @example
 * generateUUID() // "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"
 */
export function generateUUID(): string {
    return crypto.randomUUID().replace(/-/g, "");
}

/** Shopware routes Store API keys by this prefix (`AccessKeyHelper::SALES_CHANNEL_IDENTIFIER`) */
const SALES_CHANNEL_KEY_PREFIX = "SWSC";
/** Shopware's keys are base64 of 16 random characters without padding, uppercased: 22 characters */
const SALES_CHANNEL_KEY_RANDOM_LENGTH = 22;
const ACCESS_KEY_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * Generate a Store API access key for a SalesChannel.
 *
 * Shopware rejects keys without the "SWSC" prefix (403 FRAMEWORK__API_INVALID_ACCESS_KEY).
 *
 * @returns A 26-character access key: "SWSC" plus 22 uppercase letters and digits
 *
 * @example
 * generateAccessKey() // "SWSCAB12CD34EF56GH78IJ90KL"
 */
export function generateAccessKey(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(SALES_CHANNEL_KEY_RANDOM_LENGTH));
    const random = Array.from(bytes, (b) => ACCESS_KEY_CHARS.charAt(b % ACCESS_KEY_CHARS.length));
    return SALES_CHANNEL_KEY_PREFIX + random.join("");
}

/**
 * Derive a stable 32-character Shopware ID from a string.
 *
 * Use for entities that must keep the same ID across runs (idempotent upserts).
 *
 * @example
 * deterministicUUID("review:<productId>:0") // same value on every call
 */
export function deterministicUUID(input: string): string {
    return createHash("sha256").update(input).digest("hex").slice(0, 32);
}

/** Characters of a product or order number after the prefix (36^10 values: no collision at 1M products) */
const CODE_LENGTH = 10;

/**
 * Short, stable product number for a product ID, like a shop SKU: "AI-7K2Q9X4M1A".
 * Base36 of the SHA-256 of the ID, so the same product always gets the same number.
 */
export function productNumberFor(productId: string): string {
    return `AI-${codeFor(productId)}`;
}

/** Start of every demo order number */
export const ORDER_NUMBER_PREFIX = "DEMO-";

/** Order number of a demo order. The own prefix keeps the shop's number range untouched. */
export function orderNumberFor(orderId: string): string {
    return `${ORDER_NUMBER_PREFIX}${codeFor(orderId)}`;
}

function codeFor(id: string): string {
    const hash = BigInt(`0x${createHash("sha256").update(id).digest("hex").slice(0, 16)}`);
    const code = hash.toString(36).toUpperCase().padStart(CODE_LENGTH, "0");
    return code.slice(-CODE_LENGTH);
}
