import type { NextConfig } from "next";

if (process.env.NODE_ENV === "production" && process.env.NEXT_PUBLIC_DATA_MODE !== "supabase" && process.env.ALLOW_DEMO_BUILD !== "true") {
  throw new Error(
    "Refusing to build: NEXT_PUBLIC_DATA_MODE is not 'supabase' and ALLOW_DEMO_BUILD is not set. " +
      "Set NEXT_PUBLIC_DATA_MODE=supabase for a real build, or ALLOW_DEMO_BUILD=true to intentionally ship a demo build.",
  );
}

const nextConfig: NextConfig = {
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [{ protocol: "https", hostname: "images.unsplash.com" }],
  },
};

export default nextConfig;
