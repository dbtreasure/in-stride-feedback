import type { ReactNode } from "react";

/**
 * The line across the top of the Esquire screen: the product's name, what
 * it is, and (for the attorney) the rehearsal scenario controls.
 */
export function ChatHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="chatline">
      <div className="chatline-title">
        <h1>Esquire</h1>{" "}
        <p>
          <span aria-hidden="true">/ </span>Legal chat · Fictional examples
        </p>
      </div>
      {children}
    </header>
  );
}
