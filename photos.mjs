import { execFileSync } from "node:child_process";
import {
  existsSync,
  openSync,
  closeSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import sharp from "sharp";

function git(...args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8",
  });
}

async function convert(path) {
  const source = readFileSync(path);
  const image = sharp(source, { failOn: "warning" });
  const meta = await image.metadata();
  if (!["jpeg", "png", "webp"].includes(meta.format) || meta.pages > 1)
    throw new Error("Expected a still JPEG, PNG or WebP");
  // Preserve clean WebPs on retries. Sharp strips metadata by default when encoding.
  if (
    meta.format === "webp" &&
    /\.webp$/i.test(path) &&
    !meta.exif &&
    !meta.icc &&
    !meta.iptc &&
    !meta.xmp
  )
    return;
  const bytes = await image.autoOrient().webp({ quality: 85 }).toBuffer();
  const result = await sharp(bytes).metadata();
  if (
    result.format !== "webp" ||
    result.exif ||
    result.icc ||
    result.xmp ||
    result.iptc
  )
    throw new Error("Could not verify metadata removal");
  if (!source.equals(readFileSync(path)))
    throw new Error("Changed during conversion");
  return bytes;
}

const paths = git(
  "diff",
  "--cached",
  "--name-only",
  "--no-renames",
  "--diff-filter=AMT",
  "-z",
)
  .split("\0")
  .filter((path) => /\.(jpe?g|png|webp)$/i.test(path));
const changes = [];
let current;
try {
  for (const path of paths) {
    current = path;
    const output = path.replace(/\.jpe?g$|\.png$/i, ".webp");
    if (!lstatSync(path).isFile() || git("diff", "--name-only", "--", path))
      throw new Error("Stage the complete image before committing");
    if (
      path !== output &&
      (existsSync(output) || git("ls-files", "--", output))
    )
      throw new Error("Output already exists: " + output);
    const bytes = await convert(path);
    if (!bytes) continue;
    // Keep recoverable originals until Git has accepted the whole batch.
    const backup = path + "." + process.pid + ".tmp";
    if (existsSync(backup)) throw new Error("Temporary file already exists");
    renameSync(path, backup);
    const change = { path, output, backup, created: false };
    changes.push(change);
    const fd = openSync(output, "wx");
    change.created = true;
    try {
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
  }
  if (changes.length) {
    const files = changes.flatMap(({ path, output }) => [path, output]);
    git("add", "-A", "--", ...new Set(files));
  }
} catch (error) {
  for (const { path, output, backup, created } of changes.reverse()) {
    if (created) unlinkSync(output);
    renameSync(backup, path);
  }
  console.error(current, error.message);
  process.exit(1);
}
for (const { path, output, backup } of changes) {
  unlinkSync(backup);
  console.log(path, "->", output);
}
