import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

// Exercise the real hook with a disposable index, object store and worktree.
function setup(t) {
  const cwd = mkdtempSync(
    join(import.meta.dirname, "node_modules", "hook-test-"),
  );
  const file = (name) => join(cwd, name);
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  for (const dir of ["image", "life", "objects"]) mkdirSync(file(dir));
  for (const name of ["photos.mjs", ".gitignore"])
    copyFileSync(name, file(name));
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
    encoding: "utf8",
  }).trim();
  const opts = {
    cwd,
    env: {
      ...process.env,
      GIT_DIR: gitDir,
      GIT_WORK_TREE: cwd,
      GIT_INDEX_FILE: file("index"),
      GIT_OBJECT_DIRECTORY: file("objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDir, "objects"),
    },
  };
  const git = (...args) => execFileSync("git", args, opts);
  git("read-tree", "HEAD");
  const hook = () =>
    spawnSync(
      "git",
      [
        "-c",
        "core.hooksPath=" +
          join(import.meta.dirname, ".githooks").replaceAll("\\", "/"),
        "hook",
        "run",
        "pre-commit",
      ],
      { ...opts, encoding: "utf8" },
    );
  return { file, git, hook };
}

test("commit includes only selected photos as single stripped WebPs", async (t) => {
  const { file, git, hook } = setup(t);
  const jpg = await sharp({
    create: { width: 800, height: 400, channels: 3, background: "green" },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "1/1 2/1 3/1" },
    })
    .jpeg()
    .toBuffer();
  writeFileSync(file("life/my trip.jpg"), jpg);
  writeFileSync(file("life/later.jpg"), jpg);
  writeFileSync(file("notes"), "one");
  git("add", "life/my trip.jpg", "notes");
  writeFileSync(file("notes"), "two");
  const result = hook();
  assert.equal(result.status, 0, result.stderr);
  const retry = hook();
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(existsSync(file("life/my trip.jpg")), false);
  assert.ok(existsSync(file("life/later.jpg")));
  assert.equal(git("show", ":notes").toString(), "one");
  assert.equal(git("ls-files", "life/my trip.jpg", "life/later.jpg").length, 0);
  const path = "life/my trip.webp";
  const bytes = git("show", ":" + path);
  assert.deepEqual(bytes, readFileSync(file(path)));
  const m = await sharp(bytes).metadata();
  assert.equal(m.format, "webp");
  assert.ok(!m.exif && !m.xmp && !m.iptc && !m.icc);
  assert.equal(m.width, 400);
  assert.equal(m.height, 800);
  assert.equal(
    git("diff", "--cached", "--name-only", "--", "life").toString().trim(),
    path,
  );
});

test("unstaged edits and invalid photos block the commit and preserve inputs", async (t) => {
  const { file, git, hook } = setup(t);
  const path = "life/incoming.png";
  writeFileSync(file(path), "broken");
  git("add", path);
  const png = await sharp({
    create: { width: 120, height: 120, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  writeFileSync(file(path), png);
  assert.notEqual(hook().status, 0);
  assert.deepEqual(readFileSync(file(path)), png);
  assert.equal(git("show", ":" + path).toString(), "broken");
  writeFileSync(file(path), "broken");
  assert.notEqual(hook().status, 0);
  assert.equal(readFileSync(file(path), "utf8"), "broken");
  writeFileSync(file(path), png);
  git("add", path);
  const result = hook();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(git("show", ":life/incoming.webp").length);
});

test("rejects a filename collision without changing either file", async (t) => {
  const { file, git, hook } = setup(t);
  const bytes = await sharp({
    create: { width: 12, height: 20, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  writeFileSync(file("image/photo.JPG"), bytes);
  writeFileSync(file("image/photo.webp"), "keep");
  git("add", "image/photo.JPG");
  assert.notEqual(hook().status, 0);
  assert.deepEqual(readFileSync(file("image/photo.JPG")), bytes);
  assert.equal(readFileSync(file("image/photo.webp"), "utf8"), "keep");
});

test("strips existing WebP metadata in place without shrinking or repeatedly encoding", async (t) => {
  const { file, git, hook } = setup(t);
  const path = "image/test.webp";
  const source = await sharp({
    create: { width: 2410, height: 120, channels: 3, background: "red" },
  })
    .withMetadata()
    .webp()
    .toBuffer();
  writeFileSync(file(path), source);
  git("add", path);
  const result = hook();
  assert.equal(result.status, 0, result.stderr);
  const bytes = git("show", ":" + path);
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.width, 2410);
  assert.ok(!meta.exif && !meta.icc);
  assert.equal(hook().status, 0);
  assert.deepEqual(git("show", ":" + path), bytes);
});
test("a failed batch restores earlier photos and keeps the original index", async (t) => {
  const { file, git, hook } = setup(t);
  const valid = await sharp({
    create: { width: 30, height: 20, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  writeFileSync(file("a.png"), valid);
  writeFileSync(file("z.jpg"), "incomplete");
  git("add", "a.png", "z.jpg");
  assert.notEqual(hook().status, 0);
  assert.deepEqual(readFileSync(file("a.png")), valid);
  assert.deepEqual(git("show", ":a.png"), valid);
  assert.ok(!existsSync(file("a.webp")));
});

test("video cleanup removes location, attribution and dates without changing streams or rotation", async (t) => {
  const { file, git, hook } = setup(t);
  const path = "life/phone clip.MP4";
  const video = file(path);
  const exif = (...args) =>
    execFileSync("exiftool", [...args, video], { encoding: "utf8" });
  copyFileSync("video/golf.mp4", video);
  exif(
    "-overwrite_original",
    "-XMP:Title=private",
    "-Keys:GPSCoordinates=1 2",
    "-Rotation=90",
    "-TrackCreateDate=2024:02:03 04:05:06",
    "-QuickTime:CreateDate=2024:02:03 04:05:06",
  );
  const tags = () =>
    JSON.parse(
      exif(
        "-j",
        "-n",
        "-ImageDataHash",
        "-Rotation",
        "-Title",
        "-GPSCoordinates",
        "-TrackCreateDate",
        "-CreateDate",
      ),
    )[0];
  const before = tags();
  assert.ok(before.GPSCoordinates && before.ImageDataHash);
  git("add", path);
  const result = hook();
  assert.equal(result.status, 0, result.stderr);
  const after = tags();
  assert.equal(after.GPSCoordinates, undefined);
  assert.equal(after.Title, undefined);
  assert.equal(after.Rotation, 90);
  assert.equal(after.ImageDataHash, before.ImageDataHash);
  assert.doesNotMatch(after.CreateDate + after.TrackCreateDate, /2024/);
  assert.equal(
    git("hash-object", path).toString(),
    git("rev-parse", ":" + path).toString(),
  );
});

test("a broken video blocks commit without deleting the source", (t) => {
  const { file, git, hook } = setup(t);
  writeFileSync(file("broken.mov"), "invalid");
  git("add", "broken.mov");
  assert.notEqual(hook().status, 0);
  assert.equal(readFileSync(file("broken.mov"), "utf8"), "invalid");
});
