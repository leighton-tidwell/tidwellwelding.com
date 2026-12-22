import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

// Phones save where and when a picture was taken inside the file, and
// everything in public/ is served as it is. Clean a photo with:
//   jpegtran -copy icc -outfile clean.jpg photo.jpg
const HIDDEN_DATA = [
  "Exif\0\0", // JPEG
  "EXIF", // WebP
  "eXIf", // PNG
  "http://ns.adobe.com/xap/", // XMP, any format
  "\xa9xyz", // MP4 location
  "com.apple.quicktime.location",
];

test("photos and videos on the site carry no hidden camera data", () => {
  const root = path.resolve("public");
  const media = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.(jpe?g|png|webp|avif|mp4|mov|webm)$/i.test(file),
  );
  expect(media.length).toBeGreaterThan(0);
  const tagged = media.filter((file) => {
    const bytes = readFileSync(path.join(root, file));
    return HIDDEN_DATA.some((marker) => bytes.includes(marker, 0, "latin1"));
  });
  expect(tagged).toEqual([]);
});
