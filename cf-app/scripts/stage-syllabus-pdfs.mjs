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

fs.mkdirSync(cacheDir, { recursive: true });
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

let directCount = 0;
let compressedCount = 0;
const chunkedManifest = {};

function splitIntoChunks(srcPath, assetName, relPath) {
	const buf = fs.readFileSync(srcPath);
	const base = assetName.replace(/\.pdf$/i, "");
	const parts = [];
	for (let offset = 0, partIdx = 0; offset < buf.length; offset += chunkBytes, partIdx++) {
		const slice = buf.subarray(offset, Math.min(offset + chunkBytes, buf.length));
		const partName = `${base}.part${partIdx}.bin`;
		fs.writeFileSync(path.join(outDir, partName), slice);
		parts.push(partName);
	}
	chunkedManifest[relPath] = { size: buf.length, parts };
	console.log(`Split ${(buf.length / (1024 * 1024)).toFixed(2)} MB -> ${parts.join(", ")}`);
}

for (const [relPath, assetName] of Object.entries(assetMap)) {
	const src = path.join(sourceBaseDir, relPath);
	const dest = path.join(outDir, assetName);
	if (!fs.existsSync(src)) {
		throw new Error(`Missing source PDF: ${src}`);
	}
	const size = fs.statSync(src).size;
	if (size <= maxBytes) {
		fs.copyFileSync(src, dest);
		directCount++;
	} else if (assetName === "p145.pdf") {
		// 600dpi JBIG2 book expands under Ghostscript re-encoding; split losslessly into <20 MiB chunks
		splitIntoChunks(src, assetName, relPath);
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
			splitIntoChunks(src, assetName, relPath);
		}
	}
}

fs.writeFileSync(
	path.join(cacheDir, "chunked-manifest.json"),
	JSON.stringify(chunkedManifest, null, 2),
	"utf8",
);
console.log(
	`Staged ${directCount + compressedCount} single PDFs (${directCount} direct, ${compressedCount} compressed) + ${Object.keys(chunkedManifest).length} chunked PDF(s)`,
);
