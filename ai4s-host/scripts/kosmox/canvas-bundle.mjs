// Expose one verified offline build of the native Work board to both Vite modes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const resources = resolve(root, "runtime/canvas");
const brand = resolve(root, "apps/desktop/public");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const build = JSON.parse(readFileSync(resolve(resources, "manifest.json"), "utf8"));

function verified(file, expected) {
  const bytes = readFileSync(resolve(resources, file));
  if (sha256(bytes) !== expected) throw new Error("Canvas asset checksum mismatch: " + file);
  return bytes;
}

function fromTar(archive) {
  // Upstream publishes regular files and directories in a pinned Unix tar.
  const tar = gunzipSync(archive, { maxOutputLength: 96 * 1024 * 1024 });
  const files = new Map();
  for (let pos = 0; pos + 512 <= tar.length;) {
    const header = tar.subarray(pos, pos + 512);
    pos += 512;
    if (header.every((byte) => byte === 0)) break;
    const field = (start, end) => header.subarray(start, end).toString().split("\0")[0];
    const name = field(0, 100).replace(/^\.\//, "");
    const size = Number.parseInt(field(124, 136).trim(), 8);
    const type = header[156];
    if (!Number.isSafeInteger(size) || size < 0 || size > tar.length - pos) throw new Error("Invalid canvas tar size");
    if (type !== 53) {
      if ((type !== 48 && type !== 0) || field(345, 500) || !/^[a-zA-Z0-9._/-]+$/.test(name) ||
          name.split("/").some((part) => !part || part === "." || part === "..") || files.has(name)) {
        throw new Error("Invalid canvas tar entry");
      }
      files.set(name, tar.subarray(pos, pos + size));
    }
    pos += Math.ceil(size / 512) * 512;
  }
  if (files.size !== build.entries) throw new Error("Incomplete canvas archive");
  return files;
}

function entryTitle(bytes, original, replacement) {
  const source = bytes.toString("utf8");
  if (source.split(original).length !== 2) throw new Error("Canvas HTML entry changed");
  return Buffer.from(source.replace(original, replacement));
}

export function canvasFiles() {
  verified(build.sourceOverlay, build.overlaySha256);
  verified(build.readerOverlay, build.readerOverlaySha256);
  const upstream = fromTar(verified("board.tar.gz", build.archiveSha256));
  const files = new Map([...upstream].filter(([name]) => /^(assets|animations|mini-app)\//.test(name)));
  // Application HTML owns chrome. Keep the compiled renderer, locale tables,
  // authored documents, legacy RPC names, and export filenames byte-identical.
  const entry = entryTitle(upstream.get("board.html"), "<title>Dim0 · KosmoX</title>",
    '<title>KosmoX Canvas</title><link rel="icon" href="./brand/favicon.svg" type="image/svg+xml">');
  files.set("index.html", entry);
  files.set("board.html", entry);
  // The original Work board keeps its entry, wire protocol and renderer. The
  // project entry adds a small adapter to the pinned build's store accessor.
  const boardAsset = "assets/board-B7ZWykeA.js";
  const bundle = upstream.get(boardAsset);
  if (!bundle || sha256(bundle) !== "30b615ef7b68ffd031ac6645643b7c3a8f815714065a32a891d927c6cf16c2fb") {
    throw new Error("Revalidate the project viewport adapter against the new Dim0 renderer.");
  }
  files.set(boardAsset, Buffer.concat([bundle, Buffer.from("\nexport {Cs as getProjectCanvasStore};\n")]));
  files.set("project-viewport.js", readFileSync(resolve(resources,"project-viewport.js")));
  files.set("project.html", entryTitle(entry, "</head>", '<script type="module" src="./project-viewport.js"></script></head>'));
  files.set("mini-app/index.html", entryTitle(files.get("mini-app/index.html"), "<title>Mini-app runtime</title>",
    '<title>KosmoX · Mini-app</title><link rel="icon" href="../brand/favicon.svg" type="image/svg+xml">'));
  files.set("brand/favicon.svg", readFileSync(resolve(brand, "favicon.svg")));
  for (const [file, digest] of Object.entries(build.notices)) files.set(file, verified(file, digest));
  return files;
}

const mime = {
  html: "text/html;charset=utf-8", js: "application/javascript;charset=utf-8",
  css: "text/css;charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2",
  woff: "font/woff", ttf: "font/ttf", lottie: "application/zip", txt: "text/plain;charset=utf-8"
};

export function kosmoxCanvas() {
  let files;
  const assets = () => files ??= canvasFiles();
  return {
    name: "kosmox-work-canvas",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        if (!path.startsWith("/dim0/")) return next();
        const name = path.slice("/dim0/".length) || "index.html";
        const content = assets().get(name);
        if (!content || (req.method !== "GET" && req.method !== "HEAD")) {
          res.statusCode = !content ? 404 : 405;
          res.end();
          return;
        }
        res.setHeader("Content-Type", mime[name.split(".").pop()] ?? "application/octet-stream");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.end(req.method === "HEAD" ? undefined : content);
      });
    },
    generateBundle() {
      for (const [name, source] of assets()) this.emitFile({type: "asset", fileName: "dim0/" + name, source});
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "--verify-dist" || !process.argv[3]) throw new Error("Expected --verify-dist <desktop dist>");
  const distribution = resolve(process.argv[3], "dim0");
  for (const [name, bytes] of canvasFiles()) {
    if (!readFileSync(resolve(distribution, name)).equals(bytes)) throw new Error("Rebuild the desktop canvas: " + name);
  }
  console.log("Work canvas verified in the desktop distribution");
}
