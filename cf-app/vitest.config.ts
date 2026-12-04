import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(async () => {
	const migrationsPath = new URL("./migrations", import.meta.url).pathname;
	const publicDir = new URL("./public", import.meta.url).pathname;
	const migrations = await readD1Migrations(migrationsPath);

	return {
		plugins: [
			cloudflareTest({
				config: true,
				miniflare: {
					assets: {
						directory: publicDir,
						binding: "ASSETS",
					},
					bindings: {
						TEST_MIGRATIONS: migrations,
					},
				},
			}),
		],
	};
});
