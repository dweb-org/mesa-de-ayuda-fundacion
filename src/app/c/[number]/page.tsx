// The sender's case page: /c/SOP-000123#k=<token> (spec §5.6, interface spec
// screen 4). The token stays in the URL fragment, which browsers never send;
// CaseView reads it and posts it to /api/case. This page renders no case data
// on the server, so nothing per-person is ever prerendered or cached.
import type { Metadata } from "next";
import { Suspense } from "react";
import { CaseLoading, CaseView } from "./CaseView";

export const metadata: Metadata = {
  title: "Tu caso · Mesa de ayuda",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function CasePage() {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-2xl items-center px-4 py-3">
          <p className="text-lg/6 font-semibold">Mesa de ayuda</p>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 py-6">
        <Suspense fallback={<CaseLoading />}>
          <CaseView />
        </Suspense>
      </main>
    </div>
  );
}
