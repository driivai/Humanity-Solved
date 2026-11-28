import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-24 text-center">
      <p className="font-mono text-sm text-amber">humanity-solved:~$ cat ./page</p>
      <h1 className="mt-3 font-mono text-2xl text-fg">404: no such file or question</h1>
      <p className="mt-3 text-muted">
        <Link href="/" className="text-amber underline underline-offset-4">
          Ask something
        </Link>{" "}
        or browse the{" "}
        <Link href="/board" className="text-amber underline underline-offset-4">
          board
        </Link>
        .
      </p>
    </div>
  );
}
