import { redirect } from "next/navigation";
import { AccessForm } from "@/components/access/AccessForm";
import { ChatHeader } from "@/components/chat/ChatHeader";
import { EsquireWorkspace } from "@/components/chat/EsquireWorkspace";
import { ROLE_LABEL } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

// Rendered per request so access and the setup notice reflect the server's
// current environment. Only booleans reach the browser, never a secret.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const { access, persona } = await currentVisitor();
  const attorney = persona?.role === "attorney";
  if (access === "granted" && persona && !attorney) redirect(persona.home);

  // The attorney's chat brings its own header, which carries the scenario
  // controls. Every other state gets the same frame around a short notice.
  if (access === "granted" && attorney) {
    return (
      <div className="page page-esquire">
        <main>
          <EsquireWorkspace
            configured={Boolean(process.env.OPENAI_API_KEY?.trim())}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="page page-esquire">
      <main>
        <section className="esquire">
          <ChatHeader />
          <div className="chatsheet">
            {access === "granted" && (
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
            {access === "denied" && <AccessForm />}
            {access === "locked" && (
              <div className="notice notice-setup" role="status">
                <p>
                  <strong>This demo is locked.</strong> No access code is
                  configured on the server, so the assistant is unavailable to
                  everyone.
                </p>
                <p>
                  If you run this deployment, set{" "}
                  <code>DEMO_ACCESS_CODE</code> (at least 16 characters) and
                  redeploy.
                </p>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
