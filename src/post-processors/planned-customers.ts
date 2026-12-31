/**
 * Upload and lookup of the customers planned in the blueprint (`blueprint.customers`).
 *
 * They are found again by their SalesChannel and a customer number with the store's prefix,
 * so the cleanup also works without the cached blueprint.
 */

import type { ShopwareFilter } from "../shopware/api-helpers.js";
import type {
    BlueprintCustomer,
    BlueprintCustomerAddress,
    CustomerAddressPayload,
    CustomerSyncPayload,
} from "../types/index.js";
import type { PostProcessorContext } from "./index.js";

import { resolveSignUpDate } from "../blueprint/index.js";
import { DEMO_CUSTOMERS, DEMO_PASSWORD } from "../fixtures/demo-customers.js";
import { searchAllByEqualsAny, searchAllByFilter } from "../shopware/api-helpers.js";
import { createSeededRandom, deterministicUUID, logger } from "../utils/index.js";
import { ensureDemoTags } from "./demo-tags.js";
import { syncInChunks } from "./processor-utils.js";

/** Number of the first planned customer of a store */
const FIRST_CUSTOMER_NUMBER = 1001;
/** Work factor of the hash, enough for a public demo password */
const BCRYPT_COST = 10;

/** IDs every planned customer of a store shares */
export interface PlannedCustomerRefs {
    salesChannelId: string;
    salesChannelName: string;
    defaultGroupId: string;
    b2bGroupId: string;
    paymentMethodId: string;
    languageId: string;
    /** Country of the SalesChannel, for countries the shop does not have */
    defaultCountryId: string;
    /** Salutation ID by key */
    salutations: Map<string, string>;
    /** Country ID by ISO code */
    countries: Map<string, string>;
    /** Tag ID by name */
    tags: Map<string, string>;
    passwordHash: string;
}

/** What the `customers` processor already looked up for the demo logins */
export type SharedCustomerRefs = Omit<
    PlannedCustomerRefs,
    "salesChannelId" | "salesChannelName" | "countries" | "tags" | "passwordHash"
>;

export interface PlannedCustomerUpload {
    created: number;
    skipped: number;
    errors: string[];
}

/** Customer number prefix of a store. Numbers do not come from the shop's number range. */
export function customerNumberPrefix(salesChannelName: string): string {
    return `DEMO-${salesChannelName.toUpperCase()}-`;
}

/**
 * Create the planned customers that do not exist yet. Existing ones are left as they are,
 * so changes made in the administration survive a re-run.
 */
export async function uploadPlannedCustomers(
    context: PostProcessorContext,
    shared: SharedCustomerRefs
): Promise<PlannedCustomerUpload> {
    const customers = context.blueprint.customers ?? [];
    if (customers.length === 0) return { created: 0, skipped: 0, errors: [] };

    const existing = await searchAllByEqualsAny<{ id: string }>(
        context,
        "customer",
        "id",
        customers.map((customer) => customer.id),
        { includes: { customer: ["id"] } }
    );
    const existingIds = new Set(existing.map((customer) => customer.id));
    // The number comes from the position in the whole list, so it is the same on every run
    const missing = customers
        .map((customer, index) => ({ customer, index }))
        .filter(({ customer }) => !existingIds.has(customer.id));
    const skipped = customers.length - missing.length;
    if (missing.length === 0) {
        logger.info(`    ⊘ ${skipped} planned customers already exist`, { cli: true });
        return { created: 0, skipped, errors: [] };
    }

    const takenEmails = await findTakenEmails(
        context,
        missing.map(({ customer }) => customer)
    );
    const creatable = missing.filter(({ customer }) => !takenEmails.has(customer.email));
    const notCreated = skipped + missing.length - creatable.length;
    if (creatable.length === 0) return { created: 0, skipped: notCreated, errors: [] };

    const refs = await loadPlannedCustomerRefs(
        context,
        shared,
        creatable.map(({ customer }) => customer)
    );
    const now = new Date();
    const sync = await syncInChunks(
        context,
        "create-planned-customers",
        "customer",
        "upsert",
        creatable.map(({ customer, index }) =>
            buildPlannedCustomerPayload(customer, index, refs, now)
        ),
        { skipFlows: true }
    );
    logger.info(`    ✓ Created ${sync.written} planned customers (${skipped} already existed)`, {
        cli: true,
    });
    return { created: sync.written, skipped: notCreated, errors: sync.errors };
}

/**
 * Emails of planned accounts that another account of the shop already uses. Shopware rejects the
 * whole sync request for one such email, so these customers are left out. Guests may share one.
 */
async function findTakenEmails(
    context: PostProcessorContext,
    customers: BlueprintCustomer[]
): Promise<Set<string>> {
    const emails = customers.filter((customer) => !customer.guest).map(({ email }) => email);
    const found = await searchAllByEqualsAny<{ id: string; email: string; guest: boolean }>(
        context,
        "customer",
        "email",
        emails,
        { includes: { customer: ["id", "email", "guest"] } }
    );
    const accounts = new Set(found.filter((c) => !c.guest).map((c) => c.email.toLowerCase()));
    const taken = emails.filter((email) => accounts.has(email.toLowerCase()));
    if (taken.length > 0) {
        logger.warn(
            `    ⚠ Left out ${taken.length} planned customers, their email is already in use: ${taken.join(", ")}`,
            { cli: true }
        );
    }
    return new Set(taken);
}

async function loadPlannedCustomerRefs(
    context: PostProcessorContext,
    shared: SharedCustomerRefs,
    customers: BlueprintCustomer[]
): Promise<PlannedCustomerRefs> {
    const isoCodes = customers.flatMap((customer) =>
        [customer.billingAddress, customer.shippingAddress].flatMap((a) => a?.countryIso ?? [])
    );
    const [countries, tags, passwordHash] = await Promise.all([
        searchAllByEqualsAny<{ id: string; iso: string }>(
            context,
            "country",
            "iso",
            [...new Set(isoCodes)],
            { includes: { country: ["id", "iso"] } }
        ),
        ensureDemoTags(
            context,
            customers.flatMap((customer) => customer.tags)
        ),
        hashDemoPassword(),
    ]);
    return {
        ...shared,
        salesChannelId: context.salesChannelId,
        salesChannelName: context.salesChannelName,
        countries: new Map(countries.map((country) => [country.iso, country.id])),
        tags,
        passwordHash,
    };
}

/**
 * bcrypt hash of the demo password, computed once here instead of once per customer in PHP.
 * Shopware stores a value that PHP recognises as a hash unchanged. PHP only knows the `$2y$`
 * prefix, Bun writes `$2b$` for the same algorithm.
 */
export async function hashDemoPassword(): Promise<string> {
    const hash = await Bun.password.hash(DEMO_PASSWORD, { algorithm: "bcrypt", cost: BCRYPT_COST });
    return hash.replace(/^\$2b\$/, "$2y$$");
}

/** Sync payload of one planned customer. `index` is its position in the blueprint's list. */
export function buildPlannedCustomerPayload(
    customer: BlueprintCustomer,
    index: number,
    refs: PlannedCustomerRefs,
    now: Date
): CustomerSyncPayload {
    const signedUp = resolveSignUpDate(customer, now);
    const billing = buildAddress(customer, "billing", customer.billingAddress, refs);
    const shipping =
        customer.shippingAddress &&
        buildAddress(customer, "shipping", customer.shippingAddress, refs);
    const salutationId = refs.salutations.get(customer.salutationKey);

    return {
        id: customer.id,
        customerNumber: `${customerNumberPrefix(refs.salesChannelName)}${FIRST_CUSTOMER_NUMBER + index}`,
        salesChannelId: refs.salesChannelId,
        groupId: customer.group === "b2b" ? refs.b2bGroupId : refs.defaultGroupId,
        // Required on 6.6, unknown to newer versions, which ignore it
        defaultPaymentMethodId: refs.paymentMethodId,
        languageId: refs.languageId,
        email: customer.email,
        firstName: customer.firstName,
        lastName: customer.lastName,
        active: customer.active,
        guest: customer.guest,
        createdAt: signedUp.toISOString(),
        firstLogin: signedUp.toISOString(),
        ...(salutationId && { salutationId }),
        ...accountFields(customer, signedUp, refs, now),
        ...businessFields(customer),
        defaultBillingAddressId: billing.id,
        defaultShippingAddressId: shipping?.id ?? billing.id,
        addresses: shipping ? [billing, shipping] : [billing],
        tags: customer.tags.flatMap((name) => {
            const id = refs.tags.get(name);
            return id ? [{ id }] : [];
        }),
    };
}

/** Only accounts can log in: guests get no password and no last login */
function accountFields(
    customer: BlueprintCustomer,
    signedUp: Date,
    refs: PlannedCustomerRefs,
    now: Date
): { password?: string; lastLogin?: string } {
    if (customer.guest) return {};
    const random = createSeededRandom(`last-login:${customer.id}`);
    const age = Math.max(0, now.getTime() - signedUp.getTime());
    const lastLogin = new Date(signedUp.getTime() + Math.floor(random() * age));
    return { password: refs.passwordHash, lastLogin: lastLogin.toISOString() };
}

function businessFields(customer: BlueprintCustomer): Record<string, unknown> {
    if (!customer.company) return { accountType: "private" };
    return {
        accountType: "business",
        company: customer.company,
        vatIds: customer.vatId ? [customer.vatId] : [],
    };
}

function buildAddress(
    customer: BlueprintCustomer,
    kind: "billing" | "shipping",
    address: BlueprintCustomerAddress,
    refs: PlannedCustomerRefs
): CustomerAddressPayload {
    const salutationId = refs.salutations.get(customer.salutationKey);
    return {
        id: deterministicUUID(`demo-customer-address:${customer.id}:${kind}`),
        customerId: customer.id,
        ...(salutationId && { salutationId }),
        firstName: customer.firstName,
        lastName: customer.lastName,
        ...(customer.company && { company: customer.company }),
        street: address.street,
        zipcode: address.zipcode,
        city: address.city,
        countryId: refs.countries.get(address.countryIso) ?? refs.defaultCountryId,
    };
}

/**
 * IDs of all customers we created in this SalesChannel: the demo logins (by email) and the
 * planned customers (by number prefix, or by ID if the number was edited).
 */
export async function findOwnCustomerIds(context: PostProcessorContext): Promise<string[]> {
    const plannedIds = (context.blueprint.customers ?? []).map((customer) => customer.id);
    const ours: ShopwareFilter[] = [
        { type: "equalsAny", field: "email", value: DEMO_CUSTOMERS.map((c) => c.email) },
        {
            type: "prefix",
            field: "customerNumber",
            value: customerNumberPrefix(context.salesChannelName),
        },
        ...(plannedIds.length > 0
            ? [{ type: "equalsAny" as const, field: "id", value: plannedIds }]
            : []),
    ];
    const customers = await searchAllByFilter<{ id: string }>(
        context,
        "customer",
        [
            { type: "equals", field: "salesChannelId", value: context.salesChannelId },
            { type: "multi", operator: "or", queries: ours },
        ],
        { includes: { customer: ["id"] }, sort: [{ field: "id", order: "ASC" }] }
    );
    return customers.map((customer) => customer.id);
}
