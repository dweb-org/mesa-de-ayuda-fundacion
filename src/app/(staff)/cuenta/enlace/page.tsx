// The page of the invite and password-reset links (spec §5.4, TASK-021). It
// does nothing on the server: email scanners open links, so the token (in
// the URL fragment, which never reaches the server) is read by the client
// and posted only when the person presses "Continuar" (redeemAccountLink).
import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LinkForm } from "./link-form";

export const metadata: Metadata = { title: "Enlace de acceso · Mesa de ayuda" };

export default function AccountLinkPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl/8 font-semibold">Mesa de ayuda</h1>
          </CardTitle>
          <CardDescription>Pulsa Continuar para seguir con tu cuenta.</CardDescription>
        </CardHeader>
        <CardContent>
          <LinkForm />
        </CardContent>
      </Card>
    </main>
  );
}
