import type { Metadata } from "next";
import { SITE_NAME } from "./config";

/** Search results cut titles at about this many characters. */
const TITLE_MAX = 60;

/** Adds the brand to a title when it is missing and there is room for it. */
function fullTitle(title: string): string {
  const branded = `${title} | ${SITE_NAME}`;
  return title.includes(SITE_NAME) || branded.length > TITLE_MAX ? title : branded;
}

interface PageMeta {
  title: string;
  description: string;
  path: string;
  /** ISO date, for blog posts. */
  published?: string;
  /** The route has its own opengraph-image file, which Next adds itself. */
  ownImage?: boolean;
}

/**
 * Title, description, canonical and social tags for one public page. Next
 * replaces `openGraph` whole instead of merging it, so every page sets all of it.
 */
export function pageMeta({ title, description, path, published, ownImage }: PageMeta): Metadata {
  return {
    title: { absolute: fullTitle(title) },
    description,
    alternates: { canonical: path },
    openGraph: {
      title,
      description,
      url: path,
      siteName: SITE_NAME,
      ...(published ? { type: "article" as const, publishedTime: published } : { type: "website" as const }),
      ...(ownImage ? {} : { images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: SITE_NAME }] }),
    },
    twitter: { card: "summary_large_image", title, description },
  };
}
