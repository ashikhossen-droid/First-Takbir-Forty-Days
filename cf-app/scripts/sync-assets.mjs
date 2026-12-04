import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(appRoot, "..");

const frontendDir = path.join(repoRoot, "frontend");
const adminDir = path.join(repoRoot, "admin-panel");
const publicDir = path.join(appRoot, "public");
const publicAdminDir = path.join(publicDir, "admin");

function ensureExists(dirPath, label) {
	if (!fs.existsSync(dirPath)) {
		throw new Error(`Missing ${label} directory at ${dirPath}`);
	}
}

function copyDirRecursive(srcDir, destDir) {
	fs.mkdirSync(destDir, { recursive: true });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const srcPath = path.join(srcDir, entry.name);
		const destPath = path.join(destDir, entry.name);
		if (entry.isDirectory()) {
			copyDirRecursive(srcPath, destPath);
		} else if (entry.isFile()) {
			fs.copyFileSync(srcPath, destPath);
		}
	}
}

ensureExists(frontendDir, "frontend");
ensureExists(adminDir, "admin-panel");

fs.rmSync(publicDir, { recursive: true, force: true });
copyDirRecursive(frontendDir, publicDir);
copyDirRecursive(adminDir, publicAdminDir);

console.log(`Synced static assets into ${publicDir} (and ${publicAdminDir})`);
