/** Package-asset export conventions shared by repository gates and bundle tests. */
import { createHash } from 'node:crypto'

/** Export key that publishes a client package's built asset directory. */
export const PACKAGE_ASSET_EXPORT = './assets/*'

/** Export target shared by client packages that publish package assets. */
export const PACKAGE_ASSET_EXPORT_TARGET = './lib/assets/*'

/** Package files entry that publishes the built asset directory. */
export const PACKAGE_ASSET_FILES_ENTRY = 'lib/assets'

/** Supported package-asset extensions and their media types. */
export const PACKAGE_ASSET_MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
])

/**
 * Content revision embedded in a package-asset file name.
 * @param bytes - Complete asset bytes.
 * @returns The first 12 hexadecimal characters of the SHA-1 digest.
 */
export function packageAssetRevision(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex').slice(0, 12)
}
