import { cookies } from "next/headers";
import { AccessForm } from "@/components/access/AccessForm";
import { EsquireWorkspace } from "@/components/chat/EsquireWorkspace";
import { ACCESS_COOKIE, decideAccess, getAccessConfig } from "@/lib/access/gate";

// Rendered per request so access and the setup notice reflect the server's
// current environment. Only booleans reach the browser, never a secret.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const access = decideAccess(
    getAccessConfig(process.env),
    cookieStore.get(ACCESS_COOKIE)?.value,
  );

  return (
    <div className="page">
      <header className="masthead">
        <h1>Esquire</h1>
        <p>Legal research assistant · demo with fictional examples</p>
      </header>
      <main>
        {access === "granted" && (
          <EsquireWorkspace
            configured={Boolean(process.env.OPENAI_API_KEY?.trim())}
          />
        )}
        {access === "denied" && <AccessForm />}
        {access === "locked" && (
          <div className="notice notice-setup" role="status">
            <p>
              <strong>This demo is locked.</strong> No access code is configured
              on the server, so the assistant is unavailable to everyone.
            </p>
            <p>
              If you run this deployment, set <code>DEMO_ACCESS_CODE</code> (at
              least 16 characters) and redeploy.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
