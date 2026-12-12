import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const seedTsPath = path.join(rootDir, "src", "syllabus-seed.ts");
const sourceBaseDir = "/home/don01/Genarel Pdf 4212";
const cacheDir = path.join(rootDir, ".cache", "syllabus-compressed");
const outDir = path.join(rootDir, "public", "syllabus-pdfs");
const maxBytes = 24 * 1024 * 1024;
const chunkBytes = 19 * 1024 * 1024;

const seedText = fs.readFileSync(seedTsPath, "utf8");
const match = seedText.match(/SYLLABUS_ASSET_MAP:\s*Record<string,\s*string>\s*=\s*(\{[\s\S]*?\});/);
if (!match) {
	throw new Error("Could not parse SYLLABUS_ASSET_MAP from src/syllabus-seed.ts");
}
const assetMap = JSON.parse(match[1]);

const chunkMatch = seedText.match(/SYLLABUS_CHUNKED_ASSETS:\s*Record<string,\s*\{\s*size:\s*number;\s*parts:\s*string\[\]\s*\}>\s*=\s*(\{[\s\S]*?\});/);
const chunkedSpec = chunkMatch ? JSON.parse(chunkMatch[1]) : {};

fs.mkdirSync(cacheDir, { recursive: true });
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

let directCount = 0;
let compressedCount = 0;
let chunkedCount = 0;

function splitIntoChunks(srcPath, assetName, expectedParts) {
	const buf = fs.readFileSync(srcPath);
	const base = assetName.replace(/\.pdf$/i, "");
	for (let offset = 0, partIdx = 0; offset < buf.length; offset += chunkBytes, partIdx++) {
		const slice = buf.subarray(offset, Math.min(offset + chunkBytes, buf.length));
		const partName = expectedParts?.[partIdx] || `${base}.part${partIdx}.bin`;
		fs.writeFileSync(path.join(outDir, partName), slice);
	}
	chunkedCount++;
}

for (const [relPath, assetName] of Object.entries(assetMap)) {
	const src = path.join(sourceBaseDir, relPath);
	const dest = path.join(outDir, assetName);
	if (!fs.existsSync(src)) {
		throw new Error(`Missing source PDF: ${src}`);
	}
	const size = fs.statSync(src).size;
	if (chunkedSpec[relPath]) {
		splitIntoChunks(src, assetName, chunkedSpec[relPath].parts);
	} else if (size <= maxBytes) {
		fs.copyFileSync(src, dest);
		directCount++;
	} else {
		const cached = path.join(cacheDir, assetName);
		if (!fs.existsSync(cached)) {
			console.log(`Compressing ${(size / (1024 * 1024)).toFixed(2)} MB -> ${assetName}...`);
			execFileSync(
				"gs",
				[
					"-sDEVICE=pdfwrite",
					"-dCompatibilityLevel=1.4",
					"-dPDFSETTINGS=/ebook",
					"-dNOPAUSE",
					"-dQUIET",
					"-dBATCH",
					`-sOutputFile=${cached}`,
					src,
				],
				{ stdio: "inherit" },
			);
		}
		if (fs.statSync(cached).size <= maxBytes) {
			fs.copyFileSync(cached, dest);
			compressedCount++;
		} else {
			splitIntoChunks(src, assetName, null);
		}
	}
}

console.log(
	`Staged ${directCount + compressedCount} single PDFs (${directCount} direct, ${compressedCount} compressed) + ${chunkedCount} chunked PDF(s)`,
);
