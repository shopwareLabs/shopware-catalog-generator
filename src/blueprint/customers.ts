/**
 * Demo customers of the blueprint (no AI, no Shopware calls).
 *
 * Every customer is seeded by store name and index: the same store always gets the same
 * customers, two stores never share an ID or email, and a larger count keeps the smaller set.
 */

import type { CustomerCountryData } from "../fixtures/index.js";
import type { BlueprintCustomer, BlueprintCustomerAddress } from "../types/index.js";

import { COMPANY_WORDS, CUSTOMER_COUNTRIES, CUSTOMER_TAGS } from "../fixtures/index.js";
import {
    createSeededRandom,
    createWeightedPicker,
    deterministicUUID,
    seededPick,
} from "../utils/index.js";

const BUSINESS_SHARE = 0.22;
/** Business accounts that shop in the default customer group (gross prices) */
const BUSINESS_DEFAULT_GROUP_SHARE = 0.2;
const GUEST_SHARE = 0.12;
const INACTIVE_SHARE = 0.06;
const SHIPPING_ADDRESS_SHARE = 0.2;
const TAG_SHARE = 0.3;
const NO_SALUTATION_SHARE = 0.06;
/** Accounts can be older than the oldest order */
const MAX_ACCOUNT_AGE_DAYS = 540;
/** Guests sign up with their order, which is at most this old */
const MAX_GUEST_AGE_DAYS = 364;
const MAX_HOUSE_NUMBER = 98;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MINUTES_PER_DAY = 24 * 60;

type Random = () => number;

/**
 * Plan the demo customers of a store.
 *
 * @param storeName - SalesChannel name, seeds IDs, emails and all choices
 * @param count - Number of customers, without the fixed demo logins
 */
export function planCustomers(storeName: string, count: number): BlueprintCustomer[] {
    const usedEmails = new Set<string>();
    return Array.from({ length: count }, (_, index) => planCustomer(storeName, index, usedEmails));
}

/**
 * Sign-up date of a customer, always before its first order. Guests get the start of the day,
 * because their order is on the same day.
 */
export function resolveSignUpDate(customer: BlueprintCustomer, now: Date): Date {
    const day = startOfDayUtc(now, customer.signedUpDaysAgo);
    if (customer.guest || customer.signedUpDaysAgo === 0) return day;
    const random = createSeededRandom(`sign-up:${customer.id}`);
    return new Date(day.getTime() + Math.floor(random() * MINUTES_PER_DAY) * 60_000);
}

/** Midnight (UTC) of the day `daysAgo` days before `now` */
export function startOfDayUtc(now: Date, daysAgo: number): Date {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(today - daysAgo * MS_PER_DAY);
}

function planCustomer(
    storeName: string,
    index: number,
    usedEmails: Set<string>
): BlueprintCustomer {
    const seed = `demo-customer:${storeName}:${index}`;
    const random = createSeededRandom(seed);
    const country = pickCountry(random);
    const gender = random() < 0.5 ? "mr" : "mrs";
    const firstName = seededPick(country.firstNames[gender], random);
    const lastName = seededPick(country.lastNames, random);
    const business = random() < BUSINESS_SHARE;
    const guest = !business && random() < GUEST_SHARE / (1 - BUSINESS_SHARE);

    return {
        id: deterministicUUID(seed),
        email: uniqueEmail(firstName, lastName, storeName, usedEmails),
        firstName,
        lastName,
        salutationKey: random() < NO_SALUTATION_SHARE ? "not_specified" : gender,
        group: "default",
        ...(business ? businessFields(country, lastName, random) : {}),
        billingAddress: buildAddress(country, random),
        ...(random() < SHIPPING_ADDRESS_SHARE
            ? { shippingAddress: buildAddress(country, random) }
            : {}),
        active: guest || random() >= INACTIVE_SHARE,
        guest,
        tags: guest ? [] : pickTags(business, random),
        signedUpDaysAgo: pickSignUpDay(guest, random),
    };
}

function pickCountry(random: Random): CustomerCountryData {
    const pick = createWeightedPicker(
        CUSTOMER_COUNTRIES.map((country) => country.weight),
        random
    );
    return CUSTOMER_COUNTRIES[pick()] as CustomerCountryData;
}

function businessFields(
    country: CustomerCountryData,
    lastName: string,
    random: Random
): Pick<BlueprintCustomer, "company" | "group" | "vatId"> {
    const company = `${lastName} ${seededPick(COMPANY_WORDS, random)} ${country.companySuffix}`;
    const group = random() < BUSINESS_DEFAULT_GROUP_SHARE ? "default" : "b2b";
    if (!country.vatIdPattern) return { company, group };
    const vatId = country.vatIdPattern.replace(/#/g, () => String(Math.floor(random() * 10)));
    return { company, group, vatId };
}

function buildAddress(country: CustomerCountryData, random: Random): BlueprintCustomerAddress {
    const houseNumber = 1 + Math.floor(random() * MAX_HOUSE_NUMBER);
    return {
        street: seededPick(country.streets, random).replace("{n}", String(houseNumber)),
        ...seededPick(country.cities, random),
        countryIso: country.countryIso,
    };
}

function pickTags(business: boolean, random: Random): string[] {
    if (random() >= TAG_SHARE) return [];
    const tags = business
        ? [...CUSTOMER_TAGS.any, ...CUSTOMER_TAGS.business]
        : [...CUSTOMER_TAGS.any];
    return [seededPick(tags, random)];
}

/** More recent sign-ups are more frequent. Accounts are at least a day old. */
function pickSignUpDay(guest: boolean, random: Random): number {
    if (guest) return Math.floor(random() ** 1.3 * (MAX_GUEST_AGE_DAYS + 1));
    return 1 + Math.floor(random() ** 1.3 * MAX_ACCOUNT_AGE_DAYS);
}

/** "lena.birkenhain@music.example"; ".example" is reserved, so no mail can reach anybody */
function uniqueEmail(
    firstName: string,
    lastName: string,
    storeName: string,
    usedEmails: Set<string>
): string {
    const local = `${emailPart(firstName)}.${emailPart(lastName)}`;
    const domain = `${emailPart(storeName) || "store"}.example`;
    let email = `${local}@${domain}`;
    for (let suffix = 2; usedEmails.has(email); suffix++) {
        email = `${local}${suffix}@${domain}`;
    }
    usedEmails.add(email);
    return email;
}

function emailPart(value: string): string {
    return value
        .toLowerCase()
        .replace(/ß/g, "ss")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}
