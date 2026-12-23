import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

// Phones save where and when a picture was taken inside the file, and
// everything in public/ is served as it is. evidence/ is public on GitHub. Clean a photo with:
//   jpegtran -copy icc -outfile clean.jpg photo.jpg
const HIDDEN_DATA = [
  "Exif\0\0", // JPEG
  "EXIF", // WebP
  "eXIf", // PNG
  "http://ns.adobe.com/xap/", // XMP, any format
  "\xa9xyz", // MP4 location
  "com.apple.quicktime.location",
  "Photoshop 3.0\0", // IPTC
];

test("photos and videos on the site carry no hidden camera data", () => {
  const media = ["public", "evidence"]
    .flatMap((folder) =>
      readdirSync(folder, { recursive: true, encoding: "utf8" }).map((file) =>
        path.join(folder, file),
      ),
    )
    .filter((file) =>
      /\.(jpe?g|png|webp|avif|heic|heif|gif|tiff?|mp4|mov|webm)$/i.test(file),
    );
  expect(media.length).toBeGreaterThan(0);
  const tagged = media.filter((file) => {
    // A TIFF keeps its camera data with no marker to look for, and browsers
    // don't show one anyway.
    if (/\.tiff?$/i.test(file)) return true;
    const bytes = readFileSync(file);
    return HIDDEN_DATA.some((marker) => bytes.includes(marker, 0, "latin1"));
  });
  expect(tagged).toEqual([]);
});
