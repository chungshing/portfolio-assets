import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  openSync,
  closeSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import sharp from "sharp";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";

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

const video = /\.(mp4|mov|m4v|3gp|3g2|3gpp|3gp2)$/i;

function cleanVideo(path) {
  const source = resolve(path);
  const dir = mkdtempSync(join(tmpdir(), "portfolio-video-"));
  const output = join(dir, "clean" + extname(path));
  const exif = (...args) =>
    execFileSync("exiftool", args, { encoding: "utf8" });
  try {
    // Edit container tags only. ExifTool leaves the encoded media data intact.
    exif("-all=", "-QuickTime:Time:All=", "-o", output, source);
    const settings = [
      "ImageDataHash",
      "Duration",
      "ImageSize",
      "VideoFrameRate",
      "AudioSampleRate",
      "Rotation",
    ];
    const [before, after] = JSON.parse(
      exif(
        "-j",
        "-n",
        "-ee",
        "-api",
        "ImageHashType=SHA256",
        ...settings.map((key) => "-" + key),
        "-GPS*",
        "-Location*",
        "-XMPToolkit",
        "-Error",
        source,
        output,
      ),
    );
    if (
      !before?.ImageDataHash ||
      !after ||
      before.Error ||
      after.Error ||
      settings.some((key) => before[key] !== after[key])
    ) {
      throw new Error(
        "Could not verify unchanged video data and playback settings",
      );
    }
    if (
      Object.keys(after).some((key) => /^(GPS|Location|XMPToolkit)/i.test(key))
    )
      throw new Error(
        "Location or XMP metadata remains in video. Review before publishing.",
      );
    if (git("diff", "--name-only", "--", path))
      throw new Error("Video changed during cleanup");
    const bytes = readFileSync(output);
    if (!bytes.equals(readFileSync(source))) return bytes;
  } catch (error) {
    if (error.code === "ENOENT")
      throw new Error("Install ExifTool and add it to PATH to clean videos");
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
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
  .filter((path) => video.test(path) || /\.(jpe?g|png|webp)$/i.test(path));
const changes = [];
let current;
try {
  for (const path of paths) {
    current = path;
    const output = path.replace(/\.jpe?g$|\.png$/i, ".webp");
    if (!lstatSync(path).isFile() || git("diff", "--name-only", "--", path))
      throw new Error("Stage the complete file before committing");
    if (
      path !== output &&
      (existsSync(output) || git("ls-files", "--", output))
    )
      throw new Error("Output already exists: " + output);
    const bytes = video.test(path) ? cleanVideo(path) : await convert(path);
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
