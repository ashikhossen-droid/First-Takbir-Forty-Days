import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const cfAssetsDir = path.join(rootDir, ".cloudflare", "output", "v1", "workers", "default", "assets");
const cfWorkerBundle = path.join(rootDir, ".cloudflare", "output", "v1", "workers", "default", "bundle", "index.js");
const pagesDistDir = path.join(rootDir, ".pages-dist");

if (!fs.existsSync(cfAssetsDir) || !fs.existsSync(cfWorkerBundle)) {
	throw new Error("Missing .cloudflare/output build artifacts. Run `cf build` first.");
}

fs.rmSync(pagesDistDir, { recursive: true, force: true });
fs.mkdirSync(pagesDistDir, { recursive: true });

fs.cpSync(cfAssetsDir, pagesDistDir, { recursive: true });
fs.copyFileSync(cfWorkerBundle, path.join(pagesDistDir, "_worker.js"));

const routesConfig = {
	version: 1,
	include: ["/api/*", "/favicon.ico"],
	exclude: [],
};
fs.writeFileSync(path.join(pagesDistDir, "_routes.json"), JSON.stringify(routesConfig, null, 2) + "\n", "utf8");

console.log(`Prepared Cloudflare Pages output in cf-app/.pages-dist (_worker.js + _routes.json + static assets)`);
