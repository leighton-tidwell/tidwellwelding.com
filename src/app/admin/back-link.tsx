import { ScreenLink } from "./links";
import type { Back } from "./shell";

/** The way back as a button, for a page with nothing more to do on it. */
export const BackLink = ({ back }: { back: Back }) => (
  <ScreenLink
    className="tsws-btn tsws-btn--secondary tsws-btn--md"
    to={back.to}
    onOpen={back.onOpen}
  >
    <span className="tsws-btn__label">{back.label}</span>
  </ScreenLink>
);
