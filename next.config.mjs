/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    // Thumbnails come from many different CDNs; we render them with plain <img>.
    unoptimized: true,
  },
};

export default nextConfig;
