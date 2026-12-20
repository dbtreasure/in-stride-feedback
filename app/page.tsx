import { AccessForm } from "@/components/access/AccessForm";
import { EsquireWorkspace } from "@/components/chat/EsquireWorkspace";
import { ROLE_LABEL } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

// Rendered per request so access and the setup notice reflect the server's
// current environment. Only booleans reach the browser, never a secret.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const { access, persona } = await currentVisitor();
  const attorney = persona?.role === "attorney";

  return (
    <div className="page">
      <header className="masthead">
        <h1>Esquire</h1>
        <p>Legal research assistant · demo with fictional examples</p>
      </header>
      <main>
        {access === "granted" && !attorney && (
          <div className="notice notice-setup" role="status">
            <p>
              <strong>Esquire is the attorney&rsquo;s workspace.</strong>{" "}
              {persona
                ? `You are acting as the ${ROLE_LABEL[persona.role].toLowerCase()}.`
                : "You are not acting as a demo persona yet."}{" "}
              Choose the attorney in the top bar to use the chat and send
              feedback.
            </p>
          </div>
        )}
        {access === "granted" && attorney && (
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
