/**
 * Delivery zones and charges: the single place that turns a shipping district into a delivery fee.
 *
 * The zone comes from the district the customer picked (the storefront offers the 64 districts
 * as a dropdown), matched exactly. It is never found by searching the address text: an address
 * such as "Chattogram, near Dhaka Hotel" used to be charged the Dhaka rate.
 *
 * A city that is not a known district (old saved addresses, other clients) is charged the
 * outside-Dhaka rate. That keeps checkout working while making sure a typed value can never
 * lower the fee.
 *
 * Rates are configurable with DELIVERY_CHARGE_INSIDE_DHAKA / DELIVERY_CHARGE_OUTSIDE_DHAKA (BDT).
 */
export type DeliveryZone = 'inside_dhaka' | 'outside_dhaka';

/** The 64 districts of Bangladesh (current official English spellings). */
export const BD_DISTRICTS = [
    'Bagerhat', 'Bandarban', 'Barguna', 'Barishal', 'Bhola', 'Bogura', 'Brahmanbaria', 'Chandpur',
    'Chapai Nawabganj', 'Chattogram', 'Chuadanga', "Cox's Bazar", 'Cumilla', 'Dhaka', 'Dinajpur',
    'Faridpur', 'Feni', 'Gaibandha', 'Gazipur', 'Gopalganj', 'Habiganj', 'Jamalpur', 'Jashore',
    'Jhalokati', 'Jhenaidah', 'Joypurhat', 'Khagrachhari', 'Khulna', 'Kishoreganj', 'Kurigram',
    'Kushtia', 'Lakshmipur', 'Lalmonirhat', 'Madaripur', 'Magura', 'Manikganj', 'Meherpur',
    'Moulvibazar', 'Munshiganj', 'Mymensingh', 'Naogaon', 'Narail', 'Narayanganj', 'Narsingdi',
    'Natore', 'Netrokona', 'Nilphamari', 'Noakhali', 'Pabna', 'Panchagarh', 'Patuakhali',
    'Pirojpur', 'Rajbari', 'Rajshahi', 'Rangamati', 'Rangpur', 'Satkhira', 'Shariatpur',
    'Sherpur', 'Sirajganj', 'Sunamganj', 'Sylhet', 'Tangail', 'Thakurgaon',
] as const;

/** Old or alternative spellings customers commonly type, mapped to the official district. */
const DISTRICT_ALIASES: Record<string, string> = {
    'dhaka city': 'Dhaka',
    'dhaka north': 'Dhaka',
    'dhaka south': 'Dhaka',
    barisal: 'Barishal',
    bogra: 'Bogura',
    chittagong: 'Chattogram',
    chattagram: 'Chattogram',
    comilla: 'Cumilla',
    jessore: 'Jashore',
    'coxs bazar': "Cox's Bazar",
    'cox bazar': "Cox's Bazar",
    'chapainawabganj': 'Chapai Nawabganj',
    nawabganj: 'Chapai Nawabganj',
    jhalakati: 'Jhalokati',
    laxmipur: 'Lakshmipur',
    maulvibazar: 'Moulvibazar',
    netrakona: 'Netrokona',
};

/** Districts charged the inside-Dhaka rate. */
const INSIDE_DHAKA_DISTRICTS = new Set<string>(['Dhaka']);

const normalizeKey = (value: string): string =>
    value.toLowerCase().replace(/['’`.]/g, '').replace(/[\s_-]+/g, ' ').trim();

const DISTRICT_BY_KEY = new Map<string, string>([
    ...BD_DISTRICTS.map((d) => [normalizeKey(d), d] as [string, string]),
    ...Object.entries(DISTRICT_ALIASES).map(([alias, d]) => [normalizeKey(alias), d] as [string, string]),
]);

/** The official district name for a city/district value, or null when it is not one. Exact match only. */
export function resolveDistrict(city: string | null | undefined): string | null {
    if (!city) return null;
    return DISTRICT_BY_KEY.get(normalizeKey(String(city))) ?? null;
}

const rate = (envKey: string, fallback: number): number => {
    const parsed = Number(process.env[envKey]);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const deliveryChargeForZone = (zone: DeliveryZone): number =>
    zone === 'inside_dhaka' ? rate('DELIVERY_CHARGE_INSIDE_DHAKA', 60) : rate('DELIVERY_CHARGE_OUTSIDE_DHAKA', 120);

export interface DeliveryQuote {
    zone: DeliveryZone;
    charge: number;
    /** The matched district, or null when the city was not a known district (charged outside rate). */
    district: string | null;
}

/** Zone and fee for a shipping city/district. */
export function quoteDelivery(city: string | null | undefined): DeliveryQuote {
    const district = resolveDistrict(city);
    const zone: DeliveryZone = district && INSIDE_DHAKA_DISTRICTS.has(district) ? 'inside_dhaka' : 'outside_dhaka';
    return { zone, charge: deliveryChargeForZone(zone), district };
}

/**
 * Fee for a zone value a client sent (coupon preview). Only the exact zone ids or a district name
 * count as inside Dhaka; anything else is charged the outside rate.
 */
export function chargeForClientZone(zoneOrCity: string | null | undefined): number {
    const value = String(zoneOrCity || '').trim().toLowerCase();
    if (value === 'inside_dhaka' || value === 'dhaka') return deliveryChargeForZone('inside_dhaka');
    if (value === 'outside_dhaka') return deliveryChargeForZone('outside_dhaka');
    return quoteDelivery(zoneOrCity).charge;
}
