import type { NextConfig } from 'next'

/**
 * A static export: content is read from the files at build time and nothing
 * from Vandra runs in production. Uploads in public/media are copied as they are.
 */
const nextConfig: NextConfig = {
  output: 'export',
  images: { unoptimized: true },
}

export default nextConfig
