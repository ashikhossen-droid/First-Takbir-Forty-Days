import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

function urlToFsPath(url: URL): string {
	return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
}

export default defineConfig(async () => {
	const migrationsPath = urlToFsPath(new URL("./migrations", import.meta.url));
	const publicDir = urlToFsPath(new URL("./public", import.meta.url));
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
