import { notFound } from "next/navigation";
import { TOOLS, getTool } from "@/lib/site/tools";
import { CARD_SIZE, socialCard } from "@/lib/site/socialCard";

export const size = CARD_SIZE;
export const contentType = "image/png";

export function generateStaticParams() {
  return TOOLS.map((x) => ({ slug: x.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const item = getTool((await params).slug);
  if (!item) notFound();
  return socialCard("Free tool", item.title);
}
