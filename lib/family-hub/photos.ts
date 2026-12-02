// Family Hub Phase 2.8 — celebration photo bytes. The database stores only the
// reference (hub_event_photos, repo policy): the JPEG itself lives OUTSIDE the release
// in the per-environment shared directory named by HUB_MEDIA_DIR — the same
// arrangement as PUSH_MEDIA_DIR for Content Push media (lib/agents/content-push-media.ts),
// because releases are immutable and swapped on deploy. Files are named <photo-id>.jpg
// and are served ONLY through the member- and token-gated routes; there is no public
// path to them.
//
// The directory is created on first use (storePhoto mkdirs it) when its parent allows
// that. On the servers the parent (/opt/sparkkindly/shared/media) is root-owned and
// traverse-only, so the per-environment hub directories are provisioned instead
// (deploy/provision/01-base.sh) and HUB_MEDIA_DIR names the environment's own
// directory (deploy/env/*.env.example) — staging and production never share one.
//
// An upload is never trusted: the bytes are decoded with sharp (a file that does not
// decode as JPEG/PNG/WebP is refused, whatever its name or claimed type), EXIF-rotated,
// resized to at most 2048px on the long edge and re-encoded as JPEG — which also
// strips metadata and guarantees the stored bytes are an inert image. Writes go to a
// temporary name and are renamed into place, so a partial file is never served.
// No Next.js imports. Verified by tests/unit/family-hub-celebrations.test.ts.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { EnvLike } from '@/lib/env';

export const MAX_PHOTO_BYTES = 12 * 1024 * 1024; // matches the Content Push image ceiling
export const MAX_PHOTO_EDGE = 2048;

export const hubMediaDir = (env: EnvLike): string =>
  (env.HUB_MEDIA_DIR ?? '').trim() || '/opt/sparkkindly/shared/media/hub';

const PHOTO_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg$/;

export const photoFileName = (photoId: string): string | null => (PHOTO_FILE.test(`${photoId}.jpg`) ? `${photoId}.jpg` : null);

export type ProcessedPhoto = { photoId: string; width: number; height: number };

// Decode, normalise and store one upload under a fresh photo id. Throws Error('not an
// image') for anything that does not decode as an accepted image; filesystem failures
// (an uncreatable or unwritable media directory) throw with their own message, so
// the caller's log can tell an environment failure from a bad upload.
export async function storePhoto(dir: string, bytes: Uint8Array): Promise<ProcessedPhoto> {
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) throw new Error('not an image');
  let meta: { width?: number; height?: number; format?: string };
  try {
    meta = await sharp(bytes).metadata();
  } catch (err) {
    throw new Error(`not an image (${(err as Error).message})`);
  }
  if (!meta.width || !meta.height || !['jpeg', 'png', 'webp'].includes(meta.format ?? '')) throw new Error('not an image');
  const photoId = randomUUID();
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `${photoId}.tmp-${process.pid}-${Date.now().toString(36)}.jpg`);
  const final = path.join(dir, `${photoId}.jpg`);
  try {
    const out = await sharp(bytes)
      .rotate()
      .resize({ width: MAX_PHOTO_EDGE, height: MAX_PHOTO_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toFile(tmp);
    await rename(tmp, final);
    return { photoId, width: out.width, height: out.height };
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function readPhoto(dir: string, photoId: string): Promise<Buffer | null> {
  const name = photoFileName(photoId);
  if (!name) return null;
  try {
    return await readFile(path.join(dir, name));
  } catch {
    return null;
  }
}

export async function deletePhoto(dir: string, photoId: string): Promise<void> {
  const name = photoFileName(photoId);
  if (!name) return;
  await rm(path.join(dir, name), { force: true });
}
