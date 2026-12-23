import { ScrollViewStyleReset } from "expo-router/html";
import type { PropsWithChildren } from "react";

/** Custom web document shell — SeySend metadata, favicon, and PWA manifest. */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
        <ScrollViewStyleReset />
        <title>SeySend</title>
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" type="image/png" href="/favicon.png" />
        <link rel="apple-touch-icon" href="/icon.png" />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#0D1B37" />
        <meta name="application-name" content="SeySend" />
        <meta
          name="description"
          content="SeySend — Business WhatsApp messaging platform by Seyquanta Labs (Pvt) Ltd"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
