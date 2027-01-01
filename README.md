# portfolio-assets

Images and videos for my portfolio.

## Add photos

**Once this clone is set up, just drag, stage, commit and push.** No watcher or conversion command is needed.

1. Copy your photos into the folder where you want them, such as `life/`. Keep the originals somewhere outside this repo.
2. Stage the photos you want to include.
3. Commit normally. Git automatically converts each staged JPG, JPEG or PNG to a single WebP in the same folder and removes the source copy.
4. Push as usual. Use the new `.webp` filename when linking to the photo.

For example, stage `life/beach.jpg` and the commit will contain only `life/beach.webp`. If the portfolio already links to the old filename, update that link separately.

The hook corrects orientation, preserves resolution and removes embedded metadata including GPS coordinates. It also cleans staged WebPs that contain metadata and leaves clean WebPs alone. It creates no thumbnails.

**Commit locally with Git hooks enabled.** Uploading through the GitHub website skips conversion and metadata removal.

## One-time setup for a fresh clone

With Git and Node.js 24 installed, open a terminal in `portfolio-assets` and run this once per clone.

```sh
npm ci
```

This installs Sharp and enables the Git pre-commit hook. You can close the terminal afterward. Restarting your computer does not require another setup.

## If a commit stops

- **An image changed after staging.** Review the edits and stage the complete file again.
- **The WebP filename already exists.** Rename the incoming photo to avoid overwriting the existing file.
- **An image is invalid or animated.** Replace it with a valid still image or unstage it.

If conversion fails, the hook restores the originals. If you cancel the commit after conversion succeeds, the WebPs stay staged for your next commit.

## Privacy

Staging a photo can leave a copy in Git's local storage. Conversion does not erase previous commits or hide locations visible in filenames or photos.

## Tests

Run `npm test` to check the hook using a temporary Git staging area.
