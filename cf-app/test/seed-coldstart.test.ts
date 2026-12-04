import { SELF } from "cloudflare:test";
import { expect, it } from "vite-plus/test";

it("automatically seeds an empty D1 database on cold start without manual migrations", async () => {
	const batchesRes = await SELF.fetch("https://example.com/api/batches");
	expect(batchesRes.status).toBe(200);
	const batchesJson = (await batchesRes.json()) as { batches: Array<{ id: number }> };
	expect(batchesJson.batches.length).toBeGreaterThanOrEqual(3);

	const duasRes = await SELF.fetch("https://example.com/api/duas");
	expect(duasRes.status).toBe(200);
	const duasJson = (await duasRes.json()) as { duas: unknown[] };
	expect(duasJson.duas.length).toBeGreaterThanOrEqual(9);

	const loginRes = await SELF.fetch("https://example.com/api/auth/login", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ contact: "01700000001", password: "123456" }),
	});
	expect(loginRes.status).toBe(200);
	const loginJson = (await loginRes.json()) as { token: string; user: { role: string } };
	expect(loginJson.token).toBeTruthy();
	expect(loginJson.user.role).toBe("student");
});
