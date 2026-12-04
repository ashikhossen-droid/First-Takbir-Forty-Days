import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "first-takbir-forty-days",
		compatibilityDate: "2026-11-27",
		entrypoint,
		assets: {
			htmlHandling: "auto-trailing-slash",
			notFoundHandling: "none",
			runWorkerFirst: ["/api/*", "/favicon.ico"],
		},
		env: {
			ASSETS: bindings.assets(),
			DB: bindings.d1({ name: "first-takbir-db" }),
		},
	},
});
