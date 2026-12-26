import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  themeColor: "#101814",
};

export const metadata: Metadata = {
  title: "StrudelAI | Music workstation",
  description: "AI-assisted live coding, generative neural synthesis, and Strudel music workstation.",
  metadataBase: new URL("https://strudelai.party"),
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "https://strudelai.party/",
    title: "StrudelAI | Music workstation",
    description: "Turn a sentence into live Strudel music. Browser music workstation with Code, Arrange, Garden, DJ mixer, SSNN neural synth, Voice Lab, and AI-powered live coding.",
    images: [
      {
        url: "/static/og-image.png",
        width: 1200,
        height: 630,
        alt: "StrudelAI — Turn a sentence into live Strudel music",
      },
    ],
    siteName: "StrudelAI",
  },
  twitter: {
    card: "summary_large_image",
    title: "StrudelAI | Music workstation",
    description: "Turn a sentence into live Strudel music. Browser music workstation with Code, Arrange, Garden, DJ mixer, SSNN neural synth, Voice Lab, and AI-powered live coding.",
    images: ["/static/og-image.png"],
  },
  icons: {
    icon: "/logo.svg",
    shortcut: "/logo.svg",
    apple: "/logo.svg",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "StrudelAI",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
        suppressHydrationWarning
      >
        <noscript>
          <div style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#101814",
            color: "#eef2eb",
            fontFamily: "system-ui, -apple-system, sans-serif",
            padding: "2rem",
            textAlign: "center",
          }}>
            <div style={{
              maxWidth: "36rem",
              padding: "2rem",
              borderRadius: "12px",
              background: "#18231d",
              border: "1px solid #35483e",
              boxShadow: "0 18px 44px rgba(3, 8, 5, 0.55)",
            }}>
              <h1 style={{ fontSize: "2rem", marginBottom: "1rem", color: "#eef2eb" }}>StrudelAI Music Workstation</h1>
              <p style={{ fontSize: "1.125rem", color: "#b9c8ba", marginBottom: "1.25rem", lineHeight: 1.5 }}>
                AI-powered live coding, generative neural synthesis, and browser-based music creation.
              </p>
              <p style={{ fontSize: "1rem", color: "#8fa293", marginBottom: "1.25rem", lineHeight: 1.5 }}>
                JavaScript is required to run this interactive music workstation.
                Please enable JavaScript in your browser settings to continue.
              </p>
              <a
                href="https://github.com/uset82/StrudelAI"
                style={{ color: "#f6b765", textDecoration: "underline", fontSize: "0.95rem" }}
              >
                Source code (AGPL-3.0)
              </a>
            </div>
          </div>
        </noscript>
        {children}
      </body>
    </html>
  );
}
