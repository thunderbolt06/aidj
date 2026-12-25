import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found | Everplay" };

const LINKS = [
  { href: "/tools", label: "Free tools" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/blog", label: "Blog" },
];

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-md flex-col justify-center gap-5 p-6">
      <h1 className="text-3xl font-bold">Page not found</h1>
      <p className="text-zinc-400">There is nothing at this address. It may have moved, or the link may have a typo.</p>
      <Link href="/" className="rounded-lg bg-cyan-700 px-4 py-3 text-center font-medium text-white hover:bg-cyan-600">
        Go to the home page
      </Link>
      <ul className="flex flex-wrap gap-x-5 text-sm">
        {LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="inline-block py-2 text-cyan-300 underline-offset-4 hover:underline">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
