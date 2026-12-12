import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(rootDir, "..");

const frontendDir = path.join(repoDir, "frontend");
const adminDir = path.join(repoDir, "admin-panel");
const publicDir = path.join(rootDir, "public");
const publicAdminDir = path.join(publicDir, "admin");
const syllabusDestDir = path.join(publicDir, "syllabus-pdfs");

function copyDirRecursive(srcDir, destDir) {
	fs.mkdirSync(destDir, { recursive: true });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const srcPath = path.join(srcDir, entry.name);
		const destPath = path.join(destDir, entry.name);
		if (entry.isDirectory()) {
			copyDirRecursive(srcPath, destPath);
		} else if (entry.isFile()) {
			fs.copyFileSync(srcPath, destPath);
		}
	}
}

// Keep staged syllabus-pdfs intact across normal syncs so predeploy/pretest stay fast
if (fs.existsSync(publicDir)) {
	for (const entry of fs.readdirSync(publicDir, { withFileTypes: true })) {
		if (entry.name === "syllabus-pdfs") continue;
		fs.rmSync(path.join(publicDir, entry.name), { recursive: true, force: true });
	}
}
copyDirRecursive(frontendDir, publicDir);
copyDirRecursive(adminDir, publicAdminDir);

console.log(
	`Synced frontend -> ${path.relative(repoDir, publicDir)} and admin-panel -> ${path.relative(repoDir, publicAdminDir)}${fs.existsSync(syllabusDestDir) ? " (preserved syllabus-pdfs/)" : ""}`,
);
