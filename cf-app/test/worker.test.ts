import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { calculateStreak, nowBdIso, todayBdStr } from "../src/utils.ts";

interface TestEnv {
	DB: D1Database;
	ASSETS: Fetcher;
	TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
}

async function apiJson(
	path: string,
	options: {
		method?: string;
		body?: unknown;
		token?: string;
	} = {},
) {
	const headers: Record<string, string> = {};
	if (options.token) headers.Authorization = `Bearer ${options.token}`;
	let body: BodyInit | undefined;
	if (options.body !== undefined) {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(options.body);
	}
	const res = await SELF.fetch(`https://example.com${path}`, {
		method: options.method || "GET",
		headers,
		body,
	});
	const ctype = res.headers.get("Content-Type") || "";
	const data = ctype.includes("application/json") ? await res.json() : await res.arrayBuffer();
	return { status: res.status, headers: res.headers, ctype, data };
}

describe("First Takbir 40 Days Cloudflare Worker + D1", () => {
	beforeAll(async () => {
		const testEnv = env as unknown as TestEnv;
		await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
	});

	it("computes Bangladesh UTC+6 timestamps and out-of-order streaks accurately", () => {
		const utcMidnight = new Date("2026-12-04T20:30:00Z"); // 2026-12-05 02:30:00 in Asia/Dhaka
		expect(todayBdStr(utcMidnight)).toBe("2026-12-05");
		expect(nowBdIso(utcMidnight)).toBe("2026-12-05 02:30:00");

		const streakRows = [
			...Array.from({ length: 5 }, () => ({ day_number: 1, got_first_takbir: 1 })),
			...Array.from({ length: 5 }, () => ({ day_number: 2, got_first_takbir: 1 })),
			{ day_number: 10, got_first_takbir: 1 },
		];
		const res = calculateStreak(streakRows);
		expect(res.streak).toBe(2);
		expect(res.totalTakbir).toBe(11);
	});

	it("serves static frontend, admin panel, PWA assets, favicon.ico, and 404s missing assets", async () => {
		const rootRes = await SELF.fetch("https://example.com/");
		expect(rootRes.status).toBe(200);
		expect(await rootRes.text()).toContain("Daily Muhasaba");

		const adminRes = await SELF.fetch("https://example.com/admin/");
		expect(adminRes.status).toBe(200);
		expect(await adminRes.text()).toContain("Daily Muhasaba");

		const adminNoSlash = await SELF.fetch("https://example.com/admin", { redirect: "manual" });
		expect([200, 307, 308]).toContain(adminNoSlash.status);

		for (const assetPath of [
			"/styles.css",
			"/app.js",
			"/i18n.js",
			"/admin/admin.css",
			"/admin/admin.js",
			"/icons/icon-512.png",
		]) {
			const assetRes = await SELF.fetch(`https://example.com${assetPath}`);
			expect(assetRes.status).toBe(200);
		}

		const iconRes = await SELF.fetch("https://example.com/icons/icon-192.png");
		expect(iconRes.status).toBe(200);
		const iconBytes = new Uint8Array(await iconRes.arrayBuffer());
		expect(Array.from(iconBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

		const mfRes = await SELF.fetch("https://example.com/manifest.json");
		expect(mfRes.status).toBe(200);
		const mfJson = (await mfRes.json()) as {
			name: string;
			icons: Array<{ src: string }>;
		};
		expect(mfJson.name).toBe("Daily Muhasaba");
		expect(mfJson.icons.some((ic) => ic.src.includes("icon-512.png"))).toBe(true);

		const q114Res = await SELF.fetch("https://example.com/quran114.js");
		expect(q114Res.status).toBe(200);
		expect(await q114Res.text()).toContain("QURAN_114_SURAHS");

		const kitabRes = await SELF.fetch("https://example.com/kitab-data.js");
		expect(kitabRes.status).toBe(200);
		expect(await kitabRes.text()).toContain("KITAB_LIBRARY");

		const badPdfRes = await SELF.fetch("https://example.com/api/public-kitab-pdf/nonexistent-key");
		expect(badPdfRes.status).toBe(404);

		const ahmadullahPdfRes = await SELF.fetch("https://example.com/api/public-kitab-pdf/ahmadullah-iman");
		expect(ahmadullahPdfRes.status).toBe(200);
		expect(ahmadullahPdfRes.headers.get("content-type")).toContain("application/pdf");
		const pdfBytes = new Uint8Array(await ahmadullahPdfRes.arrayBuffer());
		expect(String.fromCharCode(...pdfBytes.slice(0, 5))).toBe("%PDF-");

		const ahmadullahDlRes = await SELF.fetch("https://example.com/api/public-kitab-pdf/ahmadullah-40-sunnah?dl=1");
		expect(ahmadullahDlRes.status).toBe(200);
		expect(ahmadullahDlRes.headers.get("content-disposition")).toContain("attachment");

		const swRes = await SELF.fetch("https://example.com/sw.js");
		expect(swRes.status).toBe(200);

		const robotsRes = await SELF.fetch("https://example.com/robots.txt");
		expect(robotsRes.status).toBe(200);

		const sitemapRes = await SELF.fetch("https://example.com/sitemap.xml");
		expect(sitemapRes.status).toBe(200);

		const favRes = await SELF.fetch("https://example.com/favicon.ico");
		expect(favRes.status).toBe(200);
		expect(favRes.headers.get("Content-Type") || "").toContain("image/png");
		const favBytes = new Uint8Array(await favRes.arrayBuffer());
		expect(Array.from(favBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

		const missingJs = await SELF.fetch("https://example.com/does-not-exist-123.js");
		expect(missingJs.status).toBe(404);
		expect(await missingJs.text()).not.toContain("<!DOCTYPE html>");

		const missingCss = await SELF.fetch("https://example.com/missing-style.css");
		expect(missingCss.status).toBe(404);
	});

	it("runs full E2E API parity suite (auth, prayer lock, checklist, RBAC, PDF, quizzes, Q&A, CSV, backup)", async () => {
		// 1. Health & CORS
		const optRes = await SELF.fetch("https://example.com/api/health", { method: "OPTIONS" });
		expect(optRes.status).toBe(204);
		expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

		const health = await apiJson("/api/health");
		expect(health.status).toBe(200);
		expect((health.data as { status: string }).status).toBe("ok");

		// 2. Batches
		const batchesRes = await apiJson("/api/batches");
		expect(batchesRes.status).toBe(200);
		const batches = (batchesRes.data as { batches: Array<{ id: number; name: string }> }).batches;
		expect(batches.length).toBeGreaterThanOrEqual(3);
		const batch1Id = batches[0]!.id;
		const batch2Id = batches[1]!.id;

		// 3. Formatted mobile login for seeded demo student
		const fmtLogin = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "01700-000001", password: "123456" },
		});
		expect(fmtLogin.status).toBe(200);
		const fmtData = fmtLogin.data as { token: string; user: { contact: string } };
		expect(fmtData.token).toBeTruthy();
		expect(fmtData.user.contact).toBe("01700000001");

		// /api/me & /api/auth/me + logout
		const me1 = await apiJson("/api/auth/me", { token: fmtData.token });
		expect(me1.status).toBe(200);
		expect((me1.data as { user: { password_hash?: string } }).user.password_hash).toBeUndefined();
		const lo = await apiJson("/api/auth/logout", { method: "POST", token: fmtData.token });
		expect(lo.status).toBe(200);
		const meAfter = await apiJson("/api/me", { token: fmtData.token });
		expect(meAfter.status).toBe(401);

		// 4. Registration requires OTP
		const regFail = await apiJson("/api/auth/register", {
			method: "POST",
			body: {
				name: "Tariqul Islam",
				roll: "205",
				batch_id: batch1Id,
				contact: "tariqul@gmail.com",
				password: "secret",
			},
		});
		expect(regFail.status).toBe(400);

		const otpRes = await apiJson("/api/auth/send-otp", {
			method: "POST",
			body: { contact: "tariqul@gmail.com" },
		});
		expect(otpRes.status).toBe(200);
		const otp1 = (otpRes.data as { demo_otp: string }).demo_otp;
		expect(otp1).toMatch(/^\d{6}$/);

		const reg = await apiJson("/api/auth/register", {
			method: "POST",
			body: {
				name: "Tariqul Islam",
				roll: "205",
				batch_id: batch1Id,
				contact: "tariqul@gmail.com",
				otp_code: otp1,
				password: "secret",
			},
		});
		expect(reg.status).toBe(201);
		const regData = reg.data as { pending?: boolean; token?: string; user: { id: number } };
		expect(regData.pending).toBe(true);
		expect(regData.token).toBeUndefined();

		// Unapproved user cannot log in yet
		expect(
			(
				await apiJson("/api/auth/login", {
					method: "POST",
					body: { contact: "tariqul@gmail.com", password: "secret" },
				})
			).status,
		).toBe(403);

		const admPre = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "admin@firsttakbir.org", password: "admin123" },
		});
		const preAToken = (admPre.data as { token: string }).token;
		expect(
			(
				await apiJson(`/api/admin/students/${regData.user.id}/approval`, {
					method: "POST",
					token: preAToken,
					body: { status: "approved" },
				})
			).status,
		).toBe(200);
		const sLoginAfterApp = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "tariqul@gmail.com", password: "secret" },
		});
		expect(sLoginAfterApp.status).toBe(200);
		const sToken = (sLoginAfterApp.data as { token: string }).token;

		// Register second student (promoted to scholar later) and approve
		const otp2 = await apiJson("/api/auth/send-otp", {
			method: "POST",
			body: { contact: "scholar@gmail.com" },
		});
		const reg2 = await apiJson("/api/auth/register", {
			method: "POST",
			body: {
				name: "Ustad Scholar",
				roll: "206",
				batch_id: batch1Id,
				contact: "scholar@gmail.com",
				otp_code: (otp2.data as { demo_otp: string }).demo_otp,
				password: "secret",
			},
		});
		expect(reg2.status).toBe(201);
		const scholarUid = (reg2.data as { user: { id: number } }).user.id;
		expect(
			(
				await apiJson(`/api/admin/students/${scholarUid}/approval`, {
					method: "POST",
					token: preAToken,
					body: { status: "approved" },
				})
			).status,
		).toBe(200);
		const schLogin = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "scholar@gmail.com", password: "secret" },
		});
		const scholarToken = (schLogin.data as { token: string }).token;

		// Disable approval requirement on batch 2 so auto-approval issues token immediately
		expect(
			(
				await apiJson(`/api/admin/batches/${batch2Id}/settings`, {
					method: "POST",
					token: preAToken,
					body: { require_approval: 0 },
				})
			).status,
		).toBe(200);
		const otp3 = await apiJson("/api/auth/send-otp", {
			method: "POST",
			body: { contact: "01811-223344" },
		});
		const reg3 = await apiJson("/api/auth/register", {
			method: "POST",
			body: {
				name: "=CMD|'/C calc'!A0",
				roll: "207",
				batch_id: batch2Id,
				contact: "01811-223344",
				otp_code: (otp3.data as { demo_otp: string }).demo_otp,
				password: "secret",
			},
		});
		expect(reg3.status).toBe(201);
		const b2Token = (reg3.data as { token: string }).token;
		expect(b2Token).toBeTruthy();

		// 5. Prayer log + lock + server-side got_first_takbir + validation
		const prayRes = await apiJson("/api/prayers/log", {
			method: "POST",
			token: sToken,
			body: {
				day_number: 1,
				waqt: "fajr",
				prayed_status: "jamaah_takbir",
				got_first_takbir: 0,
				prayed_time: "05:15",
				dua_after: 1,
				kalima_tasbih: 1,
				description: "Alhamdulillah caught first takbir",
			},
		});
		expect(prayRes.status).toBe(200);
		expect((prayRes.data as { locked: boolean; got_first_takbir: number }).locked).toBe(true);
		expect((prayRes.data as { got_first_takbir: number }).got_first_takbir).toBe(1);

		const reSubmit = await apiJson("/api/prayers/log", {
			method: "POST",
			token: sToken,
			body: { day_number: 1, waqt: "fajr", prayed_status: "missed" },
		});
		expect(reSubmit.status).toBe(403);

		expect(
			(
				await apiJson("/api/prayers/log", {
					method: "POST",
					token: sToken,
					body: { day_number: 2, waqt: "fajr", prayed_status: "invalid_status" },
				})
			).status,
		).toBe(400);

		expect(
			(
				await apiJson("/api/prayers/log", {
					method: "POST",
					token: sToken,
					body: { day_number: "not_an_int", waqt: "fajr", prayed_status: "missed" },
				})
			).status,
		).toBe(400);

		const prayBn = await apiJson("/api/prayers/log", {
			method: "POST",
			token: sToken,
			body: {
				day_number: "২",
				waqt: "dhuhr",
				prayed_status: "missed",
				got_first_takbir: 1,
			},
		});
		expect(prayBn.status).toBe(200);
		expect((prayBn.data as { got_first_takbir: number }).got_first_takbir).toBe(0);

		expect(
			(
				await apiJson("/api/prayers/log", {
					method: "POST",
					token: sToken,
					body: {
						day_number: 2,
						waqt: "asr",
						prayed_status: "alone_ontime",
						log_date: ["bad"],
					},
				})
			).status,
		).toBe(400);

		const prayAlone = await apiJson("/api/prayers/log", {
			method: "POST",
			token: sToken,
			body: {
				day_number: 2,
				waqt: "asr",
				prayed_status: "alone_ontime",
				got_first_takbir: 1,
			},
		});
		expect(prayAlone.status).toBe(200);
		expect((prayAlone.data as { got_first_takbir: number }).got_first_takbir).toBe(0);

		// 6. Checklist, extras, prayer-times, summary, analytics, leaderboard
		expect((await apiJson("/api/checklist/items")).status).toBe(200);
		expect(
			(
				await apiJson("/api/checklist/log", {
					method: "POST",
					token: sToken,
					body: {
						month_number: 4,
						day_of_month: 15,
						item_id: 3,
						completed: 1,
						count_value: 100,
						description: "Completed 100x Istighfar after Asr",
					},
				})
			).status,
		).toBe(200);
		expect(
			(
				await apiJson("/api/checklist/log", {
					method: "POST",
					token: sToken,
					body: { month_number: 1, day_of_month: 1, item_id: 99999, completed: 1 },
				})
			).status,
		).toBe(400);
		expect(
			(
				await apiJson("/api/extras/log", {
					method: "POST",
					token: sToken,
					body: {
						fasting_type: "mon_thu",
						quran_pages: 4,
						journal_note: "Alhamdulillah productive day",
						sunnah_12: { fajr_2: 1, dhuhr_4: 1, dhuhr_2: 1 },
						sadaqah_done: 1,
						sadaqah_note: "Helped a neighbor",
					},
				})
			).status,
		).toBe(200);
		expect(
			(
				await apiJson("/api/settings/prayer-times", {
					method: "POST",
					token: sToken,
					body: {
						prayer_times: {
							fajr: "05:10",
							dhuhr: "13:10",
							asr: "16:20",
							maghrib: "17:30",
							isha: "19:25",
						},
					},
				})
			).status,
		).toBe(200);
		expect((await apiJson("/api/dashboard/summary", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/analytics/batch", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/leaderboard", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/prayers", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/checklist?month=4&day=15", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/extras", { token: sToken })).status).toBe(200);
		expect((await apiJson("/api/notices", { token: sToken })).status).toBe(200);

		// Malformed JSON and non-object JSON return 400
		const badJson = await SELF.fetch("https://example.com/api/prayers/log", {
			method: "POST",
			headers: { Authorization: `Bearer ${sToken}`, "Content-Type": "application/json" },
			body: "{bad",
		});
		expect(badJson.status).toBe(400);
		const arrJson = await SELF.fetch("https://example.com/api/prayers/log", {
			method: "POST",
			headers: { Authorization: `Bearer ${sToken}`, "Content-Type": "application/json" },
			body: "[]",
		});
		expect(arrJson.status).toBe(400);

		// 7. Admin login, backup, optimize, student inspection & prayer override preservation
		const adm = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "admin@firsttakbir.org", password: "admin123" },
		});
		expect(adm.status).toBe(200);
		const admData = adm.data as { token: string; user: { id: number; role: string } };
		expect(admData.user.role).toBe("admin");
		const aToken = admData.token;
		const adminUid = admData.user.id;

		// Admin cannot self-demote
		expect(
			(
				await apiJson(`/api/admin/users/${adminUid}/role`, {
					method: "POST",
					token: aToken,
					body: { role: "student" },
				})
			).status,
		).toBe(400);

		const ov = await apiJson("/api/admin/overview", { token: aToken });
		expect(ov.status).toBe(200);
		const ovData = ov.data as {
			batches: Array<{ id: number; require_approval?: number }>;
			summary: { total_students: number };
			recent_reasons: unknown[];
		};
		expect(ovData.summary.total_students).toBeGreaterThanOrEqual(2);
		expect(ovData.recent_reasons.length).toBeGreaterThanOrEqual(1);
		expect(ovData.batches.every((b) => typeof b.require_approval === "number")).toBe(true);
		expect(ovData.batches.find((b) => b.id === batch2Id)?.require_approval).toBe(0);

		const bkpJson = await apiJson("/api/admin/backup", { token: aToken });
		expect(bkpJson.status).toBe(200);
		const bkpTables = (bkpJson.data as { tables: Record<string, unknown[]> }).tables;
		expect(bkpTables.users.length).toBeGreaterThanOrEqual(2);
		expect(Array.isArray(bkpTables.class_sessions)).toBe(true);
		expect(Array.isArray(bkpTables.class_attendance)).toBe(true);

		const bkpSql = await apiJson("/api/admin/backup?format=sql", {
			method: "POST",
			token: aToken,
			body: {},
		});
		expect(bkpSql.status).toBe(200);
		expect(new TextDecoder().decode(bkpSql.data as ArrayBuffer)).toContain("INSERT OR REPLACE INTO");

		const opt = await apiJson("/api/admin/optimize", {
			method: "POST",
			token: aToken,
			body: {},
		});
		expect(opt.status).toBe(200);

		const sts = await apiJson(`/api/admin/students?batch_id=${batch1Id}`, { token: aToken });
		expect(sts.status).toBe(200);
		const sid = (
			sts.data as { students: Array<{ id: number; contact: string }> }
		).students.find((s) => s.contact === "tariqul@gmail.com")!.id;

		const detail = await apiJson(`/api/admin/students/${sid}`, { token: aToken });
		expect(detail.status).toBe(200);
		expect((detail.data as { prayers: unknown[]; checklist: unknown[] }).prayers.length).toBe(3);
		expect((detail.data as { checklist: unknown[] }).checklist.length).toBe(1);

		// Admin override omitting dua_after & kalima_tasbih preserves 1, 1
		const ovPrayer = await apiJson(`/api/admin/students/${sid}/prayer`, {
			method: "POST",
			token: aToken,
			body: {
				day_number: 1,
				waqt: "fajr",
				prayed_status: "jamaah_late",
				prayed_time: "05:22",
				description: "Corrected by admin",
			},
		});
		expect(ovPrayer.status).toBe(200);
		expect((ovPrayer.data as { got_first_takbir: number }).got_first_takbir).toBe(0);

		const detailAfter = await apiJson(`/api/admin/students/${sid}`, { token: aToken });
		const fajrRow = (
			detailAfter.data as {
				prayers: Array<{
					day_number: number;
					waqt: string;
					prayed_status: string;
					dua_after: number;
					kalima_tasbih: number;
				}>;
			}
		).prayers.find((p) => p.day_number === 1 && p.waqt === "fajr")!;
		expect(fajrRow.prayed_status).toBe("jamaah_late");
		expect(fajrRow.dua_after).toBe(1);
		expect(fajrRow.kalima_tasbih).toBe(1);

		// 8. Scholar RBAC
		expect(
			(
				await apiJson(`/api/admin/users/${scholarUid}/role`, {
					method: "POST",
					token: aToken,
					body: { role: "scholar" },
				})
			).status,
		).toBe(200);

		expect((await apiJson("/api/admin/overview", { token: scholarToken })).status).toBe(200);
		expect((await apiJson("/api/admin/students", { token: scholarToken })).status).toBe(200);
		expect((await apiJson(`/api/admin/students/${sid}`, { token: scholarToken })).status).toBe(200);
		expect((await apiJson("/api/admin/export", { token: scholarToken })).status).toBe(200);

		expect(
			(
				await apiJson(`/api/admin/users/${sid}/role`, {
					method: "POST",
					token: scholarToken,
					body: { role: "admin" },
				})
			).status,
		).toBe(403);
		expect((await apiJson("/api/admin/backup", { token: scholarToken })).status).toBe(403);
		expect(
			(await apiJson("/api/admin/optimize", { method: "POST", token: scholarToken, body: {} }))
				.status,
		).toBe(403);
		expect(
			(
				await apiJson(`/api/admin/students/${sid}/prayer`, {
					method: "POST",
					token: scholarToken,
					body: { day_number: 1, waqt: "fajr", prayed_status: "missed" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/admin/batches", {
					method: "POST",
					token: scholarToken,
					body: { name: "Rogue" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/admin/notices", {
					method: "POST",
					token: scholarToken,
					body: { title_bn: "x", body_bn: "y" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/admin/feedback", {
					method: "POST",
					token: scholarToken,
					body: { student_id: sid, message: "hi" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/admin/resources", {
					method: "POST",
					token: scholarToken,
					body: { title_bn: "x" },
				})
			).status,
		).toBe(403);

		// 9. PDF resource upload (JSON base64 + multipart FormData) + batch restriction + quiz validation
		const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%test\n");
		const pdfB64 = btoa("%PDF-1.4\n%test\n");
		const resB2 = await apiJson("/api/admin/resources", {
			method: "POST",
			token: aToken,
			body: {
				title_bn: "ব্যাচ ২ পিডিএফ",
				resource_type: "pdf",
				batch_id: batch2Id,
				file_name: "batch2.pdf",
				file_base64: pdfB64,
			},
		});
		expect(resB2.status).toBe(201);
		const b2ResId = (resB2.data as { id: number }).id;

		// Also test multipart upload
		const fd = new FormData();
		fd.append("title_bn", "মাল্টিপার্ট পিডিএফ");
		fd.append("resource_type", "pdf");
		fd.append("batch_id", "all");
		fd.append("file", new File([pdfBytes], "multipart.pdf", { type: "application/pdf" }));
		const mpRes = await SELF.fetch("https://example.com/api/admin/resources", {
			method: "POST",
			headers: { Authorization: `Bearer ${aToken}` },
			body: fd,
		});
		expect(mpRes.status).toBe(201);
		const mpJson = (await mpRes.json()) as { id: number };
		const mpDl = await apiJson(`/api/resources/${mpJson.id}/download`, { token: sToken });
		expect(mpDl.status).toBe(200);
		expect(new TextDecoder().decode(mpDl.data as ArrayBuffer)).toContain("%PDF-1.4");

		expect((await apiJson(`/api/resources/${b2ResId}/download`)).status).toBe(401);
		expect((await apiJson(`/api/resources/${b2ResId}/download`, { token: sToken })).status).toBe(403);
		const b2Dl = await apiJson(`/api/resources/${b2ResId}/download`, { token: b2Token });
		expect(b2Dl.status).toBe(200);
		expect(new TextDecoder().decode(b2Dl.data as ArrayBuffer)).toContain("%PDF-1.4");
		const b2DlQuery = await apiJson(`/api/resources/${b2ResId}/download?token=${encodeURIComponent(b2Token)}`);
		expect(b2DlQuery.status).toBe(200);

		// Quiz validation
		expect(
			(
				await apiJson("/api/admin/quizzes", {
					method: "POST",
					token: aToken,
					body: { resource_id: b2ResId, title_bn: "Empty", questions: [] },
				})
			).status,
		).toBe(400);
		expect(
			(
				await apiJson("/api/admin/quizzes", {
					method: "POST",
					token: aToken,
					body: {
						resource_id: b2ResId,
						title_bn: "Bad Index",
						questions: [{ question_bn: "Q?", options: ["A", "B"], correct_index: 5 }],
					},
				})
			).status,
		).toBe(400);
		expect(
			(
				await apiJson("/api/admin/quizzes", {
					method: "POST",
					token: aToken,
					body: {
						resource_id: 999999,
						title_bn: "Missing",
						questions: [{ question_bn: "Q?", options: ["A", "B"], correct_index: 0 }],
					},
				})
			).status,
		).toBe(404);
		expect(
			(
				await apiJson("/api/admin/quizzes", {
					method: "POST",
					token: aToken,
					body: {
						resource_id: b2ResId,
						title_bn: "Null Opt",
						questions: [{ question_bn: "Q?", options: ["A", null], correct_index: 0 }],
					},
				})
			).status,
		).toBe(400);

		const b2Quiz = await apiJson("/api/admin/quizzes", {
			method: "POST",
			token: aToken,
			body: {
				resource_id: b2ResId,
				title_bn: "ব্যাচ ২ কুইজ",
				questions: [{ question_bn: "Q1", options: ["A", "B"], correct_index: 0 }],
			},
		});
		expect(b2Quiz.status).toBe(201);
		const b2QuizId = (b2Quiz.data as { quiz_id: number }).quiz_id;
		expect((await apiJson(`/api/quizzes/${b2QuizId}`, { token: sToken })).status).toBe(403);
		expect(
			(
				await apiJson(`/api/quizzes/${b2QuizId}/submit`, {
					method: "POST",
					token: sToken,
					body: { answers: {} },
				})
			).status,
		).toBe(403);

		// 30-question quiz
		const resPub = await apiJson("/api/admin/resources", {
			method: "POST",
			token: aToken,
			body: { title_bn: "ক্লাস শিট ১", resource_type: "pdf", content_text: "PDF notes" },
		});
		const resPubId = (resPub.data as { id: number }).id;
		const qs30 = Array.from({ length: 30 }, (_, i) => ({
			question_bn: `প্রশ্ন ${i + 1}`,
			options: ["A", "B", "C", "D"],
			correct_index: 0,
		}));
		const qCreated = await apiJson("/api/admin/quizzes", {
			method: "POST",
			token: aToken,
			body: { resource_id: resPubId, title_bn: "৩০ প্রশ্নের কুইজ", questions: qs30 },
		});
		expect(qCreated.status).toBe(201);
		const qid30 = (qCreated.data as { quiz_id: number }).quiz_id;

		const qData = await apiJson(`/api/quizzes/${qid30}`, { token: sToken });
		expect(qData.status).toBe(200);
		const qList = (qData.data as { questions: Array<{ id: number; correct_index?: number }> })
			.questions;
		expect(qList.length).toBe(30);
		expect(qList[0]!.correct_index).toBeUndefined();

		const ans: Record<string, number> = {};
		for (const q of qList) ans[String(q.id)] = 0;
		const graded = await apiJson(`/api/quizzes/${qid30}/submit`, {
			method: "POST",
			token: sToken,
			body: { answers: ans },
		});
		expect(graded.status).toBe(200);
		expect((graded.data as { score: number; total_questions: number }).score).toBe(30);

		// 10. Q&A, duas, notices, delete & CSV injection
		const qaNew = await apiJson("/api/qa", {
			method: "POST",
			token: sToken,
			body: {
				title: "তাকবীরে উলা কখন পাওয়া হয়?",
				question_text: "রুকুর আগে পেলে কি হবে?",
			},
		});
		expect(qaNew.status).toBe(201);
		const qaId = (qaNew.data as { id: number }).id;
		expect(
			(
				await apiJson(`/api/admin/qa/${qaId}/answer`, {
					method: "POST",
					token: scholarToken,
					body: {
						answer_text: "ইমামের তাকবীরে তাহরিমার সাথে শুরু করলে পূর্ণ তাকবীরে উলা পাওয়া যায়।",
						scholar_verified: true,
					},
				})
			).status,
		).toBe(200);

		const duasRes = await apiJson("/api/duas");
		expect(duasRes.status).toBe(200);
		expect((duasRes.data as { duas: unknown[] }).duas.length).toBeGreaterThanOrEqual(9);

		const hadithRes = await apiJson("/api/hadith-of-the-day");
		expect(hadithRes.status).toBe(200);
		expect((hadithRes.data as { hadith: unknown }).hadith).toBeTruthy();

		expect(
			(
				await apiJson("/api/admin/batches", {
					method: "POST",
					token: aToken,
					body: { name: "Batch-01 (তাকবীর)" },
				})
			).status,
		).toBe(409);

		expect(
			(
				await apiJson("/api/admin/feedback", {
					method: "POST",
					token: aToken,
					body: { student_id: sid, message: "Keep going!" },
				})
			).status,
		).toBe(201);
		const fbRes = await apiJson("/api/feedback", { token: sToken });
		expect(fbRes.status).toBe(200);
		expect((fbRes.data as { feedback: unknown[] }).feedback.length).toBe(1);

		expect(
			(
				await apiJson("/api/admin/notices", {
					method: "POST",
					token: aToken,
					body: { batch_id: 0, title_bn: "Bad Batch", body_bn: "Body" },
				})
			).status,
		).toBe(400);

		const noticeRes = await apiJson("/api/admin/notices", {
			method: "POST",
			token: aToken,
			body: { title_bn: "টেস্ট নোটিশ", body_bn: "বিস্তারিত" },
		});
		expect(noticeRes.status).toBe(201);
		const noticeId = (noticeRes.data as { id: number }).id;

		expect(
			(
				await apiJson(`/api/admin/notices/${noticeId}`, {
					method: "DELETE",
					token: scholarToken,
				})
			).status,
		).toBe(403);
		expect(
			(await apiJson(`/api/admin/notices/${noticeId}`, { method: "DELETE", token: aToken })).status,
		).toBe(200);
		expect(
			(
				await apiJson(`/api/admin/resources/${b2ResId}`, {
					method: "DELETE",
					token: scholarToken,
				})
			).status,
		).toBe(403);
		expect(
			(await apiJson(`/api/admin/resources/${b2ResId}`, { method: "DELETE", token: aToken })).status,
		).toBe(200);
		expect((await apiJson(`/api/resources/${b2ResId}/download`, { token: b2Token })).status).toBe(
			404,
		);

		const csvRes = await apiJson("/api/admin/export/csv", { token: aToken });
		expect(csvRes.status).toBe(200);
		const csvText = new TextDecoder().decode(csvRes.data as ArrayBuffer);
		expect(csvText).toContain("Tariqul Islam");
		expect(csvText).toContain("'=CMD|'/C calc'!A0");

		expect(
			(await apiJson(`/api/admin/qa/${qaId}`, { method: "DELETE", token: scholarToken })).status,
		).toBe(200);

		// 11. Forgot password OTP reset & Admin password reset
		expect(
			(
				await apiJson("/api/auth/forgot-password/send-otp", {
					method: "POST",
					body: { contact: "01999999999" },
				})
			).status,
		).toBe(404);
		const fOtp = await apiJson("/api/auth/forgot-password/send-otp", {
			method: "POST",
			body: { contact: "tariqul@gmail.com" },
		});
		expect(fOtp.status).toBe(200);
		const demoCode = (fOtp.data as { demo_otp?: string }).demo_otp!;
		expect(demoCode).toBeTruthy();

		expect(
			(
				await apiJson("/api/auth/forgot-password/reset", {
					method: "POST",
					body: { contact: "tariqul@gmail.com", otp_code: "000000", new_password: "newpass1" },
				})
			).status,
		).toBe(400);
		expect(
			(
				await apiJson("/api/auth/forgot-password/reset", {
					method: "POST",
					body: { contact: "tariqul@gmail.com", otp_code: demoCode, new_password: "newpass1" },
				})
			).status,
		).toBe(200);
		expect((await apiJson("/api/dashboard/summary", { token: sToken })).status).toBe(401);

		const reLogin = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "tariqul@gmail.com", password: "newpass1" },
		});
		expect(reLogin.status).toBe(200);
		const sToken2 = (reLogin.data as { token: string }).token;

		expect(
			(
				await apiJson(`/api/admin/users/${sid}/reset-password`, {
					method: "POST",
					token: scholarToken,
					body: { new_password: "admset99" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson(`/api/admin/users/${sid}/reset-password`, {
					method: "POST",
					token: aToken,
					body: { new_password: "admset99" },
				})
			).status,
		).toBe(200);
		expect((await apiJson("/api/dashboard/summary", { token: sToken2 })).status).toBe(401);
		const reLogin2 = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "tariqul@gmail.com", password: "admset99" },
		});
		expect(reLogin2.status).toBe(200);
		const sToken3 = (reLogin2.data as { token: string }).token;

		// 12. Expanded seeds, Profile photo/name/password, Resource batch switch, Student reset & delete
		const duasRes2 = await apiJson("/api/duas");
		expect(duasRes2.status).toBe(200);
		expect((duasRes2.data as { duas: unknown[] }).duas.length).toBeGreaterThanOrEqual(12);
		const hadithRes2 = await apiJson("/api/hadith-of-the-day");
		expect(hadithRes2.status).toBe(200);
		expect((hadithRes2.data as { all: unknown[] }).all.length).toBeGreaterThanOrEqual(8);

		const tinyPng =
			"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
		expect(
			(
				await apiJson("/api/profile", {
					method: "POST",
					token: sToken3,
					body: { avatar_url: "javascript:alert(1)" },
				})
			).status,
		).toBe(400);
		const profUp = await apiJson("/api/profile", {
			method: "POST",
			token: sToken3,
			body: { name: "Tariqul Updated", roll: "B1-999", avatar_url: tinyPng },
		});
		expect(profUp.status).toBe(200);
		expect((profUp.data as { user: { name: string; avatar_url: string } }).user.name).toBe(
			"Tariqul Updated",
		);
		expect((profUp.data as { user: { avatar_url: string } }).user.avatar_url).toBe(tinyPng);

		expect(
			(
				await apiJson("/api/profile/password", {
					method: "POST",
					token: sToken3,
					body: { current_password: "wrongpw", new_password: "userpw22" },
				})
			).status,
		).toBe(400);
		expect(
			(
				await apiJson("/api/profile/password", {
					method: "POST",
					token: sToken3,
					body: { current_password: "admset99", new_password: "userpw22" },
				})
			).status,
		).toBe(200);

		const b3Create = await apiJson("/api/admin/resources", {
			method: "POST",
			token: aToken,
			body: { title_bn: "Salat Batch 3", resource_type: "hadith", batch_id: 3, content_text: "Note" },
		});
		expect(b3Create.status).toBe(201);
		const b3Id = (b3Create.data as { id: number }).id;
		const sResBefore = await apiJson("/api/resources", { token: sToken3 });
		expect((sResBefore.data as { resources: Array<{ id: number }> }).resources.some((r) => r.id === b3Id)).toBe(false);
		expect(
			(
				await apiJson(`/api/admin/resources/${b3Id}/batch`, {
					method: "POST",
					token: aToken,
					body: { batch_id: "all" },
				})
			).status,
		).toBe(200);
		const sResAfter = await apiJson("/api/resources", { token: sToken3 });
		expect((sResAfter.data as { resources: Array<{ id: number }> }).resources.some((r) => r.id === b3Id)).toBe(true);
		expect((await apiJson(`/api/admin/resources/${b3Id}`, { method: "DELETE", token: aToken })).status).toBe(200);

		// 13. Batch Date-Range Summary Matrix, Qur'an Class Attendance Check-In/Out, and Scholar Guides
		const healthNow = await apiJson("/api/health");
		const todayStr = (healthNow.data as { today: string }).today;
		const bSumRes = await apiJson(
			`/api/admin/batches/summary?batch_id=${batch1Id}&start_date=${todayStr}&end_date=${todayStr}`,
			{ token: aToken },
		);
		expect(bSumRes.status).toBe(200);
		expect((bSumRes.data as { items: unknown[]; students: Array<{ id: number }> }).items.length).toBe(25);
		expect((bSumRes.data as { students: Array<{ id: number }> }).students.some((s) => s.id === sid)).toBe(true);
		expect(
			(
				await apiJson(
					`/api/admin/batches/summary?batch_id=${batch1Id}&start_date=2026-12-10&end_date=2026-12-01`,
					{ token: aToken },
				)
			).status,
		).toBe(400);

		// Auto attendance works with blank code when no session lock is active
		const autoAtt = await apiJson("/api/attendance/check-in", {
			method: "POST",
			token: sToken3,
			body: { access_code: "" },
		});
		expect(autoAtt.status).toBe(200);
		expect((autoAtt.data as { attendance: { verified_code: string } }).attendance.verified_code).toBe("AUTO");

		const sess1 = await apiJson("/api/admin/attendance/session", {
			method: "POST",
			token: aToken,
			body: { batch_id: batch1Id, access_code: "4821" },
		});
		expect(sess1.status).toBe(201);
		expect(
			(
				await apiJson("/api/attendance/check-in", {
					method: "POST",
					token: sToken3,
					body: { access_code: "9999" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/attendance/check-in", {
					method: "POST",
					token: sToken3,
					body: { access_code: "4821" },
				})
			).status,
		).toBe(200);
		expect(
			(
				await apiJson("/api/admin/attendance/session", {
					method: "POST",
					token: aToken,
					body: { batch_id: batch1Id, access_code: "7799" },
				})
			).status,
		).toBe(201);
		expect(
			(
				await apiJson("/api/attendance/check-out", {
					method: "POST",
					token: sToken3,
					body: { access_code: "4821" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await apiJson("/api/attendance/check-out", {
					method: "POST",
					token: sToken3,
					body: { access_code: "7799" },
				})
			).status,
		).toBe(200);
		const attAdminList = await apiJson(`/api/admin/attendance?batch_id=${batch1Id}`, { token: aToken });
		expect(attAdminList.status).toBe(200);
		expect((attAdminList.data as { attendance: unknown[] }).attendance.length).toBeGreaterThanOrEqual(1);

		// Strict Classroom Attendance Policy: Closed Session, GPS Geofence (50m vs 150m away), and Device Lock
		const polRes = await apiJson("/api/admin/attendance/policy", {
			method: "POST",
			token: aToken,
			body: {
				batch_id: batch1Id,
				require_active_session: true,
				require_device_lock: true,
				center_lat: 23.8103,
				center_lng: 90.4125,
				radius_m: 50,
			},
		});
		expect(polRes.status).toBe(200);
		expect((await apiJson("/api/admin/attendance/session", { method: "POST", token: aToken, body: { batch_id: batch1Id, mode: "close" } })).status).toBe(200);
		expect((await apiJson("/api/attendance/check-in", { method: "POST", token: sToken3, body: { access_code: "7799", device_id: "dev-stu-3", lat: 23.8103, lng: 90.4125 } })).status).toBe(403);

		const sessTimed = await apiJson("/api/admin/attendance/session", {
			method: "POST",
			token: aToken,
			body: { batch_id: batch1Id, access_code: "5566", duration_minutes: 10 },
		});
		expect(sessTimed.status).toBe(201);
		expect((sessTimed.data as { expires_at: string }).expires_at).toBeTruthy();

		// Missing GPS -> 403; ~150m away -> 403
		expect((await apiJson("/api/attendance/check-in", { method: "POST", token: sToken3, body: { access_code: "5566", device_id: "dev-stu-3" } })).status).toBe(403);
		expect((await apiJson("/api/attendance/check-in", { method: "POST", token: sToken3, body: { access_code: "5566", device_id: "dev-stu-3", lat: 23.81165, lng: 90.4125 } })).status).toBe(403);

		// Inside 50m with device_id -> 200
		expect((await apiJson("/api/attendance/check-in", { method: "POST", token: sToken3, body: { access_code: "5566", device_id: "dev-stu-3", lat: 23.8104, lng: 90.4125 } })).status).toBe(200);
		// Another student cannot reuse the same device_id on the same day -> 403
		const demoLogin = await apiJson("/api/auth/login", { method: "POST", body: { contact: "01700000001", password: "123456" } });
		const demoTok = (demoLogin.data as { token: string }).token;
		expect((await apiJson("/api/attendance/check-in", { method: "POST", token: demoTok, body: { access_code: "5566", device_id: "dev-stu-3", lat: 23.8104, lng: 90.4125 } })).status).toBe(403);
		// Student 3 cannot check-out from a different device -> 403, but succeeds from dev-stu-3 -> 200
		expect((await apiJson("/api/attendance/check-out", { method: "POST", token: sToken3, body: { access_code: "5566", device_id: "dev-other", lat: 23.8104, lng: 90.4125 } })).status).toBe(403);
		expect((await apiJson("/api/attendance/check-out", { method: "POST", token: sToken3, body: { access_code: "5566", device_id: "dev-stu-3", lat: 23.8104, lng: 90.4125 } })).status).toBe(200);
		expect((await apiJson(`/api/admin/students/${sid}/reset-device`, { method: "POST", token: aToken, body: {} })).status).toBe(200);

		const allStuRes = await apiJson("/api/resources", { token: sToken3 });
		expect(
			(allStuRes.data as { resources: Array<{ title_bn: string }> }).resources.some((r) =>
				r.title_bn.includes("শায়খ আহমাদুল্লাহ"),
			),
		).toBe(true);

		expect(
			(
				await apiJson("/api/admin/users", {
					method: "POST",
					token: scholarToken,
					body: { name: "Fake Adm", contact: "fakeadm@gmail.com", password: "pass12", role: "admin" },
				})
			).status,
		).toBe(403);
		const cuRes = await apiJson("/api/admin/users", {
			method: "POST",
			token: aToken,
			body: { name: "Second Admin", roll: "ADM-02", contact: "adm2@gmail.com", password: "adm2pass", role: "admin" },
		});
		expect(cuRes.status).toBe(201);
		const adm2Login = await apiJson("/api/auth/login", {
			method: "POST",
			body: { contact: "adm2@gmail.com", password: "adm2pass" },
		});
		expect(adm2Login.status).toBe(200);
		expect((adm2Login.data as { user: { role: string } }).user.role).toBe("admin");

		// TTS + Qari/Dua audio validation + clean Duas + admin notices + Zakat live Nisab
		expect((await apiJson("/api/tts?q=")).status).toBe(400);
		expect((await apiJson("/api/qari-audio?qari=unknown&surah=1&ayah=1")).status).toBe(400);
		expect((await apiJson("/api/qari-audio?qari=husary&surah=115&ayah=1")).status).toBe(400);
		expect((await apiJson("/api/dua-audio?id=0")).status).toBe(400);
		expect((await apiJson("/api/dua-audio?id=301")).status).toBe(400);

		const duasCleanRes = await apiJson("/api/duas");
		expect(duasCleanRes.status).toBe(200);
		const duasList = (duasCleanRes.data as { duas: Array<{ arabic_text: string }> }).duas;
		expect(duasList.length).toBeGreaterThanOrEqual(12);
		expect(duasList[0]!.arabic_text).toContain("فَاغْفِرْ لِيْ");
		expect(duasList[1]!.arabic_text).not.toContain("(৩ বার)");
		expect(duasList[3]!.arabic_text).toContain("أَطْعَمَنِيْ");

		const b2Notice = await apiJson("/api/admin/notices", {
			method: "POST",
			token: aToken,
			body: { batch_id: batch2Id, title_bn: "ব্যাচ ২ নোটিশ", body_bn: "বিস্তারিত" },
		});
		expect(b2Notice.status).toBe(201);
		const b2NoticeId = (b2Notice.data as { id: number }).id;
		const admNotices = await apiJson("/api/notices", { token: aToken });
		expect(admNotices.status).toBe(200);
		expect((admNotices.data as { notices: Array<{ id: number }> }).notices.some((n) => n.id === b2NoticeId)).toBe(true);
		expect((await apiJson(`/api/admin/notices/${b2NoticeId}`, { method: "DELETE", token: aToken })).status).toBe(200);

		const nisabRes = await apiJson("/api/zakat/nisab");
		expect(nisabRes.status).toBe(200);
		expect((nisabRes.data as { silver_595g_bdt: number }).silver_595g_bdt).toBeGreaterThan(0);
		expect((nisabRes.data as { gold_87g_bdt: number }).gold_87g_bdt).toBeGreaterThan(0);

		// Syllabus Lock / Unlock / Delete / PDF protection E2E
		const sylStuInit = await apiJson("/api/syllabus");
		expect(sylStuInit.status).toBe(200);
		expect((sylStuInit.data as { items: unknown[] }).items.length).toBe(0);

		const sylAdmAll = await apiJson("/api/admin/syllabus", { token: aToken });
		expect(sylAdmAll.status).toBe(200);
		const admSylItems = (sylAdmAll.data as { items: Array<{ id: number; division: string; folder_name: string; pdf_path: string }> }).items;
		expect(admSylItems.length).toBeGreaterThanOrEqual(173);
		const firstGen = admSylItems.find((x) => x.division === "general")!;
		expect((await apiJson("/api/syllabus-pdf")).status).toBe(400);
		// Locked PDF blocked for students (403), allowed for admin preview (200)
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`)).status).toBe(403);
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`, { token: aToken })).status).toBe(200);

		// Unlock whole folder, verify student sees it and can open PDF, then re-lock
		const unlockFolderRes = await apiJson("/api/admin/syllabus/lock", {
			method: "POST",
			token: aToken,
			body: { division: "general", folder_name: firstGen.folder_name, is_locked: 0 },
		});
		expect(unlockFolderRes.status).toBe(200);
		const sylStuUnlocked = await apiJson("/api/syllabus?division=general");
		expect(sylStuUnlocked.status).toBe(200);
		expect((sylStuUnlocked.data as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`)).status).toBe(200);

		const relockRes = await apiJson("/api/admin/syllabus/lock", {
			method: "POST",
			token: aToken,
			body: { id: firstGen.id, is_locked: 1 },
		});
		expect(relockRes.status).toBe(200);
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`)).status).toBe(403);
		// Batch-specific unlock: Batch 1 student sees it, Batch 2 student blocked (403)
		const b1Unlock = await apiJson("/api/admin/syllabus/lock", {
			method: "POST",
			token: aToken,
			body: { id: firstGen.id, batch_id: batch1Id, is_locked: 0 },
		});
		expect(b1Unlock.status).toBe(200);
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`, { token: sToken3 })).status).toBe(200);
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`, { token: b2Token })).status).toBe(403);
		expect(((await apiJson("/api/syllabus", { token: sToken3 })).data as { items: unknown[] }).items.length).toBe(1);
		expect(((await apiJson("/api/syllabus", { token: b2Token })).data as { items: unknown[] }).items.length).toBe(0);
		// Reset lock for all batches
		await apiJson("/api/admin/syllabus/lock", {
			method: "POST",
			token: aToken,
			body: { all: true, batch_id: 0, is_locked: 1 },
		});
		expect((await apiJson(`/api/syllabus-pdf?path=${encodeURIComponent(firstGen.pdf_path)}`, { token: sToken3 })).status).toBe(403);
		expect((await apiJson("/api/syllabus-pdf?path=nonexistent.pdf", { token: aToken })).status).toBe(404);

		const attBeforeReset = await apiJson("/api/attendance/today", { token: sToken3 });
		expect(attBeforeReset.status).toBe(200);
		expect((attBeforeReset.data as { attendance: unknown }).attendance).not.toBeNull();
		expect(
			(await apiJson(`/api/admin/students/${sid}/reset-data`, { method: "POST", token: aToken, body: {} }))
				.status,
		).toBe(200);
		const inspAfterReset = await apiJson(`/api/admin/students/${sid}`, { token: aToken });
		expect(inspAfterReset.status).toBe(200);
		expect((inspAfterReset.data as { prayers: unknown[] }).prayers.length).toBe(0);
		const attAfterReset = await apiJson("/api/attendance/today", { token: sToken3 });
		expect(attAfterReset.status).toBe(200);
		expect((attAfterReset.data as { attendance: unknown }).attendance).toBeNull();

		expect((await apiJson(`/api/admin/students/${sid}`, { method: "DELETE", token: scholarToken })).status).toBe(403);
		expect((await apiJson(`/api/admin/students/${sid}`, { method: "DELETE", token: aToken })).status).toBe(200);
		expect((await apiJson(`/api/admin/students/${sid}`, { token: aToken })).status).toBe(404);
	});
});
