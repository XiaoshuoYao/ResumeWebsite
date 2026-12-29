// no "use client": this module is only reached through ProjectorDesk's dynamic import, already on the client
import { useEffect, type RefObject } from "react";
import { useThreeScene } from "@/components/scenes/useThreeScene";
import { createProjector, type DeskIO } from "./scene";

/** The three.js half of the desk, loaded once the page knows it can draw it. */
export default function ProjectorScene({
  hostRef,
  io,
  onFail,
}: {
  hostRef: RefObject<HTMLDivElement>;
  io: DeskIO;
  onFail: () => void;
}) {
  useThreeScene(hostRef, (ctx) => createProjector(ctx, io), { alpha: false });

  useEffect(() => {
    // runs after useThreeScene's own effect: no context after all, so the cards come back
    if (hostRef.current?.dataset.webgl === "off") onFail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
