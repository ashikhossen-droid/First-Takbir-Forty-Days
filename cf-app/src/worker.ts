import { ensureSeeded } from "./seed.ts";
import { SYLLABUS_ASSET_MAP, SYLLABUS_CHUNKED_ASSETS } from "./syllabus-seed.ts";
import {
	addMinutesBdIso,
	asStr,
	BadRequestError,
	base64ToBytes,
	bdBackupTimestamp,
	bytesToBase64,
	calculateStreak,
	chunkString,
	csvEscapeCell,
	hashPassword,
	isValidContact,
	MAX_BODY_BYTES,
	normalizeContact,
	nowBdIso,
	parseIntStrict,
	PayloadTooLargeError,
	randomHex,
	randomOtp6,
	sanitizeFilename,
	todayBdStr,
	VALID_PRAYER_STATUSES,
	VALID_WAQTS,
	verifyPassword,
} from "./utils.ts";

export interface Env {
	DB: D1Database;
	ASSETS?: Fetcher;
	PDF_BUCKET?: R2Bucket;
	RESEND_API_KEY?: string;
	EMAIL_FROM?: string;
}

type DbUser = {
	id: number;
	name: string;
	roll: string;
	batch_id: number;
	batch_name: string;
	contact: string;
	contact_type: string;
	password_hash?: string;
	role: string;
	is_verified: number;
	approval_status?: string;
	start_date: string;
	prayer_times_json: string;
	avatar_url?: string;
	bound_device_id?: string;
	created_at: string;
};

type AttendancePolicy = {
	batch_id: number;
	require_active_session: number;
	require_device_lock: number;
	center_lat: number | null;
	center_lng: number | null;
	radius_m: number;
	allowed_ip: string;
};

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const R = 6371000;
	const dLat = toRad(lat2 - lat1);
	const dLng = toRad(lng2 - lng1);
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
	return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function ipMatchesAllowed(clientIp: string, allowedRaw: string): boolean {
	const clean = (clientIp || "").trim();
	const rules = (allowedRaw || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (rules.length === 0) return true;
	if (!clean) return false;
	return rules.some((rule) => (rule.endsWith(".") ? clean.startsWith(rule) : clean === rule));
}

async function resolveAttendancePolicy(db: D1Database, batchId: number): Promise<AttendancePolicy> {
	const row = await db
		.prepare(
			`SELECT * FROM attendance_policies WHERE batch_id IN (?, 0) ORDER BY CASE WHEN batch_id = ? THEN 0 ELSE 1 END LIMIT 1`,
		)
		.bind(batchId, batchId)
		.first<AttendancePolicy>();
	return (
		row ?? {
			batch_id: 0,
			require_active_session: 0,
			require_device_lock: 1,
			center_lat: null,
			center_lng: null,
			radius_m: 150,
			allowed_ip: "",
		}
	);
}

async function getActiveClassSession(
	db: D1Database,
	today: string,
	batchId: number,
	nowIso: string,
): Promise<{ id: number; batch_id: number | null; session_date: string; access_code: string; expires_at: string } | null> {
	const rows = await db
		.prepare(
			`SELECT * FROM class_sessions
			 WHERE session_date = ? AND is_active = 1 AND (batch_id IS NULL OR batch_id = ?)
			 ORDER BY id DESC LIMIT 5`,
		)
		.bind(today, batchId)
		.all<{ id: number; batch_id: number | null; session_date: string; access_code: string; expires_at: string }>();
	for (const s of rows.results ?? []) {
		if (!s.expires_at || s.expires_at >= nowIso) {
			return s;
		}
	}
	return null;
}

function getClientIp(request: Request): string {
	const cfIp = request.headers.get("CF-Connecting-IP") || "";
	if (cfIp.trim()) return cfIp.trim();
	const fwd = request.headers.get("X-Forwarded-For") || "";
	return fwd.split(",")[0]?.trim() || "";
}

async function verifyAttendanceRestrictions(params: {
	db: D1Database;
	user: DbUser;
	policy: AttendancePolicy;
	sess: { id: number; access_code: string; expires_at: string } | null;
	code: string;
	action: "check-in" | "check-out";
	data: Record<string, unknown>;
	clientIp: string;
	today: string;
	existingAtt?: { id: number; device_id?: string; verified_code: string } | null;
}): Promise<{ error?: Response; deviceId: string; lat: number | null; lng: number | null; distanceM: number | null }> {
	const { db, user, policy, sess, code, action, data, clientIp, today, existingAtt } = params;
	if (sess) {
		if (!code) {
			return {
				error: jsonResponse(400, {
					error: "Class access code required",
					error_bn: "ক্লাসরুম হাজিরা পিন / কোড লিখুন।",
				}),
				deviceId: "",
				lat: null,
				lng: null,
				distanceM: null,
			};
		}
		if (sess.access_code.toUpperCase() !== code) {
			return {
				error: jsonResponse(403, {
					error: "Invalid or expired classroom code",
					error_bn: "ক্লাসরুম হাজিরা পিন সঠিক নয় অথবা সময় শেষ হয়ে গেছে।",
				}),
				deviceId: "",
				lat: null,
				lng: null,
				distanceM: null,
			};
		}
	} else if (policy.require_active_session === 1) {
		return {
			error: jsonResponse(403, {
				error: "No active classroom session",
				error_bn: "এই মুহূর্তে কোনো সক্রিয় ক্লাস সেশন বা পিন চালু নেই।",
			}),
			deviceId: "",
			lat: null,
			lng: null,
			distanceM: null,
		};
	}

	let lat: number | null = null;
	let lng: number | null = null;
	let distanceM: number | null = null;
	if (data.lat !== undefined && data.lat !== null && data.lng !== undefined && data.lng !== null) {
		const pLat = Number(data.lat);
		const pLng = Number(data.lng);
		if (Number.isFinite(pLat) && Number.isFinite(pLng) && pLat >= -90 && pLat <= 90 && pLng >= -180 && pLng <= 180) {
			lat = pLat;
			lng = pLng;
		}
	}
	if (policy.center_lat !== null && policy.center_lng !== null) {
		if (lat === null || lng === null) {
			return {
				error: jsonResponse(403, {
					error: "GPS location required for classroom attendance",
					error_bn: "ক্লাসরুমের অবস্থান যাচাই করতে ডিভাইসের Location (GPS) চালু করে অনুমতি দিন।",
				}),
				deviceId: "",
				lat: null,
				lng: null,
				distanceM: null,
			};
		}
		distanceM = Math.round(haversineMeters(lat, lng, policy.center_lat, policy.center_lng));
		const maxR = Math.max(20, Number(policy.radius_m) || 150);
		if (distanceM > maxR) {
			return {
				error: jsonResponse(403, {
					error: `Outside authorized classroom zone (${distanceM}m away, max ${maxR}m)`,
					error_bn: `আপনি ক্লাসরুমের অনুমোদিত সীমানার বাইরে আছেন (${distanceM} মিটার দূরে; অনুমোদিত ${maxR} মিটার)।`,
				}),
				deviceId: "",
				lat,
				lng,
				distanceM,
			};
		}
	}

	if (policy.allowed_ip && !ipMatchesAllowed(clientIp, policy.allowed_ip)) {
		return {
			error: jsonResponse(403, {
				error: "Attendance allowed only from authorized classroom network",
				error_bn: "শুধুমাত্র অনুমোদিত ক্লাসরুম ওয়াই-ফাই / নেটওয়ার্ক থেকে হাজিরা দেওয়া যাবে।",
			}),
			deviceId: "",
			lat,
			lng,
			distanceM,
		};
	}

	const deviceId = asStr(data.device_id).slice(0, 120);
	if (policy.require_device_lock === 1) {
		if (policy.require_active_session === 1 && !deviceId) {
			return {
				error: jsonResponse(400, {
					error: "Device identifier required",
					error_bn: "ডিভাইস শনাক্ত করা যায়নি; পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
				}),
				deviceId: "",
				lat,
				lng,
				distanceM,
			};
		}
		if (deviceId) {
			if (policy.require_active_session === 1 && user.bound_device_id && user.bound_device_id !== deviceId) {
				return {
					error: jsonResponse(403, {
						error: "Account bound to another authorized device",
						error_bn: "আপনার অ্যাকাউন্টটি অন্য একটি অনুমোদিত ডিভাইসে যুক্ত। ডিভাইস বদলালে অ্যাডমিনের মাধ্যমে রিসেট করান।",
					}),
					deviceId,
					lat,
					lng,
					distanceM,
				};
			}
			if (action === "check-in") {
				const usedByOther = await db
					.prepare(
						"SELECT id FROM class_attendance WHERE session_date = ? AND device_id = ? AND user_id != ? LIMIT 1",
					)
					.bind(today, deviceId, user.id)
					.first();
				if (usedByOther) {
					return {
						error: jsonResponse(403, {
							error: "This device already logged attendance for another student today",
							error_bn: "এই ডিভাইস থেকে আজ ইতিমধ্যে অন্য একজনের হাজিরা রেকর্ড হয়েছে; নিজস্ব ডিভাইস ব্যবহার করুন।",
						}),
						deviceId,
						lat,
						lng,
						distanceM,
					};
				}
			} else if (action === "check-out" && existingAtt?.device_id && existingAtt.device_id !== deviceId) {
				return {
					error: jsonResponse(403, {
						error: "Check-Out must be submitted from the same device used for Check-In",
						error_bn: "যে ডিভাইস দিয়ে প্রবেশ (Check-In) করেছেন, সেই একই ডিভাইস দিয়ে প্রস্থান (Check-Out) করতে হবে।",
					}),
					deviceId,
					lat,
					lng,
					distanceM,
				};
			}
		}
	}

	return { deviceId, lat, lng, distanceM };
}

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(
	status: number,
	payload: unknown,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			...CORS_HEADERS,
			"Content-Type": "application/json; charset=utf-8",
			...(extraHeaders || {}),
		},
	});
}

function bytesResponse(
	status: number,
	contentType: string,
	data: Uint8Array | string,
	extraHeaders?: Record<string, string>,
): Response {
	const body = typeof data === "string" ? data : new Uint8Array(data);
	return new Response(body, {
		status,
		headers: {
			...CORS_HEADERS,
			"Content-Type": contentType,
			...(extraHeaders || {}),
		},
	});
}

function sanitizeUser(row: DbUser): Record<string, unknown> {
	const out: Record<string, unknown> = { ...row };
	delete out.password_hash;
	let prayerTimes: Record<string, unknown> = {};
	try {
		prayerTimes = JSON.parse((row.prayer_times_json as string) || "{}");
	} catch {
		prayerTimes = {};
	}
	out.prayer_times = prayerTimes;
	out.avatar_url = (row.avatar_url as string) || "";
	return out;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const rawLen = request.headers.get("Content-Length");
	if (rawLen !== null) {
		const len = Number(rawLen);
		if (!Number.isFinite(len) || len < 0) {
			throw new BadRequestError("Invalid Content-Length");
		}
		if (len > MAX_BODY_BYTES) {
			throw new PayloadTooLargeError(`Request body exceeds limit of ${MAX_BODY_BYTES} bytes`);
		}
	}
	const buf = await request.arrayBuffer();
	if (buf.byteLength > MAX_BODY_BYTES) {
		throw new PayloadTooLargeError(`Request body exceeds limit of ${MAX_BODY_BYTES} bytes`);
	}
	if (buf.byteLength === 0) {
		return {};
	}
	const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buf);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new BadRequestError("Invalid JSON payload", "সঠিক JSON ডেটা পাঠান।");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new BadRequestError("JSON object expected", "JSON অবজেক্ট পাঠানো আবশ্যক।");
	}
	return parsed as Record<string, unknown>;
}

async function getAuthUser(
	request: Request,
	url: URL,
	db: D1Database,
): Promise<DbUser | null> {
	const auth = request.headers.get("Authorization") || "";
	let token = "";
	if (auth.startsWith("Bearer ")) {
		token = auth.slice(7).trim();
	}
	if (!token) {
		token = (url.searchParams.get("token") || "").trim();
	}
	if (!token) return null;

	const row = await db
		.prepare(
			`SELECT u.*, b.name AS batch_name
			 FROM sessions s
			 JOIN users u ON u.id = s.user_id
			 JOIN batches b ON b.id = u.batch_id
			 WHERE s.token = ?`,
		)
		.bind(token)
		.first<DbUser>();
	return row ?? null;
}

async function requireUser(
	request: Request,
	url: URL,
	db: D1Database,
): Promise<{ user: DbUser } | { error: Response }> {
	const user = await getAuthUser(request, url, db);
	if (!user) {
		return {
			error: jsonResponse(401, {
				error: "Authentication required",
				error_bn: "দয়া করে আগে লগইন করুন।",
			}),
		};
	}
	return { user };
}

async function requireAdmin(
	request: Request,
	url: URL,
	db: D1Database,
): Promise<{ user: DbUser } | { error: Response }> {
	const auth = await requireUser(request, url, db);
	if ("error" in auth) return auth;
	if (auth.user.role !== "admin" && auth.user.role !== "scholar") {
		return {
			error: jsonResponse(403, {
				error: "Admin access required",
				error_bn: "শুধুমাত্র অ্যাডমিন বা স্কলার প্রবেশ করতে পারবেন।",
			}),
		};
	}
	return auth;
}

async function requireStrictAdmin(
	request: Request,
	url: URL,
	db: D1Database,
): Promise<{ user: DbUser } | { error: Response }> {
	const auth = await requireUser(request, url, db);
	if ("error" in auth) return auth;
	if (auth.user.role !== "admin") {
		return {
			error: jsonResponse(403, {
				error: "Strict admin access required",
				error_bn: "শুধুমাত্র মূল অ্যাডমিন এই কাজটি করতে পারবেন।",
			}),
		};
	}
	return auth;
}

async function trySendEmailOtp(
	env: Env,
	recipient: string,
	otpCode: string,
): Promise<boolean> {
	const apiKey = (env.RESEND_API_KEY || "").trim();
	const fromAddr = (env.EMAIL_FROM || "").trim();
	if (!apiKey || !fromAddr) return false;
	try {
		const res = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				from: fromAddr,
				to: [recipient],
				subject: "Daily Muhasaba — Verification Code",
				text: `Your verification code for Daily Muhasaba is: ${otpCode} (valid for 10 minutes).`,
			}),
		});
		return res.ok;
	} catch {
		return false;
	}
}

async function handleStatic(request: Request, url: URL, env: Env): Promise<Response> {
	if (!env.ASSETS) {
		return jsonResponse(404, { error: "Static assets binding unavailable" });
	}
	const pathname = url.pathname;

	if (pathname === "/favicon.ico") {
		const iconUrl = new URL("/icons/icon-192.png", url.origin);
		const iconRes = await env.ASSETS.fetch(new Request(iconUrl.toString(), { method: "GET" }));
		if (iconRes.ok) {
			const data = await iconRes.arrayBuffer();
			return new Response(data, {
				status: 200,
				headers: {
					...CORS_HEADERS,
					"Content-Type": "image/png",
					"Cache-Control": "public, max-age=86400",
				},
			});
		}
		return new Response(null, {
			status: 204,
			headers: { ...CORS_HEADERS },
		});
	}

	// Serve /admin cleanly without forcing caller to chase redirects if needed, or fetch /admin/index.html
	const assetRes = await env.ASSETS.fetch(request);
	if (assetRes.status !== 404) {
		return assetRes;
	}

	const lastSegment = pathname.split("/").pop() || "";
	const dotIdx = lastSegment.lastIndexOf(".");
	if (dotIdx > 0) {
		return jsonResponse(404, { error: "File not found" });
	}

	const fallbackPath =
		pathname === "/admin" || pathname.startsWith("/admin/")
			? "/admin/index.html"
			: "/index.html";
	const fallbackRes = await env.ASSETS.fetch(
		new Request(new URL(fallbackPath, url.origin).toString(), { method: "GET" }),
	);
	if (fallbackRes.status !== 404) {
		return fallbackRes;
	}
	return jsonResponse(404, { error: "Not found" });
}

function isConstraintError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return /constraint|unique|foreign key/i.test(msg);
}

async function handleApi(request: Request, url: URL, env: Env): Promise<Response> {
	const db = env.DB;
	await ensureSeeded(db);

	const path = url.pathname;
	const method = request.method.toUpperCase();

	try {
		// ================= GET ROUTES =================
		if (method === "GET") {
			if (path === "/api/health") {
				return jsonResponse(200, {
					status: "ok",
					time: nowBdIso(),
					today: todayBdStr(),
				});
			}

			if (path === "/api/tts") {
				const textQ = asStr(url.searchParams.get("q")).trim();
				const rawLang = asStr(url.searchParams.get("lang"), "ar").trim().toLowerCase();
				const lang = rawLang === "en" || rawLang === "bn" ? rawLang : "ar";
				if (!textQ || textQ.length > 250) {
					return jsonResponse(400, { error: "Text query (1-250 chars) required" });
				}
				const ttsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=${lang}&client=gtx&q=${encodeURIComponent(textQ)}`;
				try {
					const up = await fetch(ttsUrl, {
						headers: { "User-Agent": "Mozilla/5.0" },
					});
					if (!up.ok) {
						return jsonResponse(502, { error: `TTS upstream HTTP ${up.status}` });
					}
					const buf = await up.arrayBuffer();
					return new Response(buf, {
						status: 200,
						headers: {
							"Access-Control-Allow-Origin": "*",
							"Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
							"Access-Control-Allow-Headers": "Content-Type, Authorization",
							"Content-Type": "audio/mpeg",
							"Cache-Control": "public, max-age=86400",
						},
					});
				} catch (err) {
					return jsonResponse(502, { error: "TTS unavailable" });
				}
			}

			if (path === "/api/qari-audio") {
				const qari = asStr(url.searchParams.get("qari")).trim().toLowerCase();
				if (qari !== "husary" && qari !== "alafasy" && qari !== "minshawi") {
					return jsonResponse(400, { error: "Invalid qari (husary, alafasy, minshawi)" });
				}
				const surah = parseIntStrict(url.searchParams.get("surah"), undefined, "surah");
				const ayah = parseIntStrict(url.searchParams.get("ayah"), undefined, "ayah");
				const gnum = parseIntStrict(url.searchParams.get("gnum") || "0", 0, "gnum");
				if (surah < 1 || surah > 114 || ayah < 1 || ayah > 286) {
					return jsonResponse(400, { error: "Invalid surah (1-114) or ayah (1-286)" });
				}
				const s3 = String(surah).padStart(3, "0");
				const a3 = String(ayah).padStart(3, "0");
				let upUrls: string[];
				if (qari === "husary") {
					upUrls = [`https://everyayah.com/data/Husary_Muallim_128kbps/${s3}${a3}.mp3`];
				} else if (qari === "minshawi") {
					upUrls = [`https://everyayah.com/data/Minshawy_Murattal_128kbps/${s3}${a3}.mp3`];
					if (gnum >= 1 && gnum <= 6236) {
						upUrls.push(`https://cdn.islamic.network/quran/audio/128/ar.minshawi/${gnum}.mp3`);
					}
				} else {
					upUrls = [`https://everyayah.com/data/Alafasy_128kbps/${s3}${a3}.mp3`];
					if (gnum >= 1 && gnum <= 6236) {
						upUrls.push(`https://cdn.islamic.network/quran/audio/128/ar.alafasy/${gnum}.mp3`);
					}
				}
				for (const upUrl of upUrls) {
					try {
						const up = await fetch(upUrl, {
							headers: { "User-Agent": "Mozilla/5.0" },
						});
						if (up.ok) {
							const buf = await up.arrayBuffer();
							if (buf.byteLength > 0) {
								return new Response(buf, {
									status: 200,
									headers: {
										...CORS_HEADERS,
										"Content-Type": "audio/mpeg",
										"Content-Length": String(buf.byteLength),
										"Cache-Control": "public, max-age=86400",
									},
								});
							}
						}
					} catch {}
				}
				return jsonResponse(502, { error: "Qari audio unavailable" });
			}

			if (path === "/api/dua-audio") {
				const duaId = parseIntStrict(url.searchParams.get("id"), undefined, "id");
				if (duaId < 1 || duaId > 300) {
					return jsonResponse(400, { error: "Invalid dua audio id (1-300)" });
				}
				const upUrl = `https://www.hisnmuslim.com/audio/ar/${duaId}.mp3`;
				try {
					const up = await fetch(upUrl, {
						headers: { "User-Agent": "Mozilla/5.0" },
					});
					if (!up.ok) {
						return jsonResponse(502, { error: `Dua audio upstream HTTP ${up.status}` });
					}
					const buf = await up.arrayBuffer();
					if (buf.byteLength === 0) {
						return jsonResponse(502, { error: "Empty dua audio response" });
					}
					return new Response(buf, {
						status: 200,
						headers: {
							...CORS_HEADERS,
							"Content-Type": "audio/mpeg",
							"Content-Length": String(buf.byteLength),
							"Cache-Control": "public, max-age=86400",
						},
					});
				} catch {
					return jsonResponse(502, { error: "Dua audio unavailable" });
				}
			}

			if (path === "/api/zakat/nisab") {
				let dateStr = todayBdStr();
				let xauBdt = 471473.56;
				let xagBdt = 5751.54;
				let liveOk = false;
				let sourceName = "reference-fallback";
				try {
					const [rAu, rAg] = await Promise.all([
						fetch("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json", {
							headers: { "User-Agent": "Mozilla/5.0" },
						}),
						fetch("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xag.json", {
							headers: { "User-Agent": "Mozilla/5.0" },
						}),
					]);
					if (rAu.ok && rAg.ok) {
						const auJson = (await rAu.json()) as { date?: string; xau?: { bdt?: number } };
						const agJson = (await rAg.json()) as { date?: string; xag?: { bdt?: number } };
						const auRate = Number(auJson?.xau?.bdt || 0);
						const agRate = Number(agJson?.xag?.bdt || 0);
						if (auRate > 0 && agRate > 0) {
							xauBdt = auRate;
							xagBdt = agRate;
							dateStr = String(agJson?.date || auJson?.date || dateStr);
							liveOk = true;
							sourceName = "currency-api-live";
						}
					}
				} catch {}
				const TROY_OZ_G = 31.1034768;
				const goldGramBdt = Math.round((xauBdt / TROY_OZ_G) * 100) / 100;
				const silverGramBdt = Math.round((xagBdt / TROY_OZ_G) * 100) / 100;
				return jsonResponse(200, {
					live: liveOk,
					source: sourceName,
					date: dateStr,
					today: todayBdStr(),
					currency: "BDT",
					gold_oz_bdt: Math.round(xauBdt * 100) / 100,
					silver_oz_bdt: Math.round(xagBdt * 100) / 100,
					gold_gram_bdt: goldGramBdt,
					silver_gram_bdt: silverGramBdt,
					silver_595g_bdt: Math.round(silverGramBdt * 595),
					silver_612g_bdt: Math.round(silverGramBdt * 612.36),
					gold_85g_bdt: Math.round(goldGramBdt * 85),
					gold_87g_bdt: Math.round(goldGramBdt * 87.48),
				});
			}

			if (path === "/api/batches") {
				const rows = await db
					.prepare(
						`SELECT b.id, b.name, b.description, b.start_date, b.is_active, b.require_approval,
						        COUNT(CASE WHEN u.role='student' THEN 1 END) AS student_count
						 FROM batches b
						 LEFT JOIN users u ON u.batch_id = b.id
						 GROUP BY b.id
						 ORDER BY b.id ASC`,
					)
					.all();
				return jsonResponse(200, { batches: rows.results ?? [] });
			}

			if (path.startsWith("/api/public-kitab-pdf/")) {
				const pdfKey = path.slice("/api/public-kitab-pdf/".length).trim();
				const PUBLIC_KITAB_PDFS: Record<string, string> = {
					"ahmadullah-ruqyah": "https://ahmadullah.info/storage/books/01K9P3J7JQ4QHRSMYBWJ629T12.pdf",
					"ahmadullah-hajj": "https://ahmadullah.info/storage/books/01K8G6H01M7YX3DPF13AWMBR29.pdf",
					"ahmadullah-ramadan-27": "https://ahmadullah.info/storage/books/01K8G6ND7H28D5MSC54971QWF4.pdf",
					"ahmadullah-zilhajj": "https://ahmadullah.info/storage/books/01KRBP5D6TSE69JC33KVGKV25M.pdf",
					"ahmadullah-5waqt-dua": "https://archive.org/download/20210731_20210731_1513/%E0%A6%AA%E0%A6%BE%E0%A6%81%E0%A6%9A%20%E0%A6%93%E0%A6%AF%E0%A6%BC%E0%A6%BE%E0%A6%95%E0%A7%8D%E0%A6%A4%20%E0%A6%B8%E0%A6%BE%E0%A6%B2%E0%A6%BE%E0%A6%A4%20%E0%A6%AA%E0%A6%B0%E0%A6%B0%E0%A7%8D%E0%A6%AC%E0%A6%A4%E0%A7%80%20%E0%A6%AE%E0%A6%BE%E0%A6%B8%E0%A6%A8%E0%A7%82%E0%A6%A8%20%E0%A6%A6%E0%A7%81%E2%80%99%E0%A6%86%20%E0%A6%93%20%E0%A6%AF%E0%A6%BF%E0%A6%95%E0%A6%B0%20-%20%E0%A6%B6%E0%A6%BE%E0%A6%AF%E0%A6%BC%E0%A6%96%20%E0%A6%86%E0%A6%B9%E0%A6%AE%E0%A6%BE%E0%A6%A6%E0%A7%81%E0%A6%B2%E0%A7%8D%E0%A6%B2%E0%A6%BE%E0%A6%B9.pdf",
					"ahmadullah-tarabeeh": "https://archive.org/download/20250218_20250218_0931/%E0%A6%A4%E0%A6%BE%E0%A6%B0%E0%A6%BE%E0%A6%AC%E0%A7%80%E0%A6%B9%E0%A6%B0%20%E0%A6%B8%E0%A6%BE%E0%A6%B2%E0%A6%BE%E0%A6%A4%E0%A7%87%20%E0%A6%95%E0%A7%81%E0%A6%B0%E0%A6%86%E0%A6%A8%E0%A7%87%E0%A6%B0%20%E0%A6%AC%E0%A6%BE%E0%A6%B0%E0%A7%8D%E0%A6%A4%E0%A6%BE%20%5Bboimate.com%5D.pdf",
					"ahmadullah-ramadan-planner": "https://archive.org/download/ramadan-planner_pdf/Ramadan%20Planner.pdf",
				};
				const targetPdf = PUBLIC_KITAB_PDFS[pdfKey];
				if (!targetPdf) {
					return jsonResponse(404, { error: "Kitab PDF not found" });
				}
				try {
					const upstream = await fetch(targetPdf, { redirect: "follow" });
					if (!upstream.ok || !upstream.body) {
						return jsonResponse(502, { error: "Could not load Kitab PDF" });
					}
					return new Response(upstream.body, {
						status: 200,
						headers: {
							...CORS_HEADERS,
							"Content-Type": "application/pdf",
							"Content-Disposition": `inline; filename="${pdfKey}.pdf"`,
							"Cache-Control": "public, max-age=86400",
						},
					});
				} catch {
					return jsonResponse(502, { error: "Upstream Kitab PDF unavailable" });
				}
			}

			if (path === "/api/attendance/today") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const today = todayBdStr();
				const now = nowBdIso();
				const [sess, policy, att] = await Promise.all([
					getActiveClassSession(db, today, auth.user.batch_id, now),
					resolveAttendancePolicy(db, auth.user.batch_id),
					db
						.prepare("SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?")
						.bind(auth.user.id, today)
						.first(),
				]);
				return jsonResponse(200, {
					today,
					active_session_exists: Boolean(sess),
					session_expires_at: sess?.expires_at || "",
					policy: {
						require_active_session: policy.require_active_session === 1,
						require_device_lock: policy.require_device_lock === 1,
						location_required: policy.center_lat !== null && policy.center_lng !== null,
						radius_m: policy.radius_m,
						ip_required: Boolean(policy.allowed_ip),
					},
					attendance: att ?? null,
				});
			}

			if (path === "/api/me" || path === "/api/auth/me" || path === "/api/profile") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				return jsonResponse(200, { user: sanitizeUser(auth.user) });
			}

			if (path === "/api/checklist/items") {
				const rows = await db.prepare("SELECT * FROM checklist_items ORDER BY id ASC").all();
				return jsonResponse(200, { items: rows.results ?? [] });
			}

			if (path === "/api/syllabus-pdf") {
				const relPath = asStr(url.searchParams.get("path")).trim();
				if (!relPath) {
					return jsonResponse(400, { error: "PDF path required" });
				}
				const authUser = await getAuthUser(request, url, db);
				const isStaff = Boolean(authUser && (authUser.role === "admin" || authUser.role === "scholar"));
				if (!isStaff) {
					const userBid = authUser ? Number(authUser.batch_id || 0) : 0;
					const unlockedRow =
						userBid > 0
							? await db
									.prepare(
										`SELECT s.id FROM syllabus_items s
										 WHERE s.pdf_path = ? AND (
										   EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = ? AND a.is_locked = 0)
										   OR (
										     EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = 0 AND a.is_locked = 0)
										     AND NOT EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = ? AND a.is_locked = 1)
										   )
										 ) LIMIT 1`,
									)
									.bind(relPath, userBid, userBid)
									.first<{ id: number }>()
							: await db
									.prepare(
										`SELECT s.id FROM syllabus_items s
										 WHERE s.pdf_path = ?
										   AND EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = 0 AND a.is_locked = 0)
										 LIMIT 1`,
									)
									.bind(relPath)
									.first<{ id: number }>();
					if (!unlockedRow) {
						return jsonResponse(403, {
							error: "Locked by admin",
							error_bn: "এই পাঠটি আপনার ব্যাচের জন্য বর্তমানে লক করা আছে। অ্যাডমিন আনলক করলে পড়তে পারবেন।",
						});
					}
				}
				const assetFile = SYLLABUS_ASSET_MAP[relPath];
				if (env.PDF_BUCKET) {
					const obj =
						(await env.PDF_BUCKET.get(relPath)) ??
						(assetFile ? await env.PDF_BUCKET.get(assetFile) : null);
					if (obj) {
						const safeName = sanitizeFilename(relPath.split("/").pop() || "document.pdf");
						return new Response(obj.body, {
							status: 200,
							headers: {
								...CORS_HEADERS,
								"Content-Type": "application/pdf",
								"Content-Disposition": `inline; filename="${safeName}"`,
								"Cache-Control": "public, max-age=86400",
							},
						});
					}
				}
				const chunkMeta = SYLLABUS_CHUNKED_ASSETS[relPath];
				if (env.ASSETS && chunkMeta && chunkMeta.parts.length > 0) {
					const safeName = sanitizeFilename(relPath.split("/").pop() || "document.pdf");
					const stream = new ReadableStream<Uint8Array>({
						async start(controller) {
							try {
								for (const partName of chunkMeta.parts) {
									const partUrl = new URL(`/syllabus-pdfs/${partName}`, url.origin).toString();
									const partRes = await env.ASSETS!.fetch(new Request(partUrl, { method: "GET" }));
									if (!partRes.ok || !partRes.body) {
										controller.error(new Error(`Missing PDF chunk ${partName}`));
										return;
									}
									const reader = partRes.body.getReader();
									while (true) {
										const { done, value } = await reader.read();
										if (done) break;
										if (value) controller.enqueue(value);
									}
								}
								controller.close();
							} catch (err) {
								controller.error(err);
							}
						},
					});
					return new Response(stream, {
						status: 200,
						headers: {
							...CORS_HEADERS,
							"Content-Type": "application/pdf",
							"Content-Length": String(chunkMeta.size),
							"Content-Disposition": `inline; filename="${safeName}"`,
							"Cache-Control": "public, max-age=86400",
						},
					});
				}
				if (env.ASSETS && assetFile) {
					const assetUrl = new URL(`/syllabus-pdfs/${assetFile}`, url.origin).toString();
					const assetRes = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
					if (assetRes.ok) {
						const safeName = sanitizeFilename(relPath.split("/").pop() || assetFile);
						const headers = new Headers(assetRes.headers);
						headers.set("Access-Control-Allow-Origin", "*");
						headers.set("Content-Type", "application/pdf");
						headers.set("Content-Disposition", `inline; filename="${safeName}"`);
						return new Response(assetRes.body, { status: 200, headers });
					}
				}
				return jsonResponse(404, { error: "PDF not found" });
			}

			if (path === "/api/duas") {
				const rows = await db.prepare("SELECT * FROM duas ORDER BY id ASC").all();
				return jsonResponse(200, { duas: rows.results ?? [] });
			}

			if (path === "/api/syllabus") {
				const division = asStr(url.searchParams.get("division")).toLowerCase();
				const wantAll = url.searchParams.get("include_locked") === "1";
				const authUser = await getAuthUser(request, url, db);
				const isStaff = Boolean(authUser && (authUser.role === "admin" || authUser.role === "scholar"));
				const includeLocked = wantAll && isStaff;
				const whereParts: string[] = [];
				const binds: unknown[] = [];
				if (!includeLocked) {
					const userBid = authUser ? Number(authUser.batch_id || 0) : 0;
					if (userBid > 0) {
						whereParts.push(
							`(EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = ? AND a.is_locked = 0)
							  OR (EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = 0 AND a.is_locked = 0)
							      AND NOT EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = ? AND a.is_locked = 1)))`,
						);
						binds.push(userBid, userBid);
					} else {
						whereParts.push(
							"EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = 0 AND a.is_locked = 0)",
						);
					}
				}
				if (division === "general" || division === "alim") {
					whereParts.push("division = ?");
					binds.push(division);
				}
				const whereSql = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";
				const stmt = db.prepare(
					`SELECT * FROM syllabus_items ${whereSql} ORDER BY division ASC, folder_serial ASC, part_no ASC, id ASC`,
				);
				const rows = binds.length ? await stmt.bind(...binds).all() : await stmt.all();
				return jsonResponse(200, { items: rows.results ?? [] });
			}

			if (path === "/api/admin/syllabus") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const division = asStr(url.searchParams.get("division")).toLowerCase();
				const [rows, accessRes] = await Promise.all([
					division === "general" || division === "alim"
						? db
								.prepare(
									"SELECT * FROM syllabus_items WHERE division = ? ORDER BY folder_serial ASC, part_no ASC, id ASC",
								)
								.bind(division)
								.all<Record<string, unknown>>()
						: db
								.prepare(
									"SELECT * FROM syllabus_items ORDER BY division ASC, folder_serial ASC, part_no ASC, id ASC",
								)
								.all<Record<string, unknown>>(),
					db
						.prepare("SELECT syllabus_id, batch_id, is_locked FROM syllabus_batch_access")
						.all<{ syllabus_id: number; batch_id: number; is_locked: number }>(),
				]);
				const unlockedMap = new Map<number, number[]>();
				const lockedMap = new Map<number, number[]>();
				for (const ar of accessRes.results ?? []) {
					if (ar.is_locked === 0) {
						const arr = unlockedMap.get(ar.syllabus_id) || [];
						arr.push(ar.batch_id);
						unlockedMap.set(ar.syllabus_id, arr);
					} else if (ar.batch_id > 0) {
						const arr = lockedMap.get(ar.syllabus_id) || [];
						arr.push(ar.batch_id);
						lockedMap.set(ar.syllabus_id, arr);
					}
				}
				const enriched = (rows.results ?? []).map((it) => {
					const sid = Number(it.id);
					return {
						...it,
						unlocked_batches: unlockedMap.get(sid) ?? [],
						locked_batches: lockedMap.get(sid) ?? [],
					};
				});
				return jsonResponse(200, { items: enriched });
			}

			if (path === "/api/hadith-of-the-day") {
				const rows = await db.prepare("SELECT * FROM hadiths ORDER BY id ASC").all();
				const hadiths = rows.results ?? [];
				if (hadiths.length === 0) {
					return jsonResponse(200, { hadith: null });
				}
				const dayOrdinal = Number.parseInt(todayBdStr().replaceAll("-", ""), 10);
				const chosen = hadiths[dayOrdinal % hadiths.length];
				return jsonResponse(200, { hadith: chosen, all: hadiths });
			}

			if (path === "/api/prayers") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rows = await db
					.prepare("SELECT * FROM prayer_logs WHERE user_id = ? ORDER BY day_number ASC, id ASC")
					.bind(auth.user.id)
					.all<{ day_number: number; got_first_takbir: number }>();
				const logs = rows.results ?? [];
				const { streak, totalTakbir } = calculateStreak(logs);
				return jsonResponse(200, {
					logs,
					stats: {
						streak,
						total_takbir: totalTakbir,
						max_takbir: 200,
						total_logged: logs.length,
					},
				});
			}

			if (path === "/api/checklist") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const month = url.searchParams.get("month");
				const day = url.searchParams.get("day");
				let rows;
				if (month && day) {
					rows = await db
						.prepare(
							"SELECT * FROM checklist_logs WHERE user_id = ? AND month_number = ? AND day_of_month = ?",
						)
						.bind(
							auth.user.id,
							parseIntStrict(month, undefined, "month"),
							parseIntStrict(day, undefined, "day"),
						)
						.all();
				} else if (month) {
					rows = await db
						.prepare(
							"SELECT * FROM checklist_logs WHERE user_id = ? AND month_number = ? ORDER BY day_of_month ASC, item_id ASC",
						)
						.bind(auth.user.id, parseIntStrict(month, undefined, "month"))
						.all();
				} else {
					rows = await db
						.prepare(
							"SELECT * FROM checklist_logs WHERE user_id = ? ORDER BY month_number ASC, day_of_month ASC, item_id ASC",
						)
						.bind(auth.user.id)
						.all();
				}
				return jsonResponse(200, { logs: rows.results ?? [] });
			}

			if (path === "/api/extras") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rows = await db
					.prepare("SELECT * FROM daily_extras WHERE user_id = ? ORDER BY log_date DESC")
					.bind(auth.user.id)
					.all();
				return jsonResponse(200, { extras: rows.results ?? [] });
			}

			if (path === "/api/dashboard/summary") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const prayerRows = await db
					.prepare("SELECT day_number, got_first_takbir FROM prayer_logs WHERE user_id = ?")
					.bind(auth.user.id)
					.all<{ day_number: number; got_first_takbir: number }>();
				const { streak, totalTakbir } = calculateStreak(prayerRows.results ?? []);
				const clDone = await db
					.prepare("SELECT COUNT(*) AS cnt FROM checklist_logs WHERE user_id = ? AND completed = 1")
					.bind(auth.user.id)
					.first<{ cnt: number }>();
				const quranTotal = await db
					.prepare("SELECT COALESCE(SUM(quran_pages), 0) AS pages FROM daily_extras WHERE user_id = ?")
					.bind(auth.user.id)
					.first<{ pages: number }>();
				return jsonResponse(200, {
					user: sanitizeUser(auth.user),
					stats: {
						streak,
						total_takbir: totalTakbir,
						max_takbir: 200,
						total_logged: (prayerRows.results ?? []).length,
						checklist_done: clDone?.cnt ?? 0,
						quran_pages: quranTotal?.pages ?? 0,
					},
				});
			}

			if (path === "/api/analytics/batch") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rawBid = url.searchParams.get("batch_id");
				const batchId = rawBid
					? parseIntStrict(rawBid, undefined, "batch_id")
					: auth.user.batch_id;
				const stats = await db
					.prepare(
						`SELECT COUNT(DISTINCT u.id) AS student_count,
						        COALESCE(SUM(CASE WHEN p.got_first_takbir = 1 THEN 1 ELSE 0 END), 0) AS total_takbir,
						        COALESCE(COUNT(p.id), 0) AS total_prayer_logs
						 FROM users u
						 LEFT JOIN prayer_logs p ON p.user_id = u.id
						 WHERE u.role = 'student' AND u.batch_id = ?`,
					)
					.bind(batchId)
					.first();
				return jsonResponse(200, { batch_id: batchId, analytics: stats ?? {} });
			}

			if (path === "/api/feedback") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rows = await db
					.prepare(
						`SELECT f.*, a.name AS admin_name
						 FROM admin_feedback f
						 JOIN users a ON a.id = f.admin_id
						 WHERE f.student_id = ?
						 ORDER BY f.id DESC`,
					)
					.bind(auth.user.id)
					.all();
				return jsonResponse(200, { feedback: rows.results ?? [] });
			}

			if (path === "/api/notices") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rows =
					auth.user.role === "admin" || auth.user.role === "scholar"
						? await db
								.prepare(
									`SELECT n.*, b.name AS batch_name
									 FROM notices n
									 LEFT JOIN batches b ON b.id = n.batch_id
									 ORDER BY n.id DESC`,
								)
								.all()
						: await db
								.prepare(
									`SELECT n.*, b.name AS batch_name
									 FROM notices n
									 LEFT JOIN batches b ON b.id = n.batch_id
									 WHERE n.batch_id IS NULL OR n.batch_id = ?
									 ORDER BY n.id DESC`,
								)
								.bind(auth.user.batch_id)
								.all();
				return jsonResponse(200, { notices: rows.results ?? [] });
			}

			if (path === "/api/resources") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				let rows;
				if (auth.user.role === "admin" || auth.user.role === "scholar") {
					rows = await db
						.prepare(
							`SELECT r.*, b.name AS batch_name,
							        (SELECT COUNT(*) FROM quizzes q WHERE q.resource_id = r.id) AS quiz_count,
							        (SELECT q.id FROM quizzes q WHERE q.resource_id = r.id LIMIT 1) AS quiz_id,
							        (SELECT COUNT(*) FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE q.resource_id = r.id) AS question_count
							 FROM resources r
							 LEFT JOIN batches b ON b.id = r.batch_id
							 ORDER BY r.id DESC`,
						)
						.all();
				} else {
					rows = await db
						.prepare(
							`SELECT r.*, b.name AS batch_name,
							        (SELECT COUNT(*) FROM quizzes q WHERE q.resource_id = r.id) AS quiz_count,
							        (SELECT q.id FROM quizzes q WHERE q.resource_id = r.id LIMIT 1) AS quiz_id,
							        (SELECT COUNT(*) FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE q.resource_id = r.id) AS question_count
							 FROM resources r
							 LEFT JOIN batches b ON b.id = r.batch_id
							 WHERE r.batch_id IS NULL OR r.batch_id = ?
							 ORDER BY r.id DESC`,
						)
						.bind(auth.user.batch_id)
						.all();
				}
				return jsonResponse(200, { resources: rows.results ?? [] });
			}

			if (path.startsWith("/api/resources/") && path.endsWith("/download")) {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const resId = parseIntStrict(parts[2], undefined, "resource_id");
					const row = await db
						.prepare("SELECT * FROM resources WHERE id = ?")
						.bind(resId)
						.first<{ id: number; batch_id: number | null; file_name: string }>();
					if (!row) {
						return jsonResponse(404, { error: "Resource not found" });
					}
					if (
						auth.user.role === "student" &&
						row.batch_id !== null &&
						row.batch_id !== auth.user.batch_id
					) {
						return jsonResponse(403, {
							error: "Access denied for this batch resource",
							error_bn: "এই ফাইলটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।",
						});
					}
					const chunks = await db
						.prepare(
							"SELECT data_b64 FROM resource_file_chunks WHERE resource_id = ? ORDER BY chunk_index ASC",
						)
						.bind(resId)
						.all<{ data_b64: string }>();
					const chunkList = chunks.results ?? [];
					if (!row.file_name || chunkList.length === 0) {
						return jsonResponse(404, { error: "File not found" });
					}
					const fullB64 = chunkList.map((c) => c.data_b64).join("");
					const bytes = base64ToBytes(fullB64);
					return bytesResponse(200, "application/pdf", bytes, {
						"Content-Disposition": `inline; filename="${row.file_name}"`,
					});
				}
			}

			if (path.startsWith("/api/quizzes/")) {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 3) {
					const quizId = parseIntStrict(parts[2], undefined, "quiz_id");
					const quiz = await db
						.prepare(
							`SELECT q.*, r.batch_id
							 FROM quizzes q
							 JOIN resources r ON r.id = q.resource_id
							 WHERE q.id = ?`,
						)
						.bind(quizId)
						.first<{ id: number; batch_id: number | null }>();
					if (!quiz) {
						return jsonResponse(404, { error: "Quiz not found" });
					}
					if (
						auth.user.role === "student" &&
						quiz.batch_id !== null &&
						quiz.batch_id !== auth.user.batch_id
					) {
						return jsonResponse(403, {
							error: "Access denied for this batch quiz",
							error_bn: "এই কুইজটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।",
						});
					}
					const qsRows = await db
						.prepare(
							"SELECT id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en FROM quiz_questions WHERE quiz_id = ? ORDER BY id ASC",
						)
						.bind(quizId)
						.all<{
							id: number;
							question_bn: string;
							question_en: string;
							options_json: string;
							correct_index?: number;
							explanation_bn: string;
							explanation_en: string;
						}>();
					const questions = (qsRows.results ?? []).map((r) => {
						const d: Record<string, unknown> = {
							id: r.id,
							question_bn: r.question_bn,
							question_en: r.question_en,
							options: JSON.parse(r.options_json),
							explanation_bn: r.explanation_bn,
							explanation_en: r.explanation_en,
						};
						if (auth.user.role !== "student") {
							d.correct_index = r.correct_index;
						}
						return d;
					});
					const attempts = await db
						.prepare(
							"SELECT id, score, total_questions, created_at FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? ORDER BY id DESC",
						)
						.bind(quizId, auth.user.id)
						.all();
					return jsonResponse(200, {
						quiz,
						questions,
						attempts: attempts.results ?? [],
					});
				}
			}

			if (path === "/api/qa") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rows = await db
					.prepare(
						`SELECT q.*, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name
						 FROM qa_questions q
						 JOIN users u ON u.id = q.user_id
						 JOIN batches b ON b.id = q.batch_id
						 ORDER BY q.id DESC`,
					)
					.all();
				return jsonResponse(200, { questions: rows.results ?? [] });
			}

			if (path === "/api/leaderboard") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const rawBid = url.searchParams.get("batch_id");
				const batchId = rawBid
					? parseIntStrict(rawBid, undefined, "batch_id")
					: auth.user.batch_id;
				const rows = await db
					.prepare(
						`SELECT u.id, u.name, u.roll, b.name AS batch_name,
						        COALESCE(SUM(CASE WHEN p.got_first_takbir = 1 THEN 1 ELSE 0 END), 0) AS takbir_count,
						        COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed = 1), 0) AS checklist_count
						 FROM users u
						 JOIN batches b ON b.id = u.batch_id
						 LEFT JOIN prayer_logs p ON p.user_id = u.id
						 WHERE u.role = 'student' AND u.batch_id = ?
						 GROUP BY u.id
						 ORDER BY takbir_count DESC, checklist_count DESC, u.roll ASC
						 LIMIT 25`,
					)
					.bind(batchId)
					.all();
				return jsonResponse(200, { leaderboard: rows.results ?? [] });
			}

			// ================= ADMIN GET ROUTES =================
			if (path === "/api/admin/overview") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const [batchesRes, totalStudentsRow, totalTakbirRow, totalChecklistRow, unansweredQaRow, recentReasonsRes, needsAttentionRes] =
					await Promise.all([
						db
							.prepare(
								`SELECT b.id, b.name, b.description, b.start_date, b.is_active, b.require_approval,
								        COUNT(CASE WHEN u.role='student' THEN 1 END) AS student_count
								 FROM batches b
								 LEFT JOIN users u ON u.batch_id = b.id
								 GROUP BY b.id
								 ORDER BY b.id ASC`,
							)
							.all(),
						db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role='student'").first<{ cnt: number }>(),
						db
							.prepare("SELECT COUNT(*) AS cnt FROM prayer_logs WHERE got_first_takbir=1")
							.first<{ cnt: number }>(),
						db
							.prepare("SELECT COUNT(*) AS cnt FROM checklist_logs WHERE completed=1")
							.first<{ cnt: number }>(),
						db
							.prepare("SELECT COUNT(*) AS cnt FROM qa_questions WHERE answer_text = ''")
							.first<{ cnt: number }>(),
						db
							.prepare(
								`SELECT p.user_id, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name,
								        p.day_number, p.waqt, p.prayed_status, p.description, p.updated_at
								 FROM prayer_logs p
								 JOIN users u ON u.id = p.user_id
								 JOIN batches b ON b.id = u.batch_id
								 WHERE p.description != ''
								 ORDER BY p.updated_at DESC
								 LIMIT 15`,
							)
							.all(),
						db
							.prepare(
								`SELECT u.id, u.name, u.roll, b.name AS batch_name,
								        COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
								        MAX(p.updated_at) AS last_active
								 FROM users u
								 JOIN batches b ON b.id = u.batch_id
								 LEFT JOIN prayer_logs p ON p.user_id = u.id
								 WHERE u.role = 'student'
								 GROUP BY u.id
								 HAVING takbir_count = 0 OR last_active IS NULL
								 ORDER BY u.id DESC
								 LIMIT 15`,
							)
							.all(),
					]);
				const batches = batchesRes.results ?? [];
				return jsonResponse(200, {
					batches,
					summary: {
						total_batches: batches.length,
						total_students: totalStudentsRow?.cnt ?? 0,
						total_takbir_logs: totalTakbirRow?.cnt ?? 0,
						total_checklist_done: totalChecklistRow?.cnt ?? 0,
						unanswered_qa: unansweredQaRow?.cnt ?? 0,
					},
					recent_reasons: recentReasonsRes.results ?? [],
					needs_attention: needsAttentionRes.results ?? [],
				});
			}

			if (path === "/api/admin/batches/summary") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const batchRaw = url.searchParams.get("batch_id") || "all";
				const today = todayBdStr();
				const startDate = asStr(url.searchParams.get("start_date")) || today;
				const endDate = asStr(url.searchParams.get("end_date")) || startDate;
				if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
					return jsonResponse(400, {
						error: "Dates must be YYYY-MM-DD",
						error_bn: "সঠিক তারিখ (YYYY-MM-DD) দিন।",
					});
				}
				if (endDate < startDate) {
					return jsonResponse(400, {
						error: "end_date must be >= start_date",
						error_bn: "শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।",
					});
				}
				const ms1 = Date.parse(`${startDate}T00:00:00Z`);
				const ms2 = Date.parse(`${endDate}T00:00:00Z`);
				const totalDays = Math.min(120, Math.max(1, Math.round((ms2 - ms1) / 86400000) + 1));

				let stuSql = `
					SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name
					FROM users u
					JOIN batches b ON b.id = u.batch_id
					WHERE u.role = 'student' AND COALESCE(u.approval_status, 'approved') = 'approved'`;
				const stuParams: unknown[] = [];
				if (batchRaw && batchRaw !== "all") {
					stuSql += " AND u.batch_id = ?";
					stuParams.push(parseIntStrict(batchRaw, undefined, "batch_id"));
				}
				stuSql += " ORDER BY b.id ASC, u.roll ASC";
				const stuStmt = db.prepare(stuSql);
				const stuRes = stuParams.length > 0 ? await stuStmt.bind(...stuParams).all() : await stuStmt.all();
				const stuRows = (stuRes.results ?? []) as Array<{
					id: number;
					name: string;
					roll: string;
					batch_id: number;
					batch_name: string;
				}>;

				const [itemsRes, clRes, prRes] = await Promise.all([
					db
						.prepare("SELECT id, title_bn, title_en, category FROM checklist_items ORDER BY id ASC")
						.all(),
					db
						.prepare(
							`SELECT user_id, item_id, COUNT(DISTINCT log_date) AS done_cnt
							 FROM checklist_logs
							 WHERE completed = 1 AND log_date >= ? AND log_date <= ?
							 GROUP BY user_id, item_id`,
						)
						.bind(startDate, endDate)
						.all<{ user_id: number; item_id: number; done_cnt: number }>(),
					db
						.prepare(
							`SELECT user_id,
							        COALESCE(SUM(CASE WHEN got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
							        COUNT(*) AS prayers_logged
							 FROM prayer_logs
							 WHERE log_date >= ? AND log_date <= ?
							 GROUP BY user_id`,
						)
						.bind(startDate, endDate)
						.all<{ user_id: number; takbir_count: number; prayers_logged: number }>(),
				]);

				const items = itemsRes.results ?? [];
				const clCounts = new Map<number, Record<string, number>>();
				for (const r of clRes.results ?? []) {
					let map = clCounts.get(r.user_id);
					if (!map) {
						map = {};
						clCounts.set(r.user_id, map);
					}
					map[String(r.item_id)] = Number(r.done_cnt);
				}
				const prCounts = new Map<number, { takbir_count: number; prayers_logged: number }>();
				for (const r of prRes.results ?? []) {
					prCounts.set(r.user_id, {
						takbir_count: Number(r.takbir_count),
						prayers_logged: Number(r.prayers_logged),
					});
				}
				const maxPossible = totalDays * Math.max(1, items.length);
				const summaryStudents = stuRows.map((st) => {
					const byItem = clCounts.get(st.id) ?? {};
					let totalDone = 0;
					for (const v of Object.values(byItem)) totalDone += v;
					const pinfo = prCounts.get(st.id) ?? { takbir_count: 0, prayers_logged: 0 };
					const pct = maxPossible > 0 ? Math.min(100, Math.round((totalDone / maxPossible) * 100)) : 0;
					return {
						...st,
						checklist_by_item: byItem,
						checklist_total_done: totalDone,
						takbir_count: pinfo.takbir_count,
						prayers_logged: pinfo.prayers_logged,
						pct,
					};
				});

				return jsonResponse(200, {
					batch_id: batchRaw,
					start_date: startDate,
					end_date: endDate,
					total_days: totalDays,
					items,
					students: summaryStudents,
				});
			}

			if (path === "/api/admin/attendance") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const targetDate = asStr(url.searchParams.get("date")) || todayBdStr();
				const batchRaw = url.searchParams.get("batch_id") || "all";
				const batchIdNum = batchRaw && batchRaw !== "all" ? parseIntStrict(batchRaw, undefined, "batch_id") : 0;
				const now = nowBdIso();
				const sessionsRes = await db
					.prepare(
						`SELECT s.*, b.name AS batch_name
						 FROM class_sessions s
						 LEFT JOIN batches b ON b.id = s.batch_id
						 WHERE s.session_date = ? AND s.is_active = 1 AND (s.expires_at = '' OR s.expires_at IS NULL OR s.expires_at >= ?)
						 ORDER BY s.id DESC`,
					)
					.bind(targetDate, now)
					.all();
				let attSql = `
					SELECT a.*, u.name AS student_name, u.roll AS student_roll, u.bound_device_id, b.name AS batch_name
					FROM class_attendance a
					JOIN users u ON u.id = a.user_id
					JOIN batches b ON b.id = a.batch_id
					WHERE a.session_date = ?`;
				const attParams: unknown[] = [targetDate];
				if (batchRaw && batchRaw !== "all") {
					attSql += " AND a.batch_id = ?";
					attParams.push(batchIdNum);
				}
				attSql += " ORDER BY a.check_in_at DESC";
				const [attRes, policy] = await Promise.all([
					db.prepare(attSql).bind(...attParams).all(),
					resolveAttendancePolicy(db, batchIdNum),
				]);
				return jsonResponse(200, {
					date: targetDate,
					admin_ip: getClientIp(request),
					policy,
					sessions: sessionsRes.results ?? [],
					attendance: attRes.results ?? [],
				});
			}

			if (path === "/api/admin/students") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const batchId = url.searchParams.get("batch_id");
				const search = (url.searchParams.get("search") || "").trim().toLowerCase();
				let query = `
					SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name,
					       u.contact, u.contact_type, u.role, COALESCE(u.approval_status, 'approved') AS approval_status,
					       u.start_date, u.created_at,
					       COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
					       COALESCE(COUNT(DISTINCT p.day_number), 0) AS days_logged,
					       COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed=1), 0) AS checklist_done,
					       COALESCE((SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.user_id = u.id), 0) AS quizzes_taken
					FROM users u
					JOIN batches b ON b.id = u.batch_id
					LEFT JOIN prayer_logs p ON p.user_id = u.id
					WHERE 1=1`;
				const params: unknown[] = [];
				if (batchId && batchId !== "all") {
					query += " AND u.batch_id = ?";
					params.push(parseIntStrict(batchId, undefined, "batch_id"));
				}
				query +=
					" GROUP BY u.id ORDER BY CASE WHEN COALESCE(u.approval_status, 'approved')='pending' THEN 0 ELSE 1 END, CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC";
				const stmt = db.prepare(query);
				const res = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
				let rows = (res.results ?? []) as Array<Record<string, unknown>>;
				if (search) {
					rows = rows.filter(
						(r) =>
							String(r.name || "").toLowerCase().includes(search) ||
							String(r.roll || "").toLowerCase().includes(search) ||
							String(r.contact || "").toLowerCase().includes(search),
					);
				}
				return jsonResponse(200, { students: rows });
			}

			if (path.startsWith("/api/admin/students/") && !path.endsWith("/export")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const sid = parseIntStrict(parts[3], undefined, "student_id");
					const student = await db
						.prepare(
							`SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name,
							        u.contact, u.contact_type, u.start_date, u.created_at,
							        COALESCE(u.avatar_url, '') AS avatar_url
							 FROM users u
							 JOIN batches b ON b.id = u.batch_id
							 WHERE u.id = ? AND u.role = 'student'`,
						)
						.bind(sid)
						.first();
					if (!student) {
						return jsonResponse(404, { error: "Student not found" });
					}
					const [prayersRes, checklistRes, extrasRes, feedbackRes, quizAttemptsRes] =
						await Promise.all([
							db
								.prepare(
									"SELECT * FROM prayer_logs WHERE user_id = ? ORDER BY day_number ASC, id ASC",
								)
								.bind(sid)
								.all<{ day_number: number; got_first_takbir: number }>(),
							db
								.prepare(
									`SELECT c.*, i.title_bn, i.title_en
									 FROM checklist_logs c
									 JOIN checklist_items i ON i.id = c.item_id
									 WHERE c.user_id = ?
									 ORDER BY c.month_number ASC, c.day_of_month ASC, c.item_id ASC`,
								)
								.bind(sid)
								.all(),
							db
								.prepare("SELECT * FROM daily_extras WHERE user_id = ? ORDER BY log_date DESC")
								.bind(sid)
								.all(),
							db
								.prepare(
									`SELECT f.*, a.name AS admin_name
									 FROM admin_feedback f
									 JOIN users a ON a.id = f.admin_id
									 WHERE f.student_id = ?
									 ORDER BY f.id DESC`,
								)
								.bind(sid)
								.all(),
							db
								.prepare(
									`SELECT qa.*, q.title_bn, q.title_en
									 FROM quiz_attempts qa
									 JOIN quizzes q ON q.id = qa.quiz_id
									 WHERE qa.user_id = ?
									 ORDER BY qa.id DESC`,
								)
								.bind(sid)
								.all(),
						]);
					const prayers = prayersRes.results ?? [];
					const { streak, totalTakbir } = calculateStreak(prayers);
					return jsonResponse(200, {
						student,
						stats: { streak, total_takbir: totalTakbir },
						prayers,
						checklist: checklistRes.results ?? [],
						extras: extrasRes.results ?? [],
						feedback: feedbackRes.results ?? [],
						quiz_attempts: quizAttemptsRes.results ?? [],
					});
				}
			}

			if (path === "/api/admin/export/csv" || path === "/api/admin/export") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const batchId = url.searchParams.get("batch_id") || "all";
				let query = `
					SELECT u.name, u.roll, b.name AS batch_name, u.contact,
					       COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
					       COALESCE(COUNT(DISTINCT p.day_number), 0) AS days_logged,
					       COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed=1), 0) AS checklist_done
					FROM users u
					JOIN batches b ON b.id = u.batch_id
					LEFT JOIN prayer_logs p ON p.user_id = u.id
					WHERE u.role = 'student'`;
				const params: unknown[] = [];
				if (batchId !== "all") {
					query += " AND u.batch_id = ?";
					params.push(parseIntStrict(batchId, undefined, "batch_id"));
				}
				query +=
					" GROUP BY u.id ORDER BY CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC";
				const stmt = db.prepare(query);
				const res = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
				const rows = (res.results ?? []) as Array<Record<string, unknown>>;
				const lines: string[] = [
					[
						"Name",
						"Roll",
						"Batch",
						"Contact",
						"First Takbir Count (40 Days)",
						"Days Logged",
						"Checklist Items Completed (4 Months)",
					]
						.map((c) => csvEscapeCell(c, false))
						.join(","),
				];
				for (const r of rows) {
					lines.push(
						[
							csvEscapeCell(r.name, true),
							csvEscapeCell(r.roll, true),
							csvEscapeCell(r.batch_name, true),
							csvEscapeCell(r.contact, true),
							csvEscapeCell(r.takbir_count, false),
							csvEscapeCell(r.days_logged, false),
							csvEscapeCell(r.checklist_done, false),
						].join(","),
					);
				}
				const csvText = "\ufeff" + lines.join("\r\n") + "\r\n";
				return bytesResponse(200, "text/csv; charset=utf-8", csvText, {
					"Content-Disposition": 'attachment; filename="first-takbir-report.csv"',
				});
			}

			if (path === "/api/admin/backup") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				return await handleBackupDownload(db, url);
			}

			if (path === "/api/admin/quiz-attempts") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const rows = await db
					.prepare(
						`SELECT qa.*, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name,
						        q.title_bn, q.title_en
						 FROM quiz_attempts qa
						 JOIN users u ON u.id = qa.user_id
						 JOIN batches b ON b.id = u.batch_id
						 JOIN quizzes q ON q.id = qa.quiz_id
						 ORDER BY qa.id DESC
						 LIMIT 100`,
					)
					.all();
				return jsonResponse(200, { attempts: rows.results ?? [] });
			}

			return jsonResponse(404, { error: "Endpoint not found" });
		}

		// ================= POST ROUTES =================
		if (method === "POST") {
			if (path === "/api/admin/resources") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;

				const ctype = request.headers.get("Content-Type") || "";
				let titleBn = "";
				let titleEn = "";
				let resourceType = "pdf";
				let batchId: number | null = null;
				let contentText = "";
				let fileName = "";
				let fileBytes: Uint8Array | null = null;

				if (ctype.includes("multipart/form-data")) {
					const rawLen = request.headers.get("Content-Length");
					if (rawLen !== null && Number(rawLen) > MAX_BODY_BYTES) {
						throw new PayloadTooLargeError(`Request body exceeds limit of ${MAX_BODY_BYTES} bytes`);
					}
					const form = await request.formData();
					titleBn = asStr(form.get("title_bn"));
					titleEn = asStr(form.get("title_en")) || titleBn;
					resourceType = asStr(form.get("resource_type"), "pdf") || "pdf";
					const batchIdRaw = asStr(form.get("batch_id"));
					batchId =
						batchIdRaw && batchIdRaw !== "all"
							? parseIntStrict(batchIdRaw, undefined, "batch_id")
							: null;
					contentText = asStr(form.get("content_text"));
					const fileEntry = form.get("file");
					if (
						fileEntry &&
						typeof fileEntry === "object" &&
						"arrayBuffer" in fileEntry &&
						fileEntry.name
					) {
						const safe = sanitizeFilename(fileEntry.name);
						fileName = `${randomHex(4)}_${safe}`;
						const ab = await fileEntry.arrayBuffer();
						if (ab.byteLength > MAX_BODY_BYTES) {
							throw new PayloadTooLargeError(
								`Request body exceeds limit of ${MAX_BODY_BYTES} bytes`,
							);
						}
						fileBytes = new Uint8Array(ab);
					}
				} else {
					const data = await readJsonBody(request);
					titleBn = asStr(data.title_bn);
					titleEn = asStr(data.title_en) || titleBn;
					resourceType = asStr(data.resource_type, "hadith") || "hadith";
					const rawBid = data.batch_id;
					const batchIdRaw = rawBid === null || rawBid === undefined ? "" : asStr(rawBid);
					batchId =
						batchIdRaw && batchIdRaw !== "all"
							? parseIntStrict(batchIdRaw, undefined, "batch_id")
							: null;
					contentText = asStr(data.content_text);
					if (data.file_base64 && data.file_name) {
						const safe = sanitizeFilename(asStr(data.file_name));
						fileName = `${randomHex(4)}_${safe}`;
						fileBytes = base64ToBytes(asStr(data.file_base64));
					}
				}

				if (!titleBn) {
					return jsonResponse(400, {
						error: "Title is required",
						error_bn: "শিরোনাম দেওয়া আবশ্যক।",
					});
				}
				if (batchId !== null) {
					const batchExists = await db
						.prepare("SELECT id FROM batches WHERE id = ?")
						.bind(batchId)
						.first();
					if (!batchExists) {
						return jsonResponse(400, {
							error: "Invalid batch_id",
							error_bn: "সঠিক ব্যাচ নির্বাচন করুন।",
						});
					}
				}

				const now = nowBdIso();
				const filePath = fileName ? `d1://resources/${fileName}` : "";
				const insertRes = await db
					.prepare(
						`INSERT INTO resources (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, created_by, created_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					)
					.bind(
						titleBn,
						titleEn,
						resourceType,
						batchId,
						contentText,
						fileName,
						filePath,
						auth.user.id,
						now,
					)
					.run();
				const resourceId = insertRes.meta.last_row_id;

				if (fileBytes && fileBytes.byteLength > 0) {
					const b64 = bytesToBase64(fileBytes);
					const chunks = chunkString(b64, 500_000);
					await db.batch(
						chunks.map((chunk, idx) =>
							db
								.prepare(
									"INSERT INTO resource_file_chunks (resource_id, chunk_index, data_b64) VALUES (?, ?, ?)",
								)
								.bind(resourceId, idx, chunk),
						),
					);
				}

				return jsonResponse(201, { id: resourceId, message: "Resource published" });
			}

			const data = await readJsonBody(request);

			if (path === "/api/auth/send-otp") {
				const contact = normalizeContact(asStr(data.contact));
				const { valid, contactType } = isValidContact(contact);
				if (!valid) {
					return jsonResponse(400, {
						error: "Enter a valid Gmail/email or 10-15 digit mobile number.",
						error_bn: "সঠিক জিমেইল/ইমেইল অথবা মোবাইল নম্বর (যেমন 017xxxxxxxx) লিখুন।",
					});
				}
				const existing = await db
					.prepare("SELECT id FROM users WHERE contact = ?")
					.bind(contact)
					.first();
				if (existing) {
					return jsonResponse(409, {
						error: "Account already exists",
						error_bn: "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট তৈরি করা আছে।",
					});
				}
				const otpCode = randomOtp6();
				const now = nowBdIso();
				const expiresAt = addMinutesBdIso(10);
				await db
					.prepare(
						`INSERT INTO otp_verifications (contact, contact_type, otp_code, verified, expires_at, created_at)
						 VALUES (?, ?, ?, 0, ?, ?)`,
					)
					.bind(contact, contactType, otpCode, expiresAt, now)
					.run();

				let sentReal = false;
				if (contactType === "gmail") {
					sentReal = await trySendEmailOtp(env, contact, otpCode);
				}
				const payload: Record<string, unknown> = {
					ok: true,
					contact,
					contact_type: contactType,
					delivery_mode: sentReal ? "smtp" : "local_demo",
					message_bn: sentReal
						? "আপনার জিমেইলে ভেরিফিকেশন কোড পাঠানো হয়েছে।"
						: `লোকাল টেস্ট মোড: ভেরিফিকেশন কোড হলো ${otpCode}`,
					message_en: sentReal
						? "Verification code sent to your email."
						: `Local verification mode: Your OTP code is ${otpCode}`,
				};
				if (!sentReal) {
					payload.demo_otp = otpCode;
				}
				return jsonResponse(200, payload);
			}

			if (path === "/api/auth/forgot-password/send-otp") {
				const contact = normalizeContact(asStr(data.contact));
				const { valid, contactType } = isValidContact(contact);
				if (!valid) {
					return jsonResponse(400, {
						error: "Enter a valid Gmail/email or 10-15 digit mobile number.",
						error_bn: "সঠিক জিমেইল/ইমেইল অথবা মোবাইল নম্বর (যেমন 017xxxxxxxx) লিখুন।",
					});
				}
				const existing = await db
					.prepare("SELECT id FROM users WHERE contact = ?")
					.bind(contact)
					.first();
				if (!existing) {
					return jsonResponse(404, {
						error: "No account found with this email or mobile number",
						error_bn: "এই জিমেইল বা মোবাইল নম্বর দিয়ে কোনো নিবন্ধিত অ্যাকাউন্ট পাওয়া যায়নি।",
					});
				}
				const otpCode = randomOtp6();
				const now = nowBdIso();
				const expiresAt = addMinutesBdIso(10);
				await db
					.prepare(
						`INSERT INTO otp_verifications (contact, contact_type, otp_code, verified, expires_at, created_at)
						 VALUES (?, ?, ?, 0, ?, ?)`,
					)
					.bind(contact, contactType, otpCode, expiresAt, now)
					.run();

				let sentReal = false;
				if (contactType === "gmail") {
					sentReal = await trySendEmailOtp(env, contact, otpCode);
				}
				const payload: Record<string, unknown> = {
					ok: true,
					contact,
					contact_type: contactType,
					delivery_mode: sentReal ? "smtp" : "local_demo",
					message_bn: sentReal
						? "আপনার জিমেইলে পাসওয়ার্ড রিসেট কোড পাঠানো হয়েছে।"
						: `রিসেট OTP কোড হলো ${otpCode}`,
					message_en: sentReal
						? "Password reset code sent to your email."
						: `Reset OTP code: ${otpCode}`,
				};
				if (!sentReal) {
					payload.demo_otp = otpCode;
				}
				return jsonResponse(200, payload);
			}

			if (path === "/api/auth/forgot-password/reset") {
				const contact = normalizeContact(asStr(data.contact));
				const otpCode = asStr(data.otp_code);
				const newPassword = asStr(data.new_password);
				if (!contact || !otpCode || newPassword.length < 4) {
					return jsonResponse(400, {
						error: "Contact, OTP code, and a new password (min 4 chars) are required",
						error_bn:
							"মোবাইল/জিমেইল, ৬-সংখ্যার OTP এবং নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) দেওয়া আবশ্যক।",
					});
				}
				const userRow = await db
					.prepare("SELECT id FROM users WHERE contact = ?")
					.bind(contact)
					.first<{ id: number }>();
				if (!userRow) {
					return jsonResponse(404, {
						error: "Account not found",
						error_bn: "এই নম্বর/জিমেইলে কোনো অ্যাকাউন্ট পাওয়া যায়নি।",
					});
				}
				const otpRow = await db
					.prepare(
						`SELECT * FROM otp_verifications
						 WHERE contact = ? AND verified = 0
						 ORDER BY id DESC LIMIT 1`,
					)
					.bind(contact)
					.first<{ id: number; otp_code: string; expires_at: string }>();
				if (!otpRow || otpRow.otp_code !== otpCode || otpRow.expires_at < nowBdIso()) {
					return jsonResponse(400, {
						error: "Invalid or expired verification code",
						error_bn: "ভেরিফিকেশন কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।",
					});
				}
				const pwHash = await hashPassword(newPassword);
				await db.batch([
					db.prepare("UPDATE otp_verifications SET verified = 1 WHERE id = ?").bind(otpRow.id),
					db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(pwHash, userRow.id),
					db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userRow.id),
				]);
				return jsonResponse(200, {
					ok: true,
					message_bn: "পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে! এখন নতুন পাসওয়ার্ড দিয়ে প্রবেশ করুন।",
					message_en: "Password updated successfully! Sign in with your new password.",
				});
			}

			if (path === "/api/auth/register") {
				const name = asStr(data.name);
				const roll = asStr(data.roll);
				const batchIdRaw = data.batch_id;
				const contact = normalizeContact(asStr(data.contact));
				const password = asStr(data.password);
				const otpCode = asStr(data.otp_code);
				if (!name || !roll || batchIdRaw === undefined || batchIdRaw === null || batchIdRaw === "" || !contact || !password || !otpCode) {
					return jsonResponse(400, {
						error: "All fields including verification code are required",
						error_bn:
							"নাম, রোল, ব্যাচ, জিমেইল/মোবাইল, পাসওয়ার্ড এবং ভেরিফিকেশন কোড দেওয়া আবশ্যক।",
					});
				}
				const batchId = parseIntStrict(batchIdRaw, undefined, "batch_id");
				const { valid, contactType } = isValidContact(contact);
				if (!valid) {
					return jsonResponse(400, {
						error: "Invalid email or mobile number",
						error_bn: "সঠিক ইমেইল অথবা মোবাইল নম্বর দিন।",
					});
				}
				const existing = await db
					.prepare("SELECT id FROM users WHERE contact = ?")
					.bind(contact)
					.first();
				if (existing) {
					return jsonResponse(409, {
						error: "Account already exists",
						error_bn: "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট তৈরি করা আছে।",
					});
				}
				const otpRow = await db
					.prepare(
						`SELECT * FROM otp_verifications
						 WHERE contact = ? AND verified = 0
						 ORDER BY id DESC LIMIT 1`,
					)
					.bind(contact)
					.first<{ id: number; otp_code: string; expires_at: string }>();
				if (!otpRow || otpRow.otp_code !== otpCode || otpRow.expires_at < nowBdIso()) {
					return jsonResponse(400, {
						error: "Invalid or expired verification code",
						error_bn: "ভেরিফিকেশন কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।",
					});
				}
				const batch = await db
					.prepare("SELECT id, name, require_approval FROM batches WHERE id = ?")
					.bind(batchId)
					.first<{ id: number; name: string; require_approval?: number }>();
				if (!batch) {
					return jsonResponse(400, {
						error: "Invalid batch",
						error_bn: "সঠিক ব্যাচ নির্বাচন করুন।",
					});
				}

				const now = nowBdIso();
				const today = todayBdStr();
				const defaultTimes = JSON.stringify({
					fajr: "05:15",
					dhuhr: "13:15",
					asr: "16:15",
					maghrib: "17:25",
					isha: "19:30",
				});
				const pwHash = await hashPassword(password);
				const reqApproval = Number(batch.require_approval ?? 1) !== 0;
				const approvalStatus = reqApproval ? "pending" : "approved";
				await db
					.prepare("UPDATE otp_verifications SET verified = 1 WHERE id = ?")
					.bind(otpRow.id)
					.run();
				const userInsert = await db
					.prepare(
						`INSERT INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, approval_status, start_date, prayer_times_json, created_at)
						 VALUES (?, ?, ?, ?, ?, ?, 'student', 1, ?, ?, ?, ?)`,
					)
					.bind(
						name,
						roll,
						batchId,
						contact,
						contactType,
						pwHash,
						approvalStatus,
						today,
						defaultTimes,
						now,
					)
					.run();
				const userId = userInsert.meta.last_row_id;
				const userRow = await db
					.prepare(
						"SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.id = ?",
					)
					.bind(userId)
					.first<DbUser>();
				if (reqApproval) {
					return jsonResponse(201, {
						ok: true,
						pending: true,
						message_bn: "রেজিস্ট্রেশন সফল! অ্যাডমিনের অনুমোদনের পর আপনি লগইন করতে পারবেন।",
						message_en: "Registered! Your account is awaiting Admin approval before login.",
						user: userRow ? sanitizeUser(userRow) : null,
					});
				}
				const token = randomHex(32);
				await db
					.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)")
					.bind(token, userId, now)
					.run();
				return jsonResponse(201, {
					token,
					user: userRow ? sanitizeUser(userRow) : null,
				});
			}

			if (path === "/api/auth/login") {
				const contact = normalizeContact(asStr(data.contact));
				const password = asStr(data.password);
				const userRow = await db
					.prepare(
						"SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.contact = ?",
					)
					.bind(contact)
					.first<DbUser>();
				if (!userRow || !(await verifyPassword(password, userRow.password_hash || ""))) {
					return jsonResponse(401, {
						error: "Invalid credentials",
						error_bn: "জিমেইল/মোবাইল অথবা পাসওয়ার্ড সঠিক নয়।",
					});
				}
				const appStatus = userRow.approval_status || "approved";
				if (appStatus === "pending") {
					return jsonResponse(403, {
						error: "Account pending admin approval",
						error_bn: "আপনার অ্যাকাউন্টটি অ্যাডমিনের অনুমোদনের অপেক্ষায় রয়েছে।",
					});
				}
				if (appStatus === "rejected") {
					return jsonResponse(403, {
						error: "Account registration was rejected",
						error_bn: "আপনার নিবন্ধন আবেদনটি অনুমোদিত হয়নি।",
					});
				}
				const token = randomHex(32);
				await db
					.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)")
					.bind(token, userRow.id, nowBdIso())
					.run();
				return jsonResponse(200, {
					token,
					user: sanitizeUser(userRow),
				});
			}

			if (path === "/api/auth/logout") {
				const authHeader = request.headers.get("Authorization") || "";
				if (authHeader.startsWith("Bearer ")) {
					const token = authHeader.slice(7).trim();
					if (token) {
						await db.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
					}
				}
				return jsonResponse(200, { ok: true });
			}

			if (path === "/api/profile") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const name = asStr(data.name) || auth.user.name;
				const roll = asStr(data.roll) || auth.user.roll;
				if (!name || name.length > 80) {
					return jsonResponse(400, {
						error: "Valid name (1-80 chars) required",
						error_bn: "সঠিক নাম (১-৮০ অক্ষর) লিখুন।",
					});
				}
				if (!roll || roll.length > 40) {
					return jsonResponse(400, {
						error: "Valid roll/ID (1-40 chars) required",
						error_bn: "সঠিক রোল/আইডি (১-৪০ অক্ষর) লিখুন।",
					});
				}
				let avatarUrl = auth.user.avatar_url || "";
				if ("avatar_url" in data) {
					const rawVal = data.avatar_url ?? "";
					if (typeof rawVal !== "string") {
						return jsonResponse(400, { error: "Invalid avatar_url" });
					}
					const trimmed = rawVal.trim();
					if (trimmed) {
						const validPrefix =
							trimmed.startsWith("data:image/png;base64,") ||
							trimmed.startsWith("data:image/jpeg;base64,") ||
							trimmed.startsWith("data:image/jpg;base64,") ||
							trimmed.startsWith("data:image/webp;base64,");
						if (!validPrefix || trimmed.length > 350_000) {
							return jsonResponse(400, {
								error: "Profile image must be PNG/JPG/WebP under ~250KB",
								error_bn: "ছবি PNG/JPG/WebP হতে হবে এবং আকার ২৫০ KB-এর নিচে হতে হবে।",
							});
						}
					}
					avatarUrl = trimmed;
				}
				await db
					.prepare("UPDATE users SET name = ?, roll = ?, avatar_url = ? WHERE id = ?")
					.bind(name, roll, avatarUrl, auth.user.id)
					.run();
				const updated = await db
					.prepare(
						"SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.id = ?",
					)
					.bind(auth.user.id)
					.first<DbUser>();
				return jsonResponse(200, {
					ok: true,
					user: updated ? sanitizeUser(updated) : sanitizeUser(auth.user),
				});
			}

			if (path === "/api/profile/password") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const currentPw = asStr(data.current_password);
				const newPw = asStr(data.new_password);
				if (!currentPw || newPw.length < 4) {
					return jsonResponse(400, {
						error: "Current password and new password (min 4 chars) required",
						error_bn: "বর্তমান পাসওয়ার্ড ও নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) লিখুন।",
					});
				}
				if (!(await verifyPassword(currentPw, auth.user.password_hash || ""))) {
					return jsonResponse(400, {
						error: "Current password is incorrect",
						error_bn: "বর্তমান পাসওয়ার্ড সঠিক নয়।",
					});
				}
				const pwHash = await hashPassword(newPw);
				await db
					.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
					.bind(pwHash, auth.user.id)
					.run();
				return jsonResponse(200, { ok: true });
			}

			if (path === "/api/attendance/check-in") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const code = asStr(data.access_code).toUpperCase();
				const today = todayBdStr();
				const now = nowBdIso();
				const clientIp = getClientIp(request);
				const [sess, policy] = await Promise.all([
					getActiveClassSession(db, today, auth.user.batch_id, now),
					resolveAttendancePolicy(db, auth.user.batch_id),
				]);
				const check = await verifyAttendanceRestrictions({
					db,
					user: auth.user,
					policy,
					sess,
					code,
					action: "check-in",
					data,
					clientIp,
					today,
				});
				if (check.error) return check.error;
				const verifiedCode = sess ? code : (code || "AUTO");
				const ua = (request.headers.get("User-Agent") || "").slice(0, 180);
				await db
					.prepare(
						`INSERT INTO class_attendance (user_id, batch_id, session_date, check_in_at, verified_code, ip_address, user_agent, device_id, check_in_lat, check_in_lng, check_in_distance_m)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT(user_id, session_date) DO UPDATE SET
						     verified_code = excluded.verified_code,
						     ip_address = excluded.ip_address,
						     device_id = CASE WHEN excluded.device_id != '' THEN excluded.device_id ELSE class_attendance.device_id END,
						     check_in_lat = COALESCE(excluded.check_in_lat, class_attendance.check_in_lat),
						     check_in_lng = COALESCE(excluded.check_in_lng, class_attendance.check_in_lng),
						     check_in_distance_m = COALESCE(excluded.check_in_distance_m, class_attendance.check_in_distance_m)`,
					)
					.bind(
						auth.user.id,
						auth.user.batch_id,
						today,
						now,
						verifiedCode,
						clientIp,
						ua,
						check.deviceId,
						check.lat,
						check.lng,
						check.distanceM,
					)
					.run();
				if (policy.require_device_lock === 1 && policy.require_active_session === 1 && check.deviceId && !auth.user.bound_device_id) {
					await db
						.prepare("UPDATE users SET bound_device_id = ? WHERE id = ?")
						.bind(check.deviceId, auth.user.id)
						.run();
				}
				const att = await db
					.prepare("SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?")
					.bind(auth.user.id, today)
					.first();
				return jsonResponse(200, { ok: true, attendance: att });
			}

			if (path === "/api/attendance/check-out") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const code = asStr(data.access_code).toUpperCase();
				const today = todayBdStr();
				const now = nowBdIso();
				const clientIp = getClientIp(request);
				const att = await db
					.prepare("SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?")
					.bind(auth.user.id, today)
					.first<{ id: number; device_id?: string; verified_code: string }>();
				if (!att) {
					return jsonResponse(400, {
						error: "Check-in required first",
						error_bn: "আগে ক্লাসে প্রবেশ (Check-In) রেকর্ড করুন।",
					});
				}
				const [sess, policy] = await Promise.all([
					getActiveClassSession(db, today, auth.user.batch_id, now),
					resolveAttendancePolicy(db, auth.user.batch_id),
				]);
				const check = await verifyAttendanceRestrictions({
					db,
					user: auth.user,
					policy,
					sess,
					code,
					action: "check-out",
					data,
					clientIp,
					today,
					existingAtt: att,
				});
				if (check.error) return check.error;
				await db
					.prepare(
						`UPDATE class_attendance
						 SET check_out_at = ?, verified_code = ?, check_out_lat = COALESCE(?, check_out_lat),
						     check_out_lng = COALESCE(?, check_out_lng), check_out_distance_m = COALESCE(?, check_out_distance_m)
						 WHERE id = ?`,
					)
					.bind(
						now,
						`${att.verified_code}->${code || att.verified_code}`,
						check.lat,
						check.lng,
						check.distanceM,
						att.id,
					)
					.run();
				const updated = await db
					.prepare("SELECT * FROM class_attendance WHERE id = ?")
					.bind(att.id)
					.first();
				return jsonResponse(200, { ok: true, attendance: updated });
			}

			if (path === "/api/admin/attendance/session") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const rawBid = data.batch_id;
				const batchRaw = rawBid === null || rawBid === undefined ? "" : asStr(rawBid);
				const batchId =
					batchRaw && batchRaw !== "all" ? parseIntStrict(batchRaw, undefined, "batch_id") : null;
				const sessionDate = asStr(data.session_date) || todayBdStr();
				const mode = asStr(data.mode).toLowerCase();
				if (batchId === null) {
					await db
						.prepare("UPDATE class_sessions SET is_active = 0 WHERE session_date = ?")
						.bind(sessionDate)
						.run();
				} else {
					await db
						.prepare("UPDATE class_sessions SET is_active = 0 WHERE session_date = ? AND batch_id = ?")
						.bind(sessionDate, batchId)
						.run();
				}
				const policyBatchId = batchId ?? 0;
				if (mode === "auto") {
					await db
						.prepare(
							`INSERT INTO attendance_policies (batch_id, require_active_session, updated_by, updated_at)
							 VALUES (?, 0, ?, ?)
							 ON CONFLICT(batch_id) DO UPDATE SET require_active_session = 0, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
						)
						.bind(policyBatchId, auth.user.id, nowBdIso())
						.run();
					return jsonResponse(200, { ok: true, mode: "auto", batch_id: batchId, session_date: sessionDate });
				}
				if (mode === "close" || mode === "closed") {
					await db
						.prepare(
							`INSERT INTO attendance_policies (batch_id, require_active_session, updated_by, updated_at)
							 VALUES (?, 1, ?, ?)
							 ON CONFLICT(batch_id) DO UPDATE SET require_active_session = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
						)
						.bind(policyBatchId, auth.user.id, nowBdIso())
						.run();
					return jsonResponse(200, { ok: true, mode: "closed", batch_id: batchId, session_date: sessionDate });
				}
				const durationMinutes =
					data.duration_minutes !== undefined && data.duration_minutes !== null && asStr(data.duration_minutes) !== ""
						? Math.max(0, Math.min(720, parseIntStrict(data.duration_minutes, 0, "duration_minutes")))
						: 0;
				const expiresAt = durationMinutes > 0 ? addMinutesBdIso(durationMinutes) : "";
				const accessCode = asStr(data.access_code).toUpperCase() || randomOtp6().slice(0, 4);
				const now = nowBdIso();
				const ins = await db
					.prepare(
						"INSERT INTO class_sessions (batch_id, session_date, access_code, is_active, expires_at, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
					)
					.bind(batchId, sessionDate, accessCode, expiresAt, auth.user.id, now)
					.run();
				return jsonResponse(201, {
					id: ins.meta.last_row_id,
					batch_id: batchId,
					session_date: sessionDate,
					access_code: accessCode,
					expires_at: expiresAt,
				});
			}

			if (path === "/api/admin/attendance/policy") {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const rawBid = data.batch_id;
				const batchRaw = rawBid === null || rawBid === undefined ? "" : asStr(rawBid);
				const policyBatchId =
					batchRaw && batchRaw !== "all" && batchRaw !== "0"
						? parseIntStrict(batchRaw, undefined, "batch_id")
						: 0;
				const requireActive = data.require_active_session ? 1 : 0;
				const requireDevice = data.require_device_lock === false || data.require_device_lock === 0 ? 0 : 1;
				const rawLat = data.center_lat;
				const rawLng = data.center_lng;
				let centerLat: number | null = null;
				let centerLng: number | null = null;
				if (rawLat !== undefined && rawLat !== null && asStr(rawLat) !== "" && rawLng !== undefined && rawLng !== null && asStr(rawLng) !== "") {
					const latN = Number(rawLat);
					const lngN = Number(rawLng);
					if (!Number.isFinite(latN) || !Number.isFinite(lngN) || latN < -90 || latN > 90 || lngN < -180 || lngN > 180) {
						return jsonResponse(400, {
							error: "Invalid GPS coordinates",
							error_bn: "সঠিক GPS Latitude এবং Longitude দিন।",
						});
					}
					centerLat = latN;
					centerLng = lngN;
				}
				const radiusM =
					data.radius_m !== undefined && data.radius_m !== null && asStr(data.radius_m) !== ""
						? Math.max(20, Math.min(5000, parseIntStrict(data.radius_m, 150, "radius_m")))
						: 150;
				const allowedIp = asStr(data.allowed_ip).slice(0, 250);
				const now = nowBdIso();
				await db
					.prepare(
						`INSERT INTO attendance_policies (batch_id, require_active_session, require_device_lock, center_lat, center_lng, radius_m, allowed_ip, updated_by, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT(batch_id) DO UPDATE SET
						     require_active_session = excluded.require_active_session,
						     require_device_lock = excluded.require_device_lock,
						     center_lat = excluded.center_lat,
						     center_lng = excluded.center_lng,
						     radius_m = excluded.radius_m,
						     allowed_ip = excluded.allowed_ip,
						     updated_by = excluded.updated_by,
						     updated_at = excluded.updated_at`,
					)
					.bind(policyBatchId, requireActive, requireDevice, centerLat, centerLng, radiusM, allowedIp, auth.user.id, now)
					.run();
				const saved = await resolveAttendancePolicy(db, policyBatchId);
				return jsonResponse(200, { ok: true, policy: saved });
			}

			if (path.startsWith("/api/admin/batches/") && path.endsWith("/settings")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const bid = parseIntStrict(parts[3], undefined, "batch_id");
				const reqApp = data.require_approval ? 1 : 0;
				const upd = await db
					.prepare("UPDATE batches SET require_approval = ? WHERE id = ?")
					.bind(reqApp, bid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Batch not found" });
				}
				return jsonResponse(200, { ok: true, require_approval: reqApp });
			}

			if (path.startsWith("/api/admin/students/") && path.endsWith("/approval")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const sid = parseIntStrict(parts[3], undefined, "student_id");
				const status = asStr(data.status);
				if (!["approved", "rejected", "pending"].includes(status)) {
					return jsonResponse(400, { error: "Invalid status" });
				}
				const upd = await db
					.prepare("UPDATE users SET approval_status = ? WHERE id = ? AND role = 'student'")
					.bind(status, sid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Student not found" });
				}
				if (status !== "approved") {
					await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(sid).run();
				}
				return jsonResponse(200, { ok: true, approval_status: status });
			}

			if (path === "/api/settings/prayer-times") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const times = data.prayer_times ?? {};
				if (!times || typeof times !== "object" || Array.isArray(times)) {
					return jsonResponse(400, { error: "prayer_times must be an object" });
				}
				await db
					.prepare("UPDATE users SET prayer_times_json = ? WHERE id = ?")
					.bind(JSON.stringify(times), auth.user.id)
					.run();
				return jsonResponse(200, { prayer_times: times });
			}

			if (path === "/api/prayers/log") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const dayNumber = parseIntStrict(data.day_number ?? 1, 1, "day_number");
				if (dayNumber < 1 || dayNumber > 40) {
					return jsonResponse(400, { error: "day_number must be 1..40" });
				}
				const waqt = asStr(data.waqt);
				if (!VALID_WAQTS.has(waqt)) {
					return jsonResponse(400, { error: "Invalid waqt" });
				}
				const existingPrayer = await db
					.prepare("SELECT id FROM prayer_logs WHERE user_id = ? AND day_number = ? AND waqt = ?")
					.bind(auth.user.id, dayNumber, waqt)
					.first();
				if (existingPrayer) {
					return jsonResponse(403, {
						error: "Already submitted and locked. Only Admin can edit via student override.",
						error_bn:
							"এই ওয়াক্তের সালাত একবার সংরক্ষণ ও লক হয়ে গেছে। শুধুমাত্র অ্যাডমিন এটি পরিবর্তন করতে পারবেন।",
					});
				}
				const prayedStatus = asStr(data.prayed_status);
				if (!VALID_PRAYER_STATUSES.has(prayedStatus)) {
					return jsonResponse(400, {
						error: "Invalid prayed_status",
						error_bn: "সালাতের সঠিক অবস্থা নির্বাচন করুন।",
					});
				}
				const logDate = asStr(data.log_date) || todayBdStr();
				const gotFirstTakbir = prayedStatus === "jamaah_takbir" ? 1 : 0;
				const prayedTime = asStr(data.prayed_time);
				const duaAfter = data.dua_after ? 1 : 0;
				const kalimaTasbih = data.kalima_tasbih ? 1 : 0;
				const description = asStr(data.description);
				const now = nowBdIso();

				try {
					await db
						.prepare(
							`INSERT INTO prayer_logs (user_id, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, locked, updated_at)
							 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
						)
						.bind(
							auth.user.id,
							dayNumber,
							logDate,
							waqt,
							prayedStatus,
							gotFirstTakbir,
							prayedTime,
							duaAfter,
							kalimaTasbih,
							description,
							now,
						)
						.run();
				} catch (err) {
					if (isConstraintError(err)) {
						return jsonResponse(403, {
							error: "Already submitted and locked. Only Admin can edit via student override.",
							error_bn:
								"এই ওয়াক্তের সালাত একবার সংরক্ষণ ও লক হয়ে গেছে। শুধুমাত্র অ্যাডমিন এটি পরিবর্তন করতে পারবেন।",
						});
					}
					throw err;
				}
				return jsonResponse(200, {
					ok: true,
					locked: true,
					got_first_takbir: gotFirstTakbir,
					updated_at: now,
				});
			}

			if (path === "/api/checklist/log") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const monthNumber = parseIntStrict(data.month_number ?? 1, 1, "month_number");
				const dayOfMonth = parseIntStrict(data.day_of_month ?? 1, 1, "day_of_month");
				const itemId = parseIntStrict(data.item_id ?? 1, 1, "item_id");
				if (monthNumber < 1 || monthNumber > 4 || dayOfMonth < 1 || dayOfMonth > 30) {
					return jsonResponse(400, {
						error: "month_number 1..4 and day_of_month 1..30 required",
					});
				}
				const validItem = await db
					.prepare("SELECT id FROM checklist_items WHERE id = ?")
					.bind(itemId)
					.first();
				if (!validItem) {
					return jsonResponse(400, { error: "Invalid checklist item_id" });
				}
				const logDate = asStr(data.log_date) || todayBdStr();
				const completed = data.completed ? 1 : 0;
				let countValue = parseIntStrict(data.count_value ?? 0, 0, "count_value");
				if (countValue < 0) countValue = 0;
				const description = asStr(data.description);
				const now = nowBdIso();

				await db
					.prepare(
						`INSERT INTO checklist_logs (user_id, month_number, day_of_month, log_date, item_id, completed, count_value, description, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT(user_id, month_number, day_of_month, item_id) DO UPDATE SET
						     log_date = excluded.log_date,
						     completed = excluded.completed,
						     count_value = excluded.count_value,
						     description = excluded.description,
						     updated_at = excluded.updated_at`,
					)
					.bind(
						auth.user.id,
						monthNumber,
						dayOfMonth,
						logDate,
						itemId,
						completed,
						countValue,
						description,
						now,
					)
					.run();
				return jsonResponse(200, { ok: true, updated_at: now });
			}

			if (path === "/api/extras/log") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const logDate = asStr(data.log_date) || todayBdStr();
				const fastingType = asStr(data.fasting_type, "none") || "none";
				const fastingNote = asStr(data.fasting_note);
				const quranPages = Math.max(
					0,
					parseIntStrict(data.quran_pages ?? 0, 0, "quran_pages"),
				);
				const journalNote = asStr(data.journal_note);
				const jumuahKahf = data.jumuah_kahf ? 1 : 0;
				const jumuahDurood = data.jumuah_durood ? 1 : 0;
				const jumuahEarly = data.jumuah_early ? 1 : 0;
				const sunnah12Json = JSON.stringify(data.sunnah_12 ?? {});
				const sadaqahDone = data.sadaqah_done ? 1 : 0;
				const sadaqahNote = asStr(data.sadaqah_note);
				const now = nowBdIso();

				await db
					.prepare(
						`INSERT INTO daily_extras (user_id, log_date, fasting_type, fasting_note, quran_pages, journal_note, jumuah_kahf, jumuah_durood, jumuah_early, sunnah_12_json, sadaqah_done, sadaqah_note, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT(user_id, log_date) DO UPDATE SET
						     fasting_type = excluded.fasting_type,
						     fasting_note = excluded.fasting_note,
						     quran_pages = excluded.quran_pages,
						     journal_note = excluded.journal_note,
						     jumuah_kahf = excluded.jumuah_kahf,
						     jumuah_durood = excluded.jumuah_durood,
						     jumuah_early = excluded.jumuah_early,
						     sunnah_12_json = excluded.sunnah_12_json,
						     sadaqah_done = excluded.sadaqah_done,
						     sadaqah_note = excluded.sadaqah_note,
						     updated_at = excluded.updated_at`,
					)
					.bind(
						auth.user.id,
						logDate,
						fastingType,
						fastingNote,
						quranPages,
						journalNote,
						jumuahKahf,
						jumuahDurood,
						jumuahEarly,
						sunnah12Json,
						sadaqahDone,
						sadaqahNote,
						now,
					)
					.run();
				return jsonResponse(200, { ok: true, updated_at: now });
			}

			if (path.startsWith("/api/quizzes/") && path.endsWith("/submit")) {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length !== 4) {
					return jsonResponse(404, { error: "Endpoint not found" });
				}
				const quizId = parseIntStrict(parts[2], undefined, "quiz_id");
				const quiz = await db
					.prepare(
						`SELECT q.*, r.batch_id
						 FROM quizzes q
						 JOIN resources r ON r.id = q.resource_id
						 WHERE q.id = ?`,
					)
					.bind(quizId)
					.first<{ id: number; batch_id: number | null }>();
				if (!quiz) {
					return jsonResponse(404, { error: "Quiz not found" });
				}
				if (
					auth.user.role === "student" &&
					quiz.batch_id !== null &&
					quiz.batch_id !== auth.user.batch_id
				) {
					return jsonResponse(403, {
						error: "Access denied for this batch quiz",
						error_bn: "এই কুইজটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।",
					});
				}
				const answers = data.answers ?? {};
				if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
					return jsonResponse(400, { error: "answers must be an object" });
				}
				const answersObj = answers as Record<string, unknown>;
				const qsRes = await db
					.prepare("SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY id ASC")
					.bind(quizId)
					.all<{
						id: number;
						question_bn: string;
						question_en: string;
						options_json: string;
						correct_index: number;
						explanation_bn: string;
						explanation_en: string;
					}>();
				const qsRows = qsRes.results ?? [];
				if (qsRows.length === 0) {
					return jsonResponse(404, { error: "Quiz questions not found" });
				}

				let score = 0;
				const review: Array<Record<string, unknown>> = [];
				for (const q of qsRows) {
					const chosenRaw = answersObj[String(q.id)];
					const chosen =
						chosenRaw !== undefined && chosenRaw !== null
							? parseIntStrict(chosenRaw, undefined, "answer")
							: null;
					const isCorrect = chosen !== null && chosen === q.correct_index;
					if (isCorrect) score += 1;
					review.push({
						question_id: q.id,
						question_bn: q.question_bn,
						question_en: q.question_en,
						options: JSON.parse(q.options_json),
						chosen_index: chosen,
						correct_index: q.correct_index,
						is_correct: isCorrect,
						explanation_bn: q.explanation_bn,
						explanation_en: q.explanation_en,
					});
				}

				const now = nowBdIso();
				await db
					.prepare(
						`INSERT INTO quiz_attempts (quiz_id, user_id, score, total_questions, answers_json, created_at)
						 VALUES (?, ?, ?, ?, ?, ?)`,
					)
					.bind(quizId, auth.user.id, score, qsRows.length, JSON.stringify(answersObj), now)
					.run();
				return jsonResponse(200, {
					score,
					total_questions: qsRows.length,
					percentage: Math.round((score / qsRows.length) * 1000) / 10,
					review,
				});
			}

			if (path === "/api/qa") {
				const auth = await requireUser(request, url, db);
				if ("error" in auth) return auth.error;
				const title = asStr(data.title);
				const questionText = asStr(data.question_text);
				if (!title || !questionText) {
					return jsonResponse(400, {
						error: "Title and question required",
						error_bn: "প্রশ্নের বিষয় এবং বিস্তারিত লিখুন।",
					});
				}
				const ins = await db
					.prepare(
						"INSERT INTO qa_questions (user_id, batch_id, title, question_text, created_at) VALUES (?, ?, ?, ?, ?)",
					)
					.bind(auth.user.id, auth.user.batch_id, title, questionText, nowBdIso())
					.run();
				return jsonResponse(201, { id: ins.meta.last_row_id });
			}

			if (path.startsWith("/api/qa/") && path.endsWith("/answer")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const qid = parseIntStrict(parts[2], undefined, "qa_id");
				const answerText = asStr(data.answer_text);
				const scholarVerified = data.scholar_verified ? 1 : 0;
				if (!answerText) {
					return jsonResponse(400, { error: "Answer text required" });
				}
				const upd = await db
					.prepare(
						`UPDATE qa_questions
						 SET answer_text = ?, answered_by = ?, scholar_verified = ?, answered_at = ?
						 WHERE id = ?`,
					)
					.bind(answerText, auth.user.name, scholarVerified, nowBdIso(), qid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Question not found" });
				}
				return jsonResponse(200, { ok: true });
			}

			// ================= ADMIN POST ROUTES =================
			if (path === "/api/admin/backup") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				return await handleBackupDownload(db, url);
			}

			if (path === "/api/admin/optimize") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				// Clean up expired OTPs and run PRAGMA optimize if supported
				await db
					.prepare("DELETE FROM otp_verifications WHERE expires_at < ?")
					.bind(nowBdIso())
					.run();
				try {
					await db.prepare("PRAGMA optimize").run();
				} catch {
					// Managed D1 may ignore or disallow PRAGMA optimize; safe to continue
				}
				return jsonResponse(200, { ok: true, message: "Database optimized" });
			}

			if (path === "/api/admin/batches") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const name = asStr(data.name);
				const description = asStr(data.description);
				const startDate = asStr(data.start_date) || todayBdStr();
				if (!name) {
					return jsonResponse(400, { error: "Batch name required" });
				}
				try {
					const ins = await db
						.prepare(
							"INSERT INTO batches (name, description, start_date, created_at) VALUES (?, ?, ?, ?)",
						)
						.bind(name, description, startDate, nowBdIso())
						.run();
					return jsonResponse(201, { id: ins.meta.last_row_id, name });
				} catch (err) {
					if (isConstraintError(err)) {
						return jsonResponse(409, { error: "Batch name already exists" });
					}
					throw err;
				}
			}

			if (path === "/api/admin/feedback") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const studentId = parseIntStrict(data.student_id ?? 0, 0, "student_id");
				const message = asStr(data.message);
				const contextType = asStr(data.context_type, "general") || "general";
				const contextRef = asStr(data.context_ref);
				if (!studentId || !message) {
					return jsonResponse(400, { error: "student_id and message required" });
				}
				const studentRow = await db
					.prepare("SELECT id FROM users WHERE id = ?")
					.bind(studentId)
					.first();
				if (!studentRow) {
					return jsonResponse(404, { error: "Student not found" });
				}
				const ins = await db
					.prepare(
						`INSERT INTO admin_feedback (student_id, admin_id, context_type, context_ref, message, created_at)
						 VALUES (?, ?, ?, ?, ?, ?)`,
					)
					.bind(studentId, auth.user.id, contextType, contextRef, message, nowBdIso())
					.run();
				return jsonResponse(201, { id: ins.meta.last_row_id });
			}

			if (path === "/api/admin/notices") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const rawBid = data.batch_id;
				const batchRaw = rawBid === null || rawBid === undefined ? "" : asStr(rawBid);
				const batchId =
					batchRaw && batchRaw !== "all"
						? parseIntStrict(batchRaw, undefined, "batch_id")
						: null;
				if (batchId !== null) {
					const batchRow = await db
						.prepare("SELECT id FROM batches WHERE id = ?")
						.bind(batchId)
						.first();
					if (!batchRow) {
						return jsonResponse(400, { error: "Invalid batch_id" });
					}
				}
				const titleBn = asStr(data.title_bn);
				const titleEn = asStr(data.title_en) || titleBn;
				const bodyBn = asStr(data.body_bn);
				const bodyEn = asStr(data.body_en) || bodyBn;
				if (!titleBn || !bodyBn) {
					return jsonResponse(400, { error: "Notice title and body required" });
				}
				const ins = await db
					.prepare(
						`INSERT INTO notices (batch_id, title_bn, title_en, body_bn, body_en, created_at)
						 VALUES (?, ?, ?, ?, ?, ?)`,
					)
					.bind(batchId, titleBn, titleEn, bodyBn, bodyEn, nowBdIso())
					.run();
				return jsonResponse(201, { id: ins.meta.last_row_id });
			}

			if (path === "/api/admin/syllabus") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const division = asStr(data.division || "general").toLowerCase();
				if (division !== "general" && division !== "alim") {
					return jsonResponse(400, { error: "Division must be general or alim" });
				}
				const folderSerial = parseIntStrict(data.folder_serial ?? 0, 0, "folder_serial");
				const folderName = asStr(data.folder_name);
				const partNo = parseIntStrict(data.part_no ?? 1, 1, "part_no");
				const titleBn = asStr(data.title_bn);
				const titleEn = asStr(data.title_en) || titleBn;
				const summaryBn = asStr(data.summary_bn);
				const pdfPath = asStr(data.pdf_path);
				const pageRange = asStr(data.page_range);
				const isLocked = data.is_locked === 0 || data.is_locked === false ? 0 : 1;
				if (!folderName || !titleBn) {
					return jsonResponse(400, { error: "Folder name and title required" });
				}
				const dup = await db
					.prepare(
						"SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ? AND title_bn = ?",
					)
					.bind(division, folderName, titleBn)
					.first();
				if (dup) {
					return jsonResponse(409, { error: "Duplicate syllabus item" });
				}
				const now = nowBdIso();
				const ins = await db
					.prepare(
						`INSERT INTO syllabus_items (division, folder_serial, folder_name, part_no, title_bn, title_en, summary_bn, pdf_path, page_range, is_locked, created_by, created_at)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					)
					.bind(
						division,
						folderSerial,
						folderName,
						partNo,
						titleBn,
						titleEn,
						summaryBn,
						pdfPath,
						pageRange,
						isLocked,
						auth.user.id,
						now,
					)
					.run();
				const newId = Number(ins.meta.last_row_id);
				if (isLocked === 0) {
					const rawBid = data.batch_id;
					const bidStr = rawBid === undefined || rawBid === null ? "" : asStr(rawBid).toLowerCase();
					const targetBid = !bidStr || bidStr === "all" ? 0 : parseIntStrict(rawBid, 0, "batch_id");
					await db
						.prepare(
							"INSERT INTO syllabus_batch_access (syllabus_id, batch_id, is_locked, updated_at) VALUES (?, ?, 0, ?)",
						)
						.bind(newId, targetBid, now)
						.run();
				}
				return jsonResponse(201, { ok: true, id: newId, is_locked: isLocked });
			}

			if (path === "/api/admin/syllabus/lock") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const isLocked = data.is_locked === 0 || data.is_locked === false ? 0 : 1;
				const division = asStr(data.division).toLowerCase();
				const folderName = asStr(data.folder_name);
				const rawBatchIds = Array.isArray(data.batch_ids) ? data.batch_ids : null;
				let targetBatchIds: number[];
				if (rawBatchIds && rawBatchIds.length > 0) {
					targetBatchIds = rawBatchIds.map((b) => {
						const bs = asStr(b).toLowerCase();
						return !bs || bs === "all" ? 0 : parseIntStrict(b, 0, "batch_ids");
					});
				} else {
					const rawBid = data.batch_id;
					const bidStr = rawBid === undefined || rawBid === null ? "" : asStr(rawBid).toLowerCase();
					targetBatchIds = [!bidStr || bidStr === "all" ? 0 : parseIntStrict(rawBid, 0, "batch_id")];
				}

				let targetIds: number[] = [];
				if (data.id !== undefined && data.id !== null) {
					const sid = parseIntStrict(data.id, undefined, "syllabus_id");
					const exists = await db.prepare("SELECT id FROM syllabus_items WHERE id = ?").bind(sid).first<{ id: number }>();
					if (!exists) {
						return jsonResponse(404, { error: "Syllabus item not found" });
					}
					targetIds = [sid];
				} else if (folderName) {
					const rows =
						division === "general" || division === "alim"
							? await db
									.prepare("SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ?")
									.bind(division, folderName)
									.all<{ id: number }>()
							: await db
									.prepare("SELECT id FROM syllabus_items WHERE folder_name = ?")
									.bind(folderName)
									.all<{ id: number }>();
					targetIds = (rows.results ?? []).map((r) => r.id);
				} else if (data.all) {
					const rows =
						division === "general" || division === "alim"
							? await db
									.prepare("SELECT id FROM syllabus_items WHERE division = ?")
									.bind(division)
									.all<{ id: number }>()
							: await db.prepare("SELECT id FROM syllabus_items").all<{ id: number }>();
					targetIds = (rows.results ?? []).map((r) => r.id);
				} else {
					return jsonResponse(400, { error: "Provide id, folder_name, or all=true" });
				}

				if (targetIds.length === 0) {
					return jsonResponse(200, { ok: true, is_locked: isLocked, updated: 0 });
				}

				const now = nowBdIso();
				const stmts: D1PreparedStatement[] = [];
				for (const sid of targetIds) {
					for (const bid of targetBatchIds) {
						if (isLocked === 1 && bid === 0) {
							stmts.push(
								db.prepare("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?").bind(sid),
							);
						} else {
							stmts.push(
								db
									.prepare(
										`INSERT INTO syllabus_batch_access (syllabus_id, batch_id, is_locked, updated_at)
										 VALUES (?, ?, ?, ?)
										 ON CONFLICT(syllabus_id, batch_id) DO UPDATE SET is_locked = excluded.is_locked, updated_at = excluded.updated_at`,
									)
									.bind(sid, bid, isLocked, now),
							);
						}
					}
					stmts.push(
						db
							.prepare(
								`UPDATE syllabus_items SET is_locked = CASE
								   WHEN EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = ? AND a.is_locked = 0) THEN 0
								   ELSE 1
								 END WHERE id = ?`,
							)
							.bind(sid, sid),
					);
				}
				for (let i = 0; i < stmts.length; i += 50) {
					await db.batch(stmts.slice(i, i + 50));
				}
				return jsonResponse(200, {
					ok: true,
					is_locked: isLocked,
					batch_ids: targetBatchIds,
					updated: targetIds.length,
				});
			}

			if (path === "/api/admin/syllabus/delete-folder") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const division = asStr(data.division).toLowerCase();
				const folderName = asStr(data.folder_name);
				if (!folderName) {
					return jsonResponse(400, { error: "folder_name required" });
				}
				const rows =
					division === "general" || division === "alim"
						? await db
								.prepare("SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ?")
								.bind(division, folderName)
								.all<{ id: number }>()
						: await db
								.prepare("SELECT id FROM syllabus_items WHERE folder_name = ?")
								.bind(folderName)
								.all<{ id: number }>();
				const ids = (rows.results ?? []).map((r) => r.id);
				for (let i = 0; i < ids.length; i += 40) {
					const chunk = ids.slice(i, i + 40);
					await db.batch([
						...chunk.map((id) => db.prepare("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?").bind(id)),
						...chunk.map((id) => db.prepare("DELETE FROM syllabus_items WHERE id = ?").bind(id)),
					]);
				}
				return jsonResponse(200, { ok: true, deleted: ids.length });
			}

			if (path === "/api/admin/quizzes") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const resourceId = parseIntStrict(data.resource_id ?? 0, 0, "resource_id");
				const titleBn = asStr(data.title_bn);
				const titleEn = asStr(data.title_en) || titleBn;
				const questions = data.questions;
				if (!resourceId || !titleBn || !Array.isArray(questions) || questions.length === 0) {
					return jsonResponse(400, {
						error: "resource_id, title_bn and non-empty questions array required",
					});
				}
				const resRow = await db
					.prepare("SELECT id FROM resources WHERE id = ?")
					.bind(resourceId)
					.first();
				if (!resRow) {
					return jsonResponse(404, {
						error: "Resource not found",
						error_bn: "সংশ্লিষ্ট রিসোর্সটি পাওয়া যায়নি।",
					});
				}

				const validatedQuestions: Array<[string, string, string, number, string, string]> = [];
				for (let i = 0; i < questions.length; i++) {
					const idx = i + 1;
					const q = questions[i];
					if (!q || typeof q !== "object" || Array.isArray(q)) {
						return jsonResponse(400, { error: `Question ${idx} must be an object` });
					}
					const qObj = q as Record<string, unknown>;
					const qBn = asStr(qObj.question_bn) || asStr(qObj.question);
					const qEn = asStr(qObj.question_en) || qBn;
					const opts = qObj.options;
					if (
						!qBn ||
						!Array.isArray(opts) ||
						opts.length < 2 ||
						opts.length > 4 ||
						opts.some((o) => o === null || o === undefined || !String(o).trim())
					) {
						return jsonResponse(400, {
							error: `Question ${idx} must have text and 2-4 non-empty options`,
							error_bn: `প্রশ্ন #${idx}: প্রশ্ন এবং কমপক্ষে ২-৪টি অপশন সঠিকভাবে লিখুন।`,
						});
					}
					const cleanOpts = opts.map((o) => String(o).trim());
					const cidx = parseIntStrict(qObj.correct_index, undefined, `questions[${idx}].correct_index`);
					if (cidx < 0 || cidx > 3 || cidx >= cleanOpts.length) {
						return jsonResponse(400, {
							error: `Question ${idx} has invalid correct_index (must be 0..${cleanOpts.length - 1})`,
							error_bn: `প্রশ্ন #${idx}: সঠিক উত্তরের নম্বর 0..${cleanOpts.length - 1} এর মধ্যে হতে হবে।`,
						});
					}
					const expBn = asStr(qObj.explanation_bn);
					const expEn = asStr(qObj.explanation_en) || expBn;
					validatedQuestions.push([
						qBn,
						qEn,
						JSON.stringify(cleanOpts),
						cidx,
						expBn,
						expEn,
					]);
				}

				const existingQ = await db
					.prepare("SELECT id FROM quizzes WHERE resource_id = ?")
					.bind(resourceId)
					.first<{ id: number }>();
				let quizId: number;
				if (existingQ) {
					quizId = existingQ.id;
					await db
						.prepare("UPDATE quizzes SET title_bn = ?, title_en = ? WHERE id = ?")
						.bind(titleBn, titleEn, quizId)
						.run();
				} else {
					const qIns = await db
						.prepare("INSERT INTO quizzes (resource_id, title_bn, title_en, created_at) VALUES (?, ?, ?, ?)")
						.bind(resourceId, titleBn, titleEn, nowBdIso())
						.run();
					quizId = qIns.meta.last_row_id;
				}

				await db.batch(
					validatedQuestions.map((vq) =>
						db
							.prepare(
								`INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
								 VALUES (?, ?, ?, ?, ?, ?, ?)`,
							)
							.bind(quizId, ...vq),
					),
				);
				return jsonResponse(201, {
					quiz_id: quizId,
					added_questions: validatedQuestions.length,
				});
			}

			if (path.startsWith("/api/admin/students/") && path.endsWith("/prayer")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const sid = parseIntStrict(parts[3], undefined, "student_id");
				const studentRow = await db
					.prepare("SELECT id FROM users WHERE id = ?")
					.bind(sid)
					.first();
				if (!studentRow) {
					return jsonResponse(404, { error: "Student not found" });
				}
				const dayNumber = parseIntStrict(data.day_number ?? 1, 1, "day_number");
				const waqt = asStr(data.waqt);
				if (dayNumber < 1 || dayNumber > 40 || !VALID_WAQTS.has(waqt)) {
					return jsonResponse(400, { error: "Valid day_number (1..40) and waqt required" });
				}
				const prayedStatus = asStr(data.prayed_status);
				if (!VALID_PRAYER_STATUSES.has(prayedStatus)) {
					return jsonResponse(400, { error: "Invalid prayed_status" });
				}
				const gotFirstTakbir = prayedStatus === "jamaah_takbir" ? 1 : 0;
				const existingRow = await db
					.prepare(
						"SELECT dua_after, kalima_tasbih, log_date FROM prayer_logs WHERE user_id = ? AND day_number = ? AND waqt = ?",
					)
					.bind(sid, dayNumber, waqt)
					.first<{ dua_after: number; kalima_tasbih: number; log_date: string }>();

				const duaAfter =
					"dua_after" in data
						? data.dua_after
							? 1
							: 0
						: existingRow
							? existingRow.dua_after
							: 0;
				const kalimaTasbih =
					"kalima_tasbih" in data
						? data.kalima_tasbih
							? 1
							: 0
						: existingRow
							? existingRow.kalima_tasbih
							: 0;
				const prayedTime = asStr(data.prayed_time);
				const description = asStr(data.description);
				const logDate = data.log_date
					? asStr(data.log_date)
					: existingRow
						? existingRow.log_date
						: todayBdStr();
				const now = nowBdIso();

				await db
					.prepare(
						`INSERT INTO prayer_logs (user_id, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, locked, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
						 ON CONFLICT(user_id, day_number, waqt) DO UPDATE SET
						     log_date = excluded.log_date,
						     prayed_status = excluded.prayed_status,
						     got_first_takbir = excluded.got_first_takbir,
						     prayed_time = excluded.prayed_time,
						     dua_after = excluded.dua_after,
						     kalima_tasbih = excluded.kalima_tasbih,
						     description = excluded.description,
						     locked = 1,
						     updated_at = excluded.updated_at`,
					)
					.bind(
						sid,
						dayNumber,
						logDate,
						waqt,
						prayedStatus,
						gotFirstTakbir,
						prayedTime,
						duaAfter,
						kalimaTasbih,
						description,
						now,
					)
					.run();

				return jsonResponse(200, {
					ok: true,
					got_first_takbir: gotFirstTakbir,
					dua_after: duaAfter,
					kalima_tasbih: kalimaTasbih,
					updated_at: now,
				});
			}

			if (path.startsWith("/api/admin/students/") && path.endsWith("/reset-data")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const sid = parseIntStrict(parts[3], undefined, "student_id");
				const target = await db
					.prepare("SELECT id, role FROM users WHERE id = ?")
					.bind(sid)
					.first<{ id: number; role: string }>();
				if (!target) {
					return jsonResponse(404, { error: "Student not found" });
				}
				if (target.role === "admin") {
					return jsonResponse(400, {
						error: "Cannot reset admin data",
						error_bn: "অ্যাডমিনের ডেটা রিসেট করা যাবে না।",
					});
				}
				await db.batch([
					db.prepare("DELETE FROM prayer_logs WHERE user_id = ?").bind(sid),
					db.prepare("DELETE FROM checklist_logs WHERE user_id = ?").bind(sid),
					db.prepare("DELETE FROM daily_extras WHERE user_id = ?").bind(sid),
					db.prepare("DELETE FROM quiz_attempts WHERE user_id = ?").bind(sid),
					db.prepare("DELETE FROM admin_feedback WHERE student_id = ?").bind(sid),
					db.prepare("DELETE FROM qa_questions WHERE user_id = ?").bind(sid),
					db.prepare("DELETE FROM class_attendance WHERE user_id = ?").bind(sid),
					db.prepare("UPDATE users SET bound_device_id = '' WHERE id = ?").bind(sid),
				]);
				return jsonResponse(200, { ok: true });
			}

			if (path.startsWith("/api/admin/students/") && path.endsWith("/reset-device")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const sid = parseIntStrict(parts[3], undefined, "student_id");
				const upd = await db
					.prepare("UPDATE users SET bound_device_id = '' WHERE id = ?")
					.bind(sid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Student not found" });
				}
				return jsonResponse(200, { ok: true });
			}

			if (path.startsWith("/api/admin/resources/") && path.endsWith("/batch")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const rid = parseIntStrict(parts[3], undefined, "resource_id");
				const rawBid = data.batch_id;
				const batchRaw = rawBid === null || rawBid === undefined ? "" : asStr(rawBid);
				const batchId =
					batchRaw && batchRaw !== "all" ? parseIntStrict(batchRaw, undefined, "batch_id") : null;
				if (batchId !== null) {
					const exists = await db
						.prepare("SELECT id FROM batches WHERE id = ?")
						.bind(batchId)
						.first();
					if (!exists) {
						return jsonResponse(400, {
							error: "Invalid batch_id",
							error_bn: "সঠিক ব্যাচ নির্বাচন করুন।",
						});
					}
				}
				const upd = await db
					.prepare("UPDATE resources SET batch_id = ? WHERE id = ?")
					.bind(batchId, rid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Resource not found" });
				}
				return jsonResponse(200, { ok: true, batch_id: batchId });
			}

			if (path === "/api/admin/users") {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const name = asStr(data.name);
				const roll = asStr(data.roll) || "ADM";
				const contact = normalizeContact(asStr(data.contact));
				const password = asStr(data.password);
				const role = asStr(data.role) || "admin";
				const batchRaw = asStr(data.batch_id);
				if (!name || !contact || password.length < 4) {
					return jsonResponse(400, {
						error: "Name, valid contact, and password (min 4 chars) required",
						error_bn: "নাম, জিমেইল/মোবাইল এবং পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) লিখুন।",
					});
				}
				const { valid, contactType } = isValidContact(contact);
				if (!valid) {
					return jsonResponse(400, {
						error: "Invalid Gmail/email or mobile number",
						error_bn: "সঠিক জিমেইল অথবা মোবাইল নম্বর দিন।",
					});
				}
				if (!["student", "scholar", "admin"].includes(role)) {
					return jsonResponse(400, { error: "Invalid role" });
				}
				const dup = await db.prepare("SELECT id FROM users WHERE contact = ?").bind(contact).first();
				if (dup) {
					return jsonResponse(409, {
						error: "Account already exists",
						error_bn: "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট রয়েছে।",
					});
				}
				let batchId: number;
				if (batchRaw) {
					batchId = parseIntStrict(batchRaw, undefined, "batch_id");
				} else {
					const firstB = await db.prepare("SELECT id FROM batches ORDER BY id LIMIT 1").first<{ id: number }>();
					batchId = firstB?.id ?? 1;
				}
				const bExists = await db.prepare("SELECT id FROM batches WHERE id = ?").bind(batchId).first();
				if (!bExists) {
					return jsonResponse(400, { error: "Invalid batch_id" });
				}
				const now = nowBdIso();
				const today = todayBdStr();
				const defaultTimes = JSON.stringify({
					fajr: "05:15",
					dhuhr: "13:15",
					asr: "16:15",
					maghrib: "17:25",
					isha: "19:30",
				});
				const pwHash = await hashPassword(password);
				const ins = await db
					.prepare(
						`INSERT INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, approval_status, start_date, prayer_times_json, created_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'approved', ?, ?, ?)`,
					)
					.bind(name, roll, batchId, contact, contactType, pwHash, role, today, defaultTimes, now)
					.run();
				return jsonResponse(201, { ok: true, id: ins.meta.last_row_id, role });
			}

			if (path.startsWith("/api/admin/users/") && path.endsWith("/role")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const uid = parseIntStrict(parts[3], undefined, "user_id");
				if (uid === auth.user.id) {
					return jsonResponse(400, {
						error: "Cannot modify your own role",
						error_bn: "নিজের রোল পরিবর্তন করা যাবে না।",
					});
				}
				const newRole = asStr(data.role);
				if (!["student", "scholar", "admin"].includes(newRole)) {
					return jsonResponse(400, { error: "Invalid role" });
				}
				const upd = await db
					.prepare("UPDATE users SET role = ? WHERE id = ?")
					.bind(newRole, uid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "User not found" });
				}
				return jsonResponse(200, { ok: true, role: newRole });
			}

			if (path.startsWith("/api/admin/users/") && path.endsWith("/reset-password")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const uid = parseIntStrict(parts[3], undefined, "user_id");
				const newPassword = asStr(data.new_password);
				if (newPassword.length < 4) {
					return jsonResponse(400, {
						error: "Password must be at least 4 characters",
						error_bn: "নতুন পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে।",
					});
				}
				const pwHash = await hashPassword(newPassword);
				const upd = await db
					.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
					.bind(pwHash, uid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "User not found" });
				}
				await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(uid).run();
				return jsonResponse(200, { ok: true });
			}

			if (path.startsWith("/api/admin/qa/") && path.endsWith("/delete")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const qid = parseIntStrict(parts[3], undefined, "qa_id");
				const del = await db.prepare("DELETE FROM qa_questions WHERE id = ?").bind(qid).run();
				if (del.meta.changes === 0) {
					return jsonResponse(404, { error: "Question not found" });
				}
				return jsonResponse(200, { ok: true });
			}

			if (path.startsWith("/api/admin/qa/") && path.endsWith("/answer")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				const qid = parseIntStrict(parts[3], undefined, "qa_id");
				const answerText = asStr(data.answer_text);
				const scholarVerified = data.scholar_verified ? 1 : 0;
				if (!answerText) {
					return jsonResponse(400, { error: "Answer text required" });
				}
				const upd = await db
					.prepare(
						`UPDATE qa_questions
						 SET answer_text = ?, answered_by = ?, scholar_verified = ?, answered_at = ?
						 WHERE id = ?`,
					)
					.bind(answerText, auth.user.name, scholarVerified, nowBdIso(), qid)
					.run();
				if (upd.meta.changes === 0) {
					return jsonResponse(404, { error: "Question not found" });
				}
				return jsonResponse(200, { ok: true });
			}

			return jsonResponse(404, { error: "Endpoint not found" });
		}

		// ================= DELETE ROUTES =================
		if (method === "DELETE") {
			if (path.startsWith("/api/admin/students/")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const sid = parseIntStrict(parts[3], undefined, "student_id");
					if (sid === auth.user.id) {
						return jsonResponse(400, {
							error: "Cannot delete yourself",
							error_bn: "নিজের অ্যাকাউন্ট মুছে ফেলা যাবে না।",
						});
					}
					const target = await db
						.prepare("SELECT id, role FROM users WHERE id = ?")
						.bind(sid)
						.first<{ id: number; role: string }>();
					if (!target) {
						return jsonResponse(404, { error: "Student not found" });
					}
					if (target.role === "admin") {
						return jsonResponse(400, {
							error: "Cannot delete admin user",
							error_bn: "অ্যাডমিন অ্যাকাউন্ট মুছে ফেলা যাবে না।",
						});
					}
					await db.batch([
						db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(sid),
						db
							.prepare("DELETE FROM admin_feedback WHERE student_id = ? OR admin_id = ?")
							.bind(sid, sid),
						db.prepare("DELETE FROM qa_questions WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM quiz_attempts WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM daily_extras WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM checklist_logs WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM prayer_logs WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM class_attendance WHERE user_id = ?").bind(sid),
						db.prepare("DELETE FROM users WHERE id = ?").bind(sid),
					]);
					return jsonResponse(200, { ok: true });
				}
			}

			if (path.startsWith("/api/admin/notices/")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const nid = parseIntStrict(parts[3], undefined, "notice_id");
					const del = await db.prepare("DELETE FROM notices WHERE id = ?").bind(nid).run();
					if (del.meta.changes === 0) {
						return jsonResponse(404, { error: "Notice not found" });
					}
					return jsonResponse(200, { ok: true });
				}
			}

			if (path.startsWith("/api/admin/syllabus/")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const sid = parseIntStrict(parts[3], undefined, "syllabus_id");
					await db.prepare("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?").bind(sid).run();
					const del = await db.prepare("DELETE FROM syllabus_items WHERE id = ?").bind(sid).run();
					if (del.meta.changes === 0) {
						return jsonResponse(404, { error: "Syllabus item not found" });
					}
					return jsonResponse(200, { ok: true });
				}
			}

			if (path.startsWith("/api/admin/resources/")) {
				const auth = await requireStrictAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const rid = parseIntStrict(parts[3], undefined, "resource_id");
					const row = await db
						.prepare("SELECT id FROM resources WHERE id = ?")
						.bind(rid)
						.first();
					if (!row) {
						return jsonResponse(404, { error: "Resource not found" });
					}
					await db.prepare("DELETE FROM resource_file_chunks WHERE resource_id = ?").bind(rid).run();
					await db.prepare("DELETE FROM resources WHERE id = ?").bind(rid).run();
					return jsonResponse(200, { ok: true });
				}
			}

			if (path.startsWith("/api/admin/qa/")) {
				const auth = await requireAdmin(request, url, db);
				if ("error" in auth) return auth.error;
				const parts = path.replace(/^\/+|\/+$/g, "").split("/");
				if (parts.length === 4) {
					const qid = parseIntStrict(parts[3], undefined, "qa_id");
					const del = await db.prepare("DELETE FROM qa_questions WHERE id = ?").bind(qid).run();
					if (del.meta.changes === 0) {
						return jsonResponse(404, { error: "Question not found" });
					}
					return jsonResponse(200, { ok: true });
				}
			}

			return jsonResponse(404, { error: "Endpoint not found" });
		}

		return jsonResponse(405, { error: "Method not allowed" });
	} catch (err) {
		if (err instanceof PayloadTooLargeError) {
			return jsonResponse(413, {
				error: err.message,
				error_bn: "ফাইলের আকার অনুমোদিত সীমার (২৫ MB) চেয়ে বেশি।",
			});
		}
		if (err instanceof BadRequestError) {
			return jsonResponse(400, { error: err.message, error_bn: err.msgBn });
		}
		if (isConstraintError(err)) {
			const msg = err instanceof Error ? err.message : String(err);
			return jsonResponse(400, {
				error: `Database constraint error: ${msg}`,
				error_bn: "ডেটাবেজ সংক্রান্ত সঠিক মান দিন।",
			});
		}
		const msg = err instanceof Error ? err.message : String(err);
		return jsonResponse(500, { error: msg });
	}
}

async function handleBackupDownload(db: D1Database, url: URL): Promise<Response> {
	const format = (url.searchParams.get("format") || "json").toLowerCase();
	const ts = bdBackupTimestamp();
	const tableNames = [
		"batches",
		"users",
		"prayer_logs",
		"checklist_items",
		"checklist_logs",
		"daily_extras",
		"admin_feedback",
		"resources",
		"resource_file_chunks",
		"quizzes",
		"quiz_questions",
		"quiz_attempts",
		"qa_questions",
		"notices",
		"duas",
		"hadiths",
		"class_sessions",
		"class_attendance",
		"attendance_policies",
		"syllabus_items",
		"syllabus_batch_access",
	];
	const tables: Record<string, unknown[]> = {};
	for (const tbl of tableNames) {
		const res = await db.prepare(`SELECT * FROM ${tbl}`).all();
		tables[tbl] = res.results ?? [];
	}

	if (format === "sql") {
		const sqlLines: string[] = [`-- Daily Muhasaba D1 Backup (${nowBdIso()})`];
		for (const tbl of tableNames) {
			const rows = tables[tbl] as Array<Record<string, unknown>>;
			for (const row of rows) {
				const cols = Object.keys(row);
				const vals = cols.map((c) => {
					const v = row[c];
					if (v === null || v === undefined) return "NULL";
					if (typeof v === "number") return String(v);
					return `'${String(v).replaceAll("'", "''")}'`;
				});
				sqlLines.push(
					`INSERT OR REPLACE INTO ${tbl} (${cols.join(", ")}) VALUES (${vals.join(", ")});`,
				);
			}
		}
		return bytesResponse(200, "application/sql; charset=utf-8", sqlLines.join("\n") + "\n", {
			"Content-Disposition": `attachment; filename="first_takbir_backup_${ts}.sql"`,
		});
	}

	const payload = JSON.stringify(
		{
			exported_at: nowBdIso(),
			timezone: "Asia/Dhaka",
			tables,
		},
		null,
		2,
	);
	return bytesResponse(200, "application/json; charset=utf-8", payload, {
		"Content-Disposition": `attachment; filename="first_takbir_backup_${ts}.json"`,
	});
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method.toUpperCase() === "OPTIONS") {
			return new Response(null, {
				status: 204,
				headers: {
					...CORS_HEADERS,
					"Content-Length": "0",
				},
			});
		}

		if (url.pathname.startsWith("/api/")) {
			return handleApi(request, url, env);
		}

		return handleStatic(request, url, env);
	},
} satisfies ExportedHandler<Env>;
