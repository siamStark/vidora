import "./globals.css";

export const metadata = {
  icons: { icon: "/favicon.svg" },
  title: "Vidora — Video & Playlist Downloader (Full HD / 2K / 4K)",
  description:
    "Paste a video or YouTube playlist link, choose quality up to 4K (2160p), 2K (1440p), Full HD (1080p) or MP3, and download. Playlist items download one by one.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
