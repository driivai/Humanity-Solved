import Markdown from "react-markdown";
import { isValidElement, type ReactNode } from "react";
import { safeUrl } from "@/lib/markdownUrl";
import type { Attachment } from "@/lib/types";

type MarkdownProps = { children?: ReactNode; href?: string };

function countBodyLinks(node: ReactNode): number {
  if (typeof node === "string") {
    return (node.match(/\bhttps?:\/\/[^\s<>"']+/gi) ?? []).filter(safeUrl).length;
  }
  if (Array.isArray(node)) return node.reduce((count, child) => count + countBodyLinks(child), 0);
  if (!isValidElement<MarkdownProps>(node)) return 0;
  if (node.type === "a" && node.props.href) return 1;
  if (node.type === "code" || node.type === "pre" || node.type === "img") return 0;
  return countBodyLinks(node.props.children);
}

/** Count safe Markdown anchors, pasted URLs in prose, and link attachments. */
export function answerLinkCount(body: string, attachments: Attachment[]): number {
  const rendered = Markdown({ children: body, skipHtml: true, urlTransform: safeUrl });
  return countBodyLinks(rendered) + attachments.filter((attachment) => attachment.type === "link").length;
}
