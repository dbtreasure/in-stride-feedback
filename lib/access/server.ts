// Server components only: reads the request's cookies through next/headers.
import { cookies } from "next/headers";
import { decideVisitor, type Visitor } from "./persona";

/** Who is asking for this page: the gate's decision and their persona. */
export async function currentVisitor(): Promise<Visitor> {
  const store = await cookies();
  return decideVisitor(process.env, (name) => store.get(name)?.value);
}
