"use client";

import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getGuide, guidePath } from "@/lib/help";
import { GuideView } from "./guide-view";

/**
 * Shows one help guide in a dialog over the current page. Following any link inside the guide closes
 * the dialog, so the page you navigate to is not left behind a modal.
 */
export function HelpGuideModal({ slug, onClose }: { slug: string | null; onClose: () => void }) {
  const guide = slug ? getGuide(slug) : undefined;
  return (
    <Dialog open={guide !== undefined} onOpenChange={(open) => !open && onClose()}>
      {guide && (
        <DialogContent className="max-w-3xl" data-testid="help-guide-modal">
          <DialogHeader>
            <DialogTitle>{guide.title}</DialogTitle>
            <DialogDescription asChild>
              <div>
                <Link href={guidePath(guide.slug)} onClick={onClose} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                  Open the full guide page
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </DialogDescription>
          </DialogHeader>
          <div
            className="overflow-y-auto px-5 py-4"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("a")) onClose();
            }}
          >
            <GuideView guide={guide} variant="modal" />
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
