export const MAX_BODY_BYTES = 25 * 1024 * 1024;
export const VALID_WAQTS = new Set(["fajr", "dhuhr", "asr", "maghrib", "isha"]);
export const VALID_PRAYER_STATUSES = new Set([
	"jamaah_takbir",
	"jamaah_late",
	"alone",
	"alone_ontime",
	"qaza",
	"missed",
]);

const BD_OFFSET_MS = 6 * 60 * 60 * 1000;
const BN_DIGITS: Record<string, string> = {
	"০": "0",
	"১": "1",
	"২": "2",
	"৩": "3",
	"৪": "4",
	"৫": "5",
	"৬": "6",
	"৭": "7",
	"৮": "8",
	"৯": "9",
};

export class BadRequestError extends Error {
	msgBn: string;
	constructor(message: string, msgBn?: string) {
		super(message);
		this.name = "BadRequestError";
		this.msgBn = msgBn || message;
	}
}

export class PayloadTooLargeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PayloadTooLargeError";
	}
}

function bdDate(date = new Date()): Date {
	return new Date(date.getTime() + BD_OFFSET_MS);
}

export function nowBdIso(date = new Date()): string {
	return bdDate(date).toISOString().slice(0, 19).replace("T", " ");
}

export function todayBdStr(date = new Date()): string {
	return bdDate(date).toISOString().slice(0, 10);
}

export function addMinutesBdIso(minutes: number, date = new Date()): string {
	return nowBdIso(new Date(date.getTime() + minutes * 60 * 1000));
}

export function bdBackupTimestamp(date = new Date()): string {
	return bdDate(date).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "_");
}

export function translateBnDigits(input: string): string {
	return input.replace(/[০-৯]/g, (d) => BN_DIGITS[d] ?? d);
}

export function asStr(val: unknown, defaultVal = ""): string {
	if (val === null || val === undefined) return defaultVal;
	if (typeof val === "object") {
		throw new BadRequestError("Expected string value", "সঠিক টেক্সট মান দিন।");
	}
	return String(val).trim();
}

export function parseIntStrict(val: unknown, defaultVal?: number, fieldName = "value"): number {
	if (val === null || val === undefined || (typeof val === "string" && !val.trim())) {
		if (defaultVal !== undefined) return defaultVal;
		throw new BadRequestError(`Missing integer for ${fieldName}`, `${fieldName} এর মান দেওয়া আবশ্যক।`);
	}
	if (typeof val === "boolean" || typeof val === "object") {
		throw new BadRequestError(
			`Invalid integer for ${fieldName}`,
			`${fieldName} এর মান সঠিক সংখ্যা হতে হবে।`,
		);
	}
	if (typeof val === "number") {
		if (!Number.isInteger(val)) {
			throw new BadRequestError(
				`Invalid integer for ${fieldName}`,
				`${fieldName} এর মান সঠিক সংখ্যা হতে হবে।`,
			);
		}
		return val;
	}
	const s = translateBnDigits(String(val).trim());
	if (!/^[+-]?\d+$/.test(s)) {
		throw new BadRequestError(
			`Invalid integer for ${fieldName}`,
			`${fieldName} এর মান সঠিক সংখ্যা হতে হবে।`,
		);
	}
	const parsed = Number.parseInt(s, 10);
	if (!Number.isSafeInteger(parsed)) {
		throw new BadRequestError(
			`Invalid integer for ${fieldName}`,
			`${fieldName} এর মান সঠিক সংখ্যা হতে হবে।`,
		);
	}
	return parsed;
}

export function normalizeContact(contact: string): string {
	let c = (contact || "").trim().toLowerCase();
	if (!c.includes("@")) {
		c = c.replace(/[\s-]/g, "");
	}
	return c;
}

export function isValidContact(contact: string): { valid: boolean; contactType: string } {
	const c = normalizeContact(contact);
	if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c)) {
		return { valid: true, contactType: "gmail" };
	}
	if (/^\+?[0-9]{10,15}$/.test(c)) {
		return { valid: true, contactType: "mobile" };
	}
	return { valid: false, contactType: "" };
}

export function csvSafe(val: unknown): string {
	const s = val === null || val === undefined ? "" : String(val);
	if (s && /^[=+\-@\t\r]/.test(s)) {
		return "'" + s;
	}
	return s;
}

export function csvEscapeCell(val: unknown, applyFormulaSafe = true): string {
	const s = applyFormulaSafe ? csvSafe(val) : val === null || val === undefined ? "" : String(val);
	if (/[",\r\n]/.test(s)) {
		return `"${s.replace(/"/g, '""')}"`;
	}
	return s;
}

export function sanitizeFilename(name: string): string {
	const cleaned = (name || "").replace(/[^a-zA-Z0-9._-]/g, "_");
	return cleaned || `resource_${randomHex(4)}.pdf`;
}

export function randomHex(numBytes: number): string {
	const buf = new Uint8Array(numBytes);
	crypto.getRandomValues(buf);
	return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomOtp6(): string {
	const buf = new Uint32Array(1);
	const limit = 0x100000000 - (0x100000000 % 900000);
	let r: number;
	do {
		crypto.getRandomValues(buf);
		r = buf[0]!;
	} while (r >= limit);
	return String(100000 + (r % 900000));
}

function timingSafeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return diff === 0;
}

async function derivePbkdf2Hex(
	password: string,
	salt: string,
	iterations = 100000,
): Promise<string> {
	const encoder = new TextEncoder();
	const keyMaterial = await crypto.subtle.importKey(
		"raw",
		encoder.encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt: encoder.encode(salt),
			iterations,
		},
		keyMaterial,
		256,
	);
	return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string, salt?: string): Promise<string> {
	const useSalt = salt ?? randomHex(16);
	const digest = await derivePbkdf2Hex(password, useSalt, 100000);
	return `${useSalt}$${digest}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	if (!stored || typeof stored !== "string") return false;
	const parts = stored.split("$");
	if (parts.length === 2) {
		const [salt, expectedHash] = parts;
		if (!salt || !expectedHash) return false;
		const derived = await derivePbkdf2Hex(password, salt, 100000);
		return timingSafeEqualHex(derived, expectedHash.toLowerCase());
	}
	if (parts.length === 4 && parts[0] === "pbkdf2_sha256") {
		const iters = Number.parseInt(parts[1]!, 10);
		const salt = parts[2]!;
		const expectedHash = parts[3]!;
		if (!Number.isInteger(iters) || iters <= 0 || iters > 100000 || !salt || !expectedHash) {
			return false;
		}
		const derived = await derivePbkdf2Hex(password, salt, iters);
		return timingSafeEqualHex(derived, expectedHash.toLowerCase());
	}
	return false;
}

export interface PrayerRowForStreak {
	day_number: number;
	got_first_takbir: number;
}

export function calculateStreak(prayerRows: PrayerRowForStreak[]): {
	streak: number;
	totalTakbir: number;
} {
	const byDay = new Map<number, number>();
	const loggedByDay = new Map<number, number>();
	const nonTakbirByDay = new Map<number, number>();
	let totalTakbir = 0;

	for (const r of prayerRows) {
		const d = Number(r.day_number);
		byDay.set(d, byDay.get(d) ?? 0);
		loggedByDay.set(d, (loggedByDay.get(d) ?? 0) + 1);
		nonTakbirByDay.set(d, nonTakbirByDay.get(d) ?? 0);
		if (Number(r.got_first_takbir) === 1) {
			byDay.set(d, (byDay.get(d) ?? 0) + 1);
			totalTakbir += 1;
		} else {
			nonTakbirByDay.set(d, (nonTakbirByDay.get(d) ?? 0) + 1);
		}
	}

	if (loggedByDay.size === 0) {
		return { streak: 0, totalTakbir: 0 };
	}

	const completedDays = new Set<number>();
	for (const [d, cnt] of byDay.entries()) {
		if (cnt === 5) completedDays.add(d);
	}
	const activeDays = Array.from(loggedByDay.entries())
		.filter(([, cnt]) => cnt > 0)
		.map(([d]) => d)
		.sort((a, b) => a - b);

	if (activeDays.length === 0) {
		return { streak: 0, totalTakbir };
	}

	const highestDay = activeDays[activeDays.length - 1]!;

	const countRunEndingAt = (endDay: number): number => {
		let run = 0;
		let k = endDay;
		while (k >= 1 && (byDay.get(k) ?? 0) === 5) {
			run += 1;
			k -= 1;
		}
		return run;
	};

	if (completedDays.has(highestDay)) {
		return { streak: countRunEndingAt(highestDay), totalTakbir };
	}

	if ((loggedByDay.get(highestDay) ?? 0) < 5 && (nonTakbirByDay.get(highestDay) ?? 0) === 0) {
		if (completedDays.has(highestDay - 1)) {
			return { streak: countRunEndingAt(highestDay - 1), totalTakbir };
		}
		if (completedDays.size > 0) {
			const maxComp = Math.max(...completedDays);
			const hasLoggedBetween = activeDays.some((d) => maxComp < d && d < highestDay);
			if (!hasLoggedBetween) {
				return { streak: countRunEndingAt(maxComp), totalTakbir };
			}
		}
	}

	return { streak: 0, totalTakbir };
}

export function bytesToBase64(bytes: Uint8Array): string {
	const CHUNK = 0x8000;
	const parts: string[] = [];
	for (let i = 0; i < bytes.length; i += CHUNK) {
		const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
		parts.push(String.fromCharCode(...slice));
	}
	return btoa(parts.join(""));
}

export function base64ToBytes(rawB64: string): Uint8Array {
	const cleaned = (rawB64.includes(",") ? rawB64.split(",").pop() || "" : rawB64).replace(
		/\s+/g,
		"",
	);
	let binary: string;
	try {
		binary = atob(cleaned);
	} catch {
		throw new BadRequestError("Invalid base64 file payload");
	}
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export function chunkString(str: string, chunkSize = 500_000): string[] {
	if (!str) return [];
	const chunks: string[] = [];
	for (let i = 0; i < str.length; i += chunkSize) {
		chunks.push(str.slice(i, i + chunkSize));
	}
	return chunks;
}
